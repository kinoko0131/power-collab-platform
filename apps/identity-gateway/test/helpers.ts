/**
 * 测试公共设施：真实 Postgres + 进程内假钉钉 + 真实 HTTP 网关。
 * 测试不使用 pg-mem / 内存库；数据库不可达时直接失败（fail-closed）。
 *
 * 作者：Sam（@sam）
 */
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createManualClock, type ManualClock } from '../src/clock.js';
import type { GatewayConfig } from '../src/config.js';
import { createDingtalkProvider } from '../src/idp/dingtalk.js';
import { assertDatabaseReachable, createPool, runMigrations, type DbPool } from '../src/db.js';
import { buildGateway, type GatewayApp } from '../src/app.js';
import { createLogger, type Logger } from '../src/logger.js';
import { createFakeDingtalkServer, setFakeDingtalkUser } from '../dev/fake-dingtalk/server.js';

export const TEST_DATABASE_URL =
  process.env['IDP_TEST_DATABASE_URL'] ??
  process.env['IDP_DATABASE_URL'] ??
  'postgresql://power:power_dev_pw@127.0.0.1:55440/powercollab';

export async function getTestPool(): Promise<DbPool> {
  const pool = createPool({ connectionString: TEST_DATABASE_URL, max: 6 });
  try {
    await assertDatabaseReachable(pool);
  } catch (error) {
    throw new Error(`测试需要真实 Postgres，当前不可达：${(error as Error).message}`);
  }
  await runMigrations(pool, fileURLToPath(new URL('../migrations/', import.meta.url)));
  return pool;
}

export async function resetData(pool: DbPool): Promise<void> {
  await pool.query(`TRUNCATE TABLE
    idp.device_transactions, idp.refresh_tokens, idp.refresh_families, idp.sessions,
    idp.orgs, idp.departments, idp.members, idp.entitlements, idp.rate_limits
    RESTART IDENTITY CASCADE`);
}

export async function getFreePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

export interface TestFake {
  readonly server: Server;
  readonly baseUrl: string;
  close(): Promise<void>;
}

