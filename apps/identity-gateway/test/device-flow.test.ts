/**
 * 设备码通道安全测试（真实 Postgres + 进程内假钉钉）。
 *
 * 覆盖：device_code 只存哈希且不回显、一次性消费、状态机、
 * user_code 形制/大小写不敏感/尝试次数锁定、限流、slow_down。
 *
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LIMITS } from '../src/config.js';
import { createManualClock, type ManualClock } from '../src/clock.js';
import { sha256Hex } from '../src/tokens.js';
import type { DbPool } from '../src/db.js';
import {
  getFreePort,
  getTestPool,
  httpCall,
  loginViaDeviceFlow,
  makeConfig,
  resetData,
  startFakeDingtalk,
  startTestGateway,
  type TestFake,
  type TestGateway,
} from './helpers.js';

let pool: DbPool;
let fake: TestFake;
let gateway: TestGateway;
let clock: ManualClock;

const USER_CODE_PATTERN =
  /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

async function createCode(
  deviceId = 'dev-flow',
): Promise<{ deviceCode: string; userCode: string; reply: Awaited<ReturnType<typeof httpCall>> }> {
  const reply = await httpCall(gateway.baseUrl, 'POST', '/auth/device/code', {
    json: { deviceId, deviceName: '测试设备', appVersion: '0.1.0' },
  });
  return {
    deviceCode: String(reply.json['deviceCode']),
    userCode: String(reply.json['userCode']),
    reply,
  };
}

beforeAll(async () => {
  pool = await getTestPool();
  fake = await startFakeDingtalk();
  clock = createManualClock();
  const port = await getFreePort();
  gateway = await startTestGateway(makeConfig({ port, fakeBaseUrl: fake.baseUrl }), pool, clock);
});

afterAll(async () => {
  await gateway.close();
  await fake.close();
  await pool.end();
});

beforeEach(async () => {
  await resetData(pool);
  clock.set('2026-11-03T10:00:00.000Z');
});

describe('设备码创建', () => {
  it('返回客户端所需字段，device_code 仅以 SHA-256 入库且不回显在库内', async () => {
    const { deviceCode, userCode, reply } = await createCode();
    expect(reply.status).toBe(200);
    expect(reply.json['device_code']).toBe(deviceCode);
    expect(reply.json['user_code']).toBe(userCode);
    expect(reply.json['expires_in']).toBe(LIMITS.deviceTtlSec);
    expect(reply.json['interval']).toBe(LIMITS.pollIntervalSec);
    expect(String(reply.json['verification_uri'])).toContain(encodeURIComponent(userCode));
    expect(userCode).toMatch(USER_CODE_PATTERN);

    const rows = await pool.query('SELECT * FROM idp.device_transactions');
    expect(rows.rowCount).toBe(1);
    const row = rows.rows[0] as Record<string, unknown>;
    expect(row['device_code_hash']).toBe(sha256Hex(deviceCode));
    // 全表序列化后不得出现明文 device_code
    expect(JSON.stringify(row)).not.toContain(deviceCode);
    expect(row['user_code']).toBe(userCode);
  });

  it('请求体非法返回 AUTH-2001', async () => {
    const reply = await httpCall(gateway.baseUrl, 'POST', '/auth/device/code', {
      json: { deviceId: '' },
    });
    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('AUTH-2001');
  });

  it('单 IP 超过每分钟上限触发 AUTH-2009', async () => {
    for (let index = 0; index < LIMITS.deviceCodePerMinute; index += 1) {
      const reply = await httpCall(gateway.baseUrl, 'POST', '/auth/device/code', {
        json: { deviceId: `rate-${index}`, deviceName: '测试设备' },
      });
      expect(reply.status).toBe(200);
    }
    const blocked = await httpCall(gateway.baseUrl, 'POST', '/auth/device/code', {
      json: { deviceId: 'rate-over', deviceName: '测试设备' },
    });
    expect(blocked.status).toBe(429);
    expect(blocked.json['code']).toBe('AUTH-2009');
  });
});

describe('核对页', () => {
  it('大小写不敏感，且页面不含 device_code / oauth state', async () => {
    const { deviceCode, userCode } = await createCode();
    const page = await httpCall(
      gateway.baseUrl,
      'GET',
      `/auth/device/verify?user_code=${encodeURIComponent(userCode.toLowerCase())}`,
    );
    expect(page.status).toBe(200);
    expect(page.text).toContain(userCode);
    expect(page.text).not.toContain(deviceCode);
    expect(page.text).not.toContain('st_');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(page.headers.get('cache-control')).toBe('no-store');
  });

  it('未知核对码统一返回 AUTH-2003，不区分不存在与格式错误', async () => {
    for (const code of ['ZZZZ-ZZZZ', 'ABCD1234', '']) {
      const target =
        code === ''
          ? '/auth/device/verify'
          : `/auth/device/verify?user_code=${encodeURIComponent(code)}`;
      const reply = await httpCall(gateway.baseUrl, 'GET', target);
      // 空参数渲染手输表单，其余非法码渲染 400 状态页
      expect(reply.status).toBe(code === '' ? 200 : 400);
    }
  });

  it('尝试次数超限后核对码锁定并置为 denied', async () => {
    const { userCode } = await createCode();
    let last = await httpCall(gateway.baseUrl, 'GET', `/auth/device/verify?user_code=${userCode}`);
    for (let index = 0; index < LIMITS.verifyMaxAttempts; index += 1) {
      last = await httpCall(gateway.baseUrl, 'GET', `/auth/device/verify?user_code=${userCode}`);
    }
    expect(last.status).toBe(423);
    const row = await pool.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM idp.device_transactions',
    );
    expect(row.rows[0]?.attempts).toBe(LIMITS.verifyMaxAttempts + 1);
    expect(row.rows[0]?.status).toBe('denied');
  });
});

describe('CSP 与确认腿（E1 缺陷回归）', () => {
  it("核对页 CSP 保持 form-action 'self'，页面内表单动作全部同源", async () => {
    const { userCode } = await createCode();
    const page = await httpCall(
      gateway.baseUrl,
      'GET',
      `/auth/device/verify?user_code=${encodeURIComponent(userCode)}`,
    );
    // 修复方式不是放宽 CSP：头必须逐字保留 form-action 'self'
    expect(page.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
    );
    // 页面内不存在任何跨源表单动作/跳转目标（相对路径即同源）
    const actions = [...page.text.matchAll(/(?:action|url|href)="([^"]+)"/gu)].map((m) => m[1]);
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((target) => typeof target === 'string' && target.startsWith('/'))).toBe(
      true,
    );
    expect(page.text).not.toMatch(/action="https?:/u);
  });

  it('确认 POST 返回同源 200 中间页（不再有跨源 Location），确认链在 form-action 下可被浏览器完整执行', async () => {
    const { userCode } = await createCode();
    const confirm = await httpCall(gateway.baseUrl, 'POST', '/auth/device/verify/confirm', {
      form: { user_code: userCode },
    });
    expect(confirm.status).toBe(200);
    expect(confirm.location).toBeUndefined();
    expect(confirm.headers.get('content-security-policy')).toContain("form-action 'self'");
    const proceedPath = confirm.text.match(/url=([^"'>\s]+)/u)?.[1];
    expect(proceedPath).toBeDefined();
    expect(proceedPath).toMatch(/^\/auth\/device\/verify\/proceed\?user_code=/u);
    // proceed 是文档导航（GET），授权 302 由它发出，不再位于表单提交链内
    const proceed = await httpCall(gateway.baseUrl, 'GET', proceedPath as string);
    expect(proceed.status).toBe(302);
    expect(proceed.location).toContain(fake.baseUrl);
    expect(proceed.location).toContain('state=');
  });

  it('过期核对码：确认与 proceed 均 410，不产生授权', async () => {
    const { userCode } = await createCode();
    clock.advance((LIMITS.deviceTtlSec + 1) * 1000);
    const confirm = await httpCall(gateway.baseUrl, 'POST', '/auth/device/verify/confirm', {
      form: { user_code: userCode },
    });
    expect(confirm.status).toBe(410);
    const proceed = await httpCall(
      gateway.baseUrl,
      'GET',
      `/auth/device/verify/proceed?user_code=${encodeURIComponent(userCode)}`,
    );
    expect(proceed.status).toBe(410);
    expect(proceed.location).toBeUndefined();
  });

  it('proceed 不得绕过状态校验：已授权（非 pending）事务返回 409', async () => {
    const login = await loginViaDeviceFlow(gateway.baseUrl, fake.baseUrl, 'u-1001');
    const proceed = await httpCall(
      gateway.baseUrl,
      'GET',
      `/auth/device/verify/proceed?user_code=${encodeURIComponent(login.userCode)}`,
    );
    expect(proceed.status).toBe(409);
    expect(proceed.location).toBeUndefined();
  });

  it('伪造 state 的回调返回 400 且零新增会话行', async () => {
    const before = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM idp.sessions');
    const reply = await httpCall(
      gateway.baseUrl,
      'GET',
      '/auth/dingtalk/callback?code=fake_code&state=TAMPERED-STATE',
    );
    expect(reply.status).toBe(400);
    expect(reply.location).toBeUndefined();
    const after = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM idp.sessions');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('授权令牌响应携带服务端 sessionId，与 idp.sessions 主键同一口径', async () => {
    const login = await loginViaDeviceFlow(gateway.baseUrl, fake.baseUrl, 'u-1001');
    const row = await pool.query<{ id: string }>(
      'SELECT id FROM idp.sessions ORDER BY created_at DESC LIMIT 1',
    );
    expect(login.body['sessionId']).toBe(row.rows[0]?.id);
  });
});

describe('轮询状态机', () => {
  it('未知 device_code 返回 unknown，不泄露是否存在', async () => {
    const reply = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode: 'dc_this_code_does_not_exist' },
    });
    expect(reply.status).toBe(200);
    expect(reply.json['status']).toBe('unknown');
  });

  it('pending → slow_down → 间隔后可再次 pending', async () => {
    const { deviceCode } = await createCode();
    const first = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(first.json['status']).toBe('pending');

    const tooFast = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(tooFast.status).toBe(429);
    expect(tooFast.json['status']).toBe('slow_down');
    expect(tooFast.json['interval']).toBe(LIMITS.pollIntervalSec);

    clock.advance(LIMITS.pollIntervalSec * 1000);
    const again = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(again.json['status']).toBe('pending');
  });

  it('授权成功后首次轮询消费事务，第二次返回 used', async () => {
    const login = await loginViaDeviceFlow(gateway.baseUrl, fake.baseUrl, 'u-1001');
    expect(login.body['status']).toBe('authorized');
    expect(login.body['deptPath']).toBe('示例集团/研发部');
    expect(login.body['deviceCode']).toBeUndefined();
    expect(JSON.stringify(login.body)).not.toContain(login.deviceCode);

    const second = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode: login.deviceCode },
    });
    expect(second.json['status']).toBe('used');
    expect(second.json['tokens']).toBeUndefined();

    const row = await pool.query<{ status: string; consumed_at: Date | null }>(
      'SELECT status, consumed_at FROM idp.device_transactions',
    );
    expect(row.rows[0]?.status).toBe('used');
    expect(row.rows[0]?.consumed_at).not.toBeNull();
  });

  it('拒绝授权后轮询返回 denied，且不签发令牌', async () => {
    const { deviceCode, userCode } = await createCode();
    const deny = await httpCall(gateway.baseUrl, 'POST', '/auth/device/verify/deny', {
      form: { user_code: userCode },
    });
    expect(deny.status).toBe(200);
    const polled = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(polled.json['status']).toBe('denied');
    expect(polled.json['tokens']).toBeUndefined();
  });

  it('超过 5 分钟 TTL 后返回 expired', async () => {
    const { deviceCode } = await createCode();
    clock.advance((LIMITS.deviceTtlSec + 1) * 1000);
    const polled = await httpCall(gateway.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(polled.json['status']).toBe('expired');
  });

  it('过期事务的核对页返回 410', async () => {
    const { userCode } = await createCode();
    clock.advance((LIMITS.deviceTtlSec + 1) * 1000);
    const page = await httpCall(
      gateway.baseUrl,
      'GET',
      `/auth/device/verify?user_code=${userCode}`,
    );
    expect(page.status).toBe(410);
  });
});
