/**
 * 端到端演示（本机可重复执行）：
 * 假钉钉 → 设备码 → 核对页确认 → 授权 → 令牌 → 会话 → 市场按身份过滤
 * → refresh 轮换 → 旧 refresh 重放（撤销家族）→ 登出后会话失效。
 *
 * 前置：
 *   1) 本机 Postgres 可连（IDP_DATABASE_URL）；
 *   2) 首次运行前执行 migrate + seed:demo；
 *   3) 本脚本自行拉起假钉钉，无需手工启动。
 * 输出每一行的 PASS/FAIL；任一 FAIL 时退出码为 1。
 *
 * 作者：Sam（@sam）
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { assertDatabaseReachable, createPool, runMigrations } from '../src/db.js';
import { buildGateway } from '../src/app.js';
import { createLogger } from '../src/logger.js';
import { seedDemoEntitlements } from './seed-demo.js';

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const fakeServer = fileURLToPath(new URL('../dev/fake-dingtalk/server.ts', import.meta.url));
const tsResolve = fileURLToPath(new URL('../src/ts-resolve.mjs', import.meta.url));
const GATEWAY_PORT = Number(process.env['IDP_DEMO_PORT'] ?? '8791');
const FAKE_PORT = Number(process.env['FAKE_DINGTALK_PORT'] ?? '4319');

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}\n`);
  if (!ok) failures += 1;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  text: string;
  location?: string;
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  options: { json?: unknown; form?: Record<string, string>; bearer?: string; base?: string } = {},
): Promise<Reply> {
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
  const gatewayBase = `http://127.0.0.1:${GATEWAY_PORT}`;
  const target = path.startsWith('http') ? path : `${options.base ?? gatewayBase}${path}`;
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
  return location === null
    ? { status: response.status, body: parsed, text }
    : { status: response.status, body: parsed, text, location };
}

async function waitFor(url: string, attempts = 40): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`等待服务超时：${url}`);
}

interface LoginResult {
  accessToken: string;
  refreshToken: string;
  userId: string;
  deviceCode: string;
  userCode: string;
}

async function loginWithFakeDingtalk(fakeUserId: string): Promise<LoginResult> {
  await call('POST', '/__fake/user', {
    json: { userId: fakeUserId },
    base: `http://127.0.0.1:${FAKE_PORT}`,
  });

  const created = await call('POST', '/auth/device/code', {
    json: { deviceId: `demo-device-${fakeUserId}`, deviceName: '演示设备', appVersion: '0.1.0' },
  });
  if (created.status !== 200) throw new Error(`设备码创建失败 ${created.status}`);
  const deviceCode = String(created.body['deviceCode']);
  const userCode = String(created.body['userCode']);

  const verify = await call(
    'GET',
    `/auth/device/verify?user_code=${encodeURIComponent(userCode.toLowerCase())}`,
  );
  check(
    `[${fakeUserId}] 核对页可访问且展示核对码（大小写不敏感）`,
    verify.status === 200 && verify.text.includes(userCode),
  );
  check(`[${fakeUserId}] 核对页不回显 device_code 明文`, !verify.text.includes(deviceCode));

  const confirm = await call('POST', '/auth/device/verify/confirm', {
    form: { user_code: userCode },
  });
  // 确认腿是同源 200 中间页：CSP form-action 'self' 禁止表单链跨源 302，
  // 授权跳转改由同源 /proceed 端点发起，页面只给出同源相对路径，不回显带 state 的授权 URL
  const proceedPath = /url=([^"'>\s]+)/u.exec(confirm.text)?.[1];
  check(
    `[${fakeUserId}] 确认页受理并给出同源跳转目标`,
    confirm.status === 200 && proceedPath !== undefined && proceedPath.startsWith('/auth/'),
  );
  check(
    `[${fakeUserId}] 确认页不回显一次性 oauth state`,
    !confirm.text.includes('state=') && !confirm.text.includes('oauth'),
  );
  const proceed = await call('GET', proceedPath ?? '/auth/device/verify/proceed');
  check(
    `[${fakeUserId}] proceed 跳转钉钉授权`,
    proceed.status === 302 && typeof proceed.location === 'string',
  );
  const authorize = await call('GET', proceed.location ?? '');
  check(
    `[${fakeUserId}] 假钉钉授权码回调 302`,
    authorize.status === 302 && typeof authorize.location === 'string',
  );
  const callbackUrl = authorize.location ?? '';
  const callback = await call('GET', callbackUrl);
  check(
    `[${fakeUserId}] 服务端完成换 token 与组织同步`,
    callback.status === 200 && callback.text.includes('登录已确认'),
  );

  const polled = await call('POST', '/auth/device/token', { json: { deviceCode } });
  const tokens = polled.body['tokens'] as Record<string, unknown> | undefined;
  check(
    `[${fakeUserId}] 轮询返回 authorized 且下发令牌`,
    polled.status === 200 && polled.body['status'] === 'authorized' && tokens !== undefined,
  );
  return {
    accessToken: String(tokens?.['accessToken']),
    refreshToken: String(tokens?.['refreshToken']),
    userId: String((polled.body['user'] as Record<string, unknown>)['userId']),
    deviceCode,
    userCode,
  };
}

async function main(): Promise<void> {
  const config = loadConfig({
    ...process.env,
    IDP_PUBLIC_BASE_URL: `http://127.0.0.1:${GATEWAY_PORT}`,
  });
  const pool = createPool(config.database);
  await assertDatabaseReachable(pool);
  await runMigrations(pool, migrationsDir);
  // 演示自带种子与限流重置，保证可在任意次数重复执行
  await seedDemoEntitlements(pool);
  await pool.query('DELETE FROM idp.rate_limits');

  // Node 22.15 的类型剥离必须在每个 TS 子进程显式启用；不继承父进程的调试/测试参数。
  const fake = spawn(
    process.execPath,
    ['--experimental-strip-types', '--import', tsResolve, fakeServer],
    {
      env: { ...process.env, FAKE_DINGTALK_PORT: String(FAKE_PORT) },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  await waitFor(`http://127.0.0.1:${FAKE_PORT}/__fake/health`);

  const app = buildGateway(config, pool, { logger: createLogger(() => undefined) });
  await app.listen(GATEWAY_PORT);

  try {
    const runStartedAt = new Date();
    const first = await loginWithFakeDingtalk('u-1001');
    const tokenRow = await pool.query<{ device_code_hash: string }>(
      'SELECT device_code_hash FROM idp.device_transactions WHERE user_code = $1',
      [first.userCode],
    );
    check(
      'device_code 仅以 SHA-256 入库（长度 64 且非明文）',
      tokenRow.rows[0]?.device_code_hash.length === 64 &&
        tokenRow.rows[0]?.device_code_hash !== first.deviceCode,
    );

    const session = await call('GET', '/auth/session', { bearer: first.accessToken });
    check(
      '会话恢复返回已认证身份',
      session.status === 200 && session.body['authenticated'] === true,
    );
    const pluginsPro = await call('GET', '/market/plugins', { bearer: first.accessToken });
    const idsPro = (pluginsPro.body['items'] as { id: string }[]).map((item) => item.id);
    check('u-1001 可见需 license.pro 的插件', idsPro.includes('pc.plugin.pro'), idsPro.join(','));
    const skillsPro = await call('GET', '/market/skills', { bearer: first.accessToken });
    check(
      'u-1001 可见需 license.pro 的技能',
      (skillsPro.body['items'] as { id: string }[]).some((item) => item.id === 'pc.skill.review'),
    );

    const org = await call('GET', '/org/sync/full', { bearer: first.accessToken });
    const orgBody = org.body as {
      departments?: unknown[];
      members?: unknown[];
      licenses?: unknown[];
    };
    check(
      '组织全量同步包含部门/成员/许可',
      org.status === 200 &&
        Array.isArray(orgBody.departments) &&
        orgBody.departments.length >= 3 &&
        Array.isArray(orgBody.members) &&
        orgBody.members.length >= 2 &&
        Array.isArray(orgBody.licenses),
    );

    const second = await loginWithFakeDingtalk('u-1002');
    const pluginsFree = await call('GET', '/market/plugins', { bearer: second.accessToken });
    const idsFree = (pluginsFree.body['items'] as { id: string }[]).map((item) => item.id);
    check(
      'u-1002 看不到需 license.pro 的插件',
      !idsFree.includes('pc.plugin.pro'),
      idsFree.join(','),
    );
    check('无许可用户仍可见公开插件', idsFree.includes('pc.plugin.basic'));

    const rotated = await call('POST', '/auth/refresh', {
      json: { refreshToken: first.refreshToken, deviceId: 'demo-device-u-1001' },
    });
    const rotatedTokens = rotated.body['tokens'] as Record<string, unknown> | undefined;
    check(
      'refresh 轮换成功并返回新 refresh',
      rotated.status === 200 && rotatedTokens?.['refreshToken'] !== first.refreshToken,
    );

    const replay = await call('POST', '/auth/refresh', {
      json: { refreshToken: first.refreshToken, deviceId: 'demo-device-u-1001' },
    });
    check('旧 refresh 重放被拒绝（401）', replay.status === 401, String(replay.body['code']));
    const afterReplay = await call('POST', '/auth/refresh', {
      json: {
        refreshToken: String(rotatedTokens?.['refreshToken']),
        deviceId: 'demo-device-u-1001',
      },
    });
    check('重放后整个家族被撤销（新 refresh 同样 401）', afterReplay.status === 401);
    const sessionAfterReplay = await call('GET', '/auth/session', {
      bearer: String(rotatedTokens?.['accessToken']),
    });
    check('家族撤销后会话立即失效', sessionAfterReplay.status === 401);

    const logout = await call('POST', '/auth/logout', {
      json: { refreshToken: second.refreshToken },
      bearer: second.accessToken,
    });
    check('登出调用网关并返回成功', logout.status === 200 && logout.body['ok'] === true);
    const sessionAfterLogout = await call('GET', '/auth/session', { bearer: second.accessToken });
    check('登出后会话失效（访问 /auth/session 返回 401）', sessionAfterLogout.status === 401);

    const sessionRow = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM idp.sessions WHERE revoked_at IS NOT NULL AND created_at >= $1`,
      [runStartedAt],
    );
    process.stdout.write(`\n数据库证据：已吊销会话 ${sessionRow.rows[0]?.n ?? '?'} 个；演示结束\n`);
  } finally {
    await app.close();
    fake.kill('SIGTERM');
    await pool.end();
  }

  if (failures > 0) {
    process.stdout.write(`\n结果：${failures} 项未通过\n`);
    process.exit(1);
  }
  process.stdout.write('\n结果：全部通过\n');
}

await main();