export async function startFakeDingtalk(): Promise<TestFake> {
  const server = createFakeDingtalkServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

export interface TestConfigOptions {
  /** 预分配端口，保证 publicBaseUrl 与实际监听端口一致（回调地址依赖它） */
  readonly port: number;
  readonly fakeBaseUrl: string;
  readonly environment?: 'development' | 'test' | 'production';
  readonly orgAllowlist?: readonly string[];
}

export function makeConfig(options: TestConfigOptions): GatewayConfig {
  return {
    environment: options.environment ?? 'test',
    host: '127.0.0.1',
    port: options.port,
    publicBaseUrl: `http://127.0.0.1:${options.port}`,
    orgName: '示例集团',
    database: { connectionString: TEST_DATABASE_URL, max: 6 },
    signingKey: Buffer.from('test-signing-key-with-32-characters!!', 'utf8'),
    dingtalk: {
      mode: 'mock',
      appKey: 'mock-app-key',
      appSecret: 'mock-app-secret',
      authBaseUrl: options.fakeBaseUrl,
      apiBaseUrl: options.fakeBaseUrl,
      corpBaseUrl: options.fakeBaseUrl,
      orgAllowlist: options.orgAllowlist ?? [],
    },
    loggerSilent: true,
  };
}

export interface TestGateway {
  readonly app: GatewayApp;
  readonly baseUrl: string;
  readonly clock: ManualClock;
  readonly logs: string[];
  close(): Promise<void>;
}

export async function startTestGateway(
  config: GatewayConfig,
  pool: DbPool,
  clock: ManualClock = createManualClock(),
): Promise<TestGateway> {
  const logs: string[] = [];
  const logger: Logger = createLogger((line) => logs.push(line));
  const app = buildGateway(config, pool, {
    clock,
    logger,
    provider: createDingtalkProvider(config.dingtalk, 10_000),
  });
  const port = await app.listen(config.port);
  return {
    app,
    baseUrl: `http://127.0.0.1:${port}`,
    clock,
    logs,
    close: () => app.close(),
  };
}

export interface HttpReply {
  readonly status: number;
  readonly json: Record<string, unknown>;
  readonly text: string;
  readonly location: string | undefined;
  readonly headers: Headers;
}

export async function httpCall(
  baseUrl: string,
  method: 'GET' | 'POST',
  path: string,
  options: { json?: unknown; form?: Record<string, string>; bearer?: string } = {},
): Promise<HttpReply> {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  if (options.form !== undefined) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(options.form).toString();
  }
  if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
  const target = path.startsWith('http') ? path : `${baseUrl}${path}`;
  const response = await fetch(target, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
    redirect: 'manual',
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  const location = response.headers.get('location');
  return {
    status: response.status,
    json: parsed,
    text,
    location: location === null ? undefined : location,
    headers: response.headers,
  };
}

export interface LoginResult {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly userId: string;
  readonly body: Record<string, unknown>;
}

/**
 * 完整登录链路：创建设备码 → 核对页 → 钉钉授权 → 回调 → 轮询取令牌。
 * 只在确认前不轮询，因此不触发 slow_down。
 */
export async function loginViaDeviceFlow(
  gatewayBase: string,
  fakeBase: string,
  userId: string,
  deviceId = `device-${userId}`,
): Promise<LoginResult> {
  setFakeDingtalkUser(userId);
  const created = await httpCall(gatewayBase, 'POST', '/auth/device/code', {
    json: { deviceId, deviceName: '测试设备', appVersion: '0.1.0' },
  });
  if (created.status !== 200) throw new Error(`设备码创建失败：${created.status}`);
  const deviceCode = String(created.json['deviceCode']);
  const userCode = String(created.json['userCode']);
  const verify = await httpCall(
    gatewayBase,
    'GET',
    `/auth/device/verify?user_code=${encodeURIComponent(userCode)}`,
  );
  if (verify.status !== 200) throw new Error(`核对页失败：${verify.status}`);
  const confirm = await httpCall(gatewayBase, 'POST', '/auth/device/verify/confirm', {
    form: { user_code: userCode },
  });
  // 确认腿是同源 200 中间页（CSP form-action 'self' 不允许表单链跨源 302），
  // 再由同源 /proceed 端点发起真正的授权跳转
  if (confirm.status !== 200) throw new Error(`确认未受理：${confirm.status}`);
  const proceedPath = confirm.text.match(/url=([^"'>\s]+)/u)?.[1];
  if (proceedPath === undefined) throw new Error('确认页缺少跳转目标');
  const proceed = await httpCall(gatewayBase, 'GET', proceedPath);
  if (proceed.status !== 302 || proceed.location === undefined) throw new Error('proceed 未跳转');
  const authorize = await httpCall(fakeBase, 'GET', proceed.location);
  if (authorize.status !== 302 || authorize.location === undefined) throw new Error('假钉钉未回调');
  const callback = await httpCall(gatewayBase, 'GET', authorize.location);
  if (callback.status !== 200)
    throw new Error(`回调失败：${callback.status} ${callback.text.slice(0, 80)}`);
  const polled = await httpCall(gatewayBase, 'POST', '/auth/device/token', {
    json: { deviceCode },
  });
  const tokens = polled.json['tokens'] as Record<string, unknown> | undefined;
  if (polled.status !== 200 || polled.json['status'] !== 'authorized' || tokens === undefined) {
    throw new Error(`轮询未授权：${polled.status} ${polled.text.slice(0, 120)}`);
  }
  const user = polled.json['user'] as Record<string, unknown>;
  return {
    deviceCode,
    userCode,
    accessToken: String(tokens['accessToken']),
    refreshToken: String(tokens['refreshToken']),
    userId: String(user['userId']),
    body: polled.json,
  };
}

export async function seedEntitlements(
  pool: DbPool,
  rows: readonly {
    orgId: string;
    subjectType: 'org' | 'user';
    subjectId: string;
    licenseKey: string;
  }[],
): Promise<void> {
  for (const row of rows) {
    await pool.query(
      `INSERT INTO idp.entitlements (org_id, subject_type, subject_id, license_key, granted_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT DO NOTHING`,
      [row.orgId, row.subjectType, row.subjectId, row.licenseKey],
    );
  }
}
