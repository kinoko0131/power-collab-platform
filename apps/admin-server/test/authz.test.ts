/**
 * 服务端鉴权/授权用例（黑盒 HTTP）。
 * 目标：**拒绝路径**与成功路径同等覆盖——401、角色不足 403、许可 deny 403 且无数据、
 * 自审/越级 403、导出角色校验 403，以及全部拒绝事件都进了同一条审计链。
 * 持久层已迁到 Postgres：夹具为每次运行创建的真实 schema，不存在内存库分支。
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_ENDPOINTS } from '@aster/contracts';
import type { ServerConfig } from '../src/config.js';
import { allAuditRows } from '../src/db/audit-repository.js';
import { getOrg } from '../src/db/repository.js';
import { assertContractAlignment, buildRoutes } from '../src/http/router.js';
import { startAdminServer, type RunningServer } from '../src/http/server.js';
import { SESSION_COOKIE, issueSession } from '../src/http/session.js';
import { seedAll } from '../src/seed.js';
import { createTestDatabase, testDatabaseUrl, type TestDatabase } from './db-helper.js';

const CONFIG: ServerConfig = {
  port: 0,
  host: '127.0.0.1',
  database: { connectionString: testDatabaseUrl() },
  deployment: 'development',
  devLogin: true,
  devLoginUsers: [
    'u-super',
    'u-aud',
    'u-dept',
    'u-user',
    'u-aud-denied',
    'u-org',
    'u-rev',
    'u-tpl',
    'u-ops',
    'u-left',
  ],
  consoleOrigin: 'http://127.0.0.1:5174',
  sessionTtlSeconds: 3600,
  bodyLimitBytes: 64 * 1024,
  cookieSecure: 'auto',
};

let testDb: TestDatabase;
let running: RunningServer;
let api: string;
let origin: string;

interface CallResult {
  readonly status: number;
  readonly json: Record<string, unknown> | null;
  readonly text: string;
  readonly headers: Headers;
}

async function call(
  path: string,
  init: { readonly cookie?: string; readonly method?: string; readonly body?: unknown } = {},
): Promise<CallResult> {
  const headers: Record<string, string> = {};
  if (init.cookie !== undefined) headers['cookie'] = init.cookie;
  const requestInit: RequestInit = { method: init.method ?? 'GET', headers, redirect: 'manual' };
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    requestInit.body = JSON.stringify(init.body);
  }
  const res = await fetch(`${api}${path}`, requestInit);
  const text = await res.text();
  const json = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : null;
  return { status: res.status, json, text, headers: res.headers };
}

/** 直接签发会话，等价于开发登录页点选人物后的结果 */
async function cookieFor(userId: string): Promise<string> {
  const issued = await issueSession(running.pool, CONFIG, userId, new Date());
  if (!issued) throw new Error(`无法为 ${userId} 签发会话`);
  return `${SESSION_COOKIE}=${issued.sid}`;
}

function decisionBody(userId: string, name: string, requestId: string): Record<string, unknown> {
  return {
    requestId,
    decision: 'allow',
    reason: '本机联调验证审批链路',
    actorId: userId,
    actorName: name,
  };
}

async function rejectionDetail(action: string): Promise<string[]> {
  return (await allAuditRows(running.pool))
    .filter((row) => row.action === action && row.result === 'deny')
    .map((row) => row.detail);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  await seedAll(testDb.pool);
  running = await startAdminServer({ ...CONFIG }, testDb.pool);
  api = `http://127.0.0.1:${running.port}/api/v1`;
  origin = `http://127.0.0.1:${running.port}`;
});

afterAll(async () => {
  await running.close();
  await testDb.drop();
});

describe('契约对齐', () => {
  it('25 条契约端点在服务端全部实现，method/path 逐字一致', () => {
    expect(ADMIN_ENDPOINTS).toHaveLength(25);
    // 端点名逐条核对：新增市场审计写入端点必须真实存在，避免以后只改数字
    expect(
      ADMIN_ENDPOINTS.some(
        (endpoint) =>
          endpoint.id === 'marketAuditWrite' &&
          endpoint.method === 'POST' &&
          endpoint.path === '/market/audit/events',
      ),
    ).toBe(true);
    expect(() => assertContractAlignment(buildRoutes())).not.toThrow();
  });

  it('登录入口存在：GET / 返回开发登录页，SSO 入口 302 到选择页（不再 404）', async () => {
    const page = await fetch(origin);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('本机开发登录');
    const start = await fetch(`${api}/auth/dingtalk/start?redirect=%23%2Fworkbench`, {
      redirect: 'manual',
    });
    expect(start.status).toBe(302);
    expect(start.headers.get('location')).toBe('/dev-login?redirect=%23%2Fworkbench');
  });
});

describe('S3 三组拒绝证据', () => {
  it('① 未登录：401 UNAUTHENTICATED，且写入 auth.guard 拒绝事件', async () => {
    const before = (await allAuditRows(running.pool)).length;
    const result = await call('/admin/audit');
    expect(result.status).toBe(401);
    expect(result.json?.['code']).toBe('UNAUTHENTICATED');
    const rows = await allAuditRows(running.pool);
    expect(rows.length).toBe(before + 1);
    const last = rows[rows.length - 1];
    expect(last?.action).toBe('auth.guard');
    expect(last?.result).toBe('deny');
    expect(last?.actorId).toBe('anon');
    expect(last?.targetId).toBe('/api/v1/admin/audit');
  });

  it('② 已登录但角色不足：403 SCOPE_DENIED，并写入 authz.reject', async () => {
    const cookie = await cookieFor('u-user'); // ADM-USER 对 entitlement 只有 R，审批需 W
    const result = await call('/admin/entitlements/req-001/decision', {
      cookie,
      method: 'POST',
      body: decisionBody('u-user', '周洋', 'req-001'),
    });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
    expect(
      (await rejectionDetail('authz.reject')).some((detail) => detail.includes('角色不足')),
    ).toBe(true);
  });

  it('③ 许可 effect=deny：拒绝且**不返回任何数据**（不是空列表）', async () => {
    const cookie = await cookieFor('u-aud-denied'); // ADM-AUD + user 级 deny(audit)
    const result = await call('/admin/audit', { cookie });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
    // 无 items / chainValid / snapshotAt：不能用「空结果」掩盖拒绝
    expect(result.json).not.toHaveProperty('items');
    expect(result.json).not.toHaveProperty('chainValid');
    expect(result.text).not.toContain('"items"');
    expect(
      (await rejectionDetail('authz.reject')).some((detail) => detail.includes('许可被显式拒绝')),
    ).toBe(true);
  });
});

describe('审批业务前置（服务端权威）', () => {
  it('自审冲突：申请人是审批人本人 → 403 APPROVAL_SELF_DENIED', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/entitlements/req-003/decision', {
      cookie,
      method: 'POST',
      body: decisionBody('u-dept', '王强', 'req-003'),
    });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('APPROVAL_SELF_DENIED');
  });

  it('角色越级：需 ADM-SUPER 的申请不能被 ADM-DEPT 审批 → 403 ROLE_ESCALATION_DENIED', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/entitlements/req-002/decision', {
      cookie,
      method: 'POST',
      body: decisionBody('u-dept', '王强', 'req-002'),
    });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('ROLE_ESCALATION_DENIED');
  });

  it('冒充身份：请求体 actorId 与会话不一致 → 403，且不落 grant', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/entitlements/req-001/decision', {
      cookie,
      method: 'POST',
      body: decisionBody('u-super', '张启明', 'req-001'),
    });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
    const grants = await call('/admin/entitlements/grants', { cookie });
    const items = grants.json as unknown as Array<Record<string, unknown>>;
    expect(items.some((grant) => grant['requestId'] === 'req-001')).toBe(false);
  });

  it('理由 <5 字 → 400 REASON_REQUIRED（不是 403）', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/entitlements/req-004/decision', {
      cookie,
      method: 'POST',
      body: { ...decisionBody('u-dept', '王强', 'req-004'), reason: '同意' },
    });
    expect(result.status).toBe(400);
    expect(result.json?.['code']).toBe('REASON_REQUIRED');
  });
});

describe('导出角色校验', () => {
  it('ADM-DEPT 只有 R，不足以导出 → 403', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call(
      `/admin/audit/export?purpose=${encodeURIComponent('季度合规检查')}&role=ADM-DEPT`,
      { cookie },
    );
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
  });

  it('声明未持有的高权角色（ADM-SUPER）→ 403', async () => {
    const cookie = await cookieFor('u-aud');
    const result = await call(
      `/admin/audit/export?purpose=${encodeURIComponent('季度合规检查')}&role=ADM-SUPER`,
      { cookie },
    );
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
    expect(
      (await rejectionDetail('authz.reject')).some((detail) => detail.includes('不属于当前会话')),
    ).toBe(true);
  });

  it('ADM-AUD 导出成功：200 + CSV，且审计链记 audit.export', async () => {
    const cookie = await cookieFor('u-aud');
    const result = await call(
      `/admin/audit/export?purpose=${encodeURIComponent('季度合规检查')}&role=ADM-AUD`,
      { cookie },
    );
    expect(result.status).toBe(200);
    expect(result.json?.['rowCount']).toBeGreaterThan(0);
    expect(String(result.json?.['csv'])).toContain('eventId');
    const rows = await allAuditRows(running.pool);
    expect(rows.some((row) => row.action === 'audit.export' && row.result === 'allow')).toBe(true);
  });
});

describe('成功路径与数据可见性', () => {
  it('ADM-DEPT 审批本部门子树内的申请：200 + grant 落库', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/entitlements/req-001/decision', {
      cookie,
      method: 'POST',
      body: decisionBody('u-dept', '王强', 'req-001'),
    });
    expect(result.status).toBe(200);
    expect(result.json?.['status']).toBe('approved');
    expect(result.json?.['auditEventId']).toMatch(/^evt_/);
    const grant = result.json?.['grant'] as Record<string, unknown> | null;
    expect(grant?.['requestId']).toBe('req-001');
    expect(grant?.['grantedBy']).toBe('u-dept');
  });

  it('批准 model.custom 申请：license 落库，/me 与成员详情均可读', async () => {
    const deptCookie = await cookieFor('u-dept');
    const decided = await call('/admin/entitlements/req-005/decision', {
      cookie: deptCookie,
      method: 'POST',
      body: decisionBody('u-dept', '王强', 'req-005'),
    });
    expect(decided.status).toBe(200);
    expect(decided.json?.['status']).toBe('approved');

    // 桌面端读取的是 /me.licenses；只写 grant 不写 license 时这里会是空的
    const userCookie = await cookieFor('u-user');
    const me = await call('/me', { cookie: userCookie });
    expect(me.status).toBe(200);
    const licenses = me.json?.['licenses'] as Array<Record<string, unknown>>;
    const byo = licenses.find(
      (item) => item['resourceType'] === 'model.custom' && item['resourceId'] === 'byo',
    );
    expect(byo?.['effect']).toBe('allow');

    // 后台成员列表同样要能看到这条许可
    const members = await call('/admin/members?q=%E5%91%A8%E6%B4%8B', { cookie: deptCookie });
    expect(members.status).toBe(200);
    const items = members.json?.['items'] as Array<Record<string, unknown>>;
    const member = items.find((item) => item['userId'] === 'u-user');
    const entitlements = member?.['entitlements'] as Array<Record<string, unknown>>;
    expect(
      entitlements.some(
        (item) => item['resourceType'] === 'model.custom' && item['effect'] === 'allow',
      ),
    ).toBe(true);
  });

  it('重复审批同一申请 → 400 INVALID_REQUEST', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/entitlements/req-001/decision', {
      cookie,
      method: 'POST',
      body: decisionBody('u-dept', '王强', 'req-001'),
    });
    expect(result.status).toBe(400);
    expect(result.json?.['code']).toBe('INVALID_REQUEST');
  });

  it('审计查询：ADM-AUD 200，chainValid=true，拒绝事件可查', async () => {
    const cookie = await cookieFor('u-aud');
    const result = await call('/admin/audit?limit=100', { cookie });
    expect(result.status).toBe(200);
    expect(result.json?.['chainValid']).toBe(true);
    const items = result.json?.['items'] as Array<Record<string, unknown>>;
    expect(items.some((item) => item['result'] === 'deny')).toBe(true);
  });

  it('部门树按 dept 范围裁剪：ADM-DEPT 看不到集团总部与兄弟部门', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/departments', { cookie });
    expect(result.status).toBe(200);
    const roots = result.json as unknown as Array<Record<string, unknown>>;
    expect(roots.map((node) => node['deptId'])).toEqual(['dept-it']);
    const children = roots[0]?.['children'] as Array<Record<string, unknown>>;
    expect(children.map((node) => node['deptId'])).toEqual(['dept-it-ai']);
  });

  it('成员分页按 dept 范围裁剪（3 人）', async () => {
    const cookie = await cookieFor('u-dept');
    const result = await call('/admin/members?limit=2', { cookie });
    expect(result.status).toBe(200);
    expect(result.json?.['total']).toBe(3);
    expect((result.json?.['items'] as unknown[]).length).toBe(2);
    expect(result.json?.['nextCursor']).toBe('2');
  });

  it('收敛端点 /market/packages 与 /templates 返回种子数据', async () => {
    const cookie = await cookieFor('u-user');
    const packages = await call('/market/packages?type=plugin', { cookie });
    expect(packages.status).toBe(200);
    expect(packages.json?.['total']).toBe(1);
    const templates = await call('/templates', { cookie });
    expect(templates.status).toBe(200);
    expect((templates.json as unknown as unknown[]).length).toBe(2);
  });

  it('钉钉快照是契约形状 {org,departments,members,syncedAt}', async () => {
    const cookie = await cookieFor('u-super');
    const result = await call('/admin/dingtalk/snapshot', { cookie });
    expect(result.status).toBe(200);
    expect(Object.keys(result.json ?? {}).sort()).toEqual(
      ['departments', 'members', 'org', 'syncedAt'].sort(),
    );
  });

  it('/me 返回会话：身份、组织与许可全部来自服务端', async () => {
    const cookie = await cookieFor('u-aud-denied');
    const result = await call('/me', { cookie });
    expect(result.status).toBe(200);
    const user = result.json?.['user'] as Record<string, unknown>;
    expect(user['userId']).toBe('u-aud-denied');
    const licenses = result.json?.['licenses'] as Array<Record<string, unknown>>;
    expect(licenses.some((item) => item['effect'] === 'deny')).toBe(true);
  });
});

describe('更新通道：发布 → 客户端清单 → 下架', () => {
  const publishBody = {
    channelId: 'chan-mac-arm64-stable',
    version: '1.4.0',
    build: 140,
    sequence: 1,
    artifactUrl: 'https://download.example.com/Aster-1.4.0-arm64.zip',
    sha256: 'b'.repeat(64),
    sizeBytes: 2048,
    keyId: 'key-2026',
    signature: Buffer.from('integration-signature-payload').toString('base64'),
    notes: 'P6 联调版本',
    minimumVersion: '1.2.0',
  };

  it('SUPER 发布后通道当前版本更新，客户端清单匿名可取且带签名', async () => {
    const cookie = await cookieFor('u-super');
    const before = await call('/admin/updates/channels', { cookie });
    expect(before.status).toBe(200);
    expect((before.json as unknown as unknown[]).length).toBe(2);

    const published = await call('/admin/updates/releases', {
      cookie,
      method: 'POST',
      body: publishBody,
    });
    expect(published.status).toBe(201);
    expect(published.json?.['sequence']).toBe(1);
    expect(published.json?.['yankedAt']).toBeNull();

    const channels = await call('/admin/updates/channels', { cookie });
    const stable = (channels.json as unknown as Array<Record<string, unknown>>).find(
      (channel) => channel['channelId'] === 'chan-mac-arm64-stable',
    );
    expect(stable?.['currentVersion']).toBe('1.4.0');

    const manifest = await call('/updates/darwin/arm64/stable/manifest.json');
    expect(manifest.status).toBe(200);
    expect(manifest.json?.['version']).toBe('1.4.0');
    expect(manifest.json?.['sha256']).toBe(publishBody.sha256);
    expect(manifest.json?.['signature']).toBe(publishBody.signature);
    expect(manifest.json?.['minimumVersion']).toBe('1.2.0');
    expect(manifest.json?.['artifactName']).toBe('Aster-1.4.0-arm64.zip');

    const rows = await allAuditRows(running.pool);
    const publishAudit = rows.find((row) => row.action === 'update.release.publish');
    expect(publishAudit?.targetId).toBe(published.json?.['releaseId']);
    expect(publishAudit?.detail).toContain(publishBody.sha256);
  });

  it('创建通道并修改灰度/强制后落库，写操作分别留审计', async () => {
    const cookie = await cookieFor('u-super');
    const created = await call('/admin/updates/channels', {
      cookie,
      method: 'POST',
      body: { platform: 'win32', arch: 'x64', name: 'beta', rolloutPercent: 10 },
    });
    expect(created.status).toBe(201);
    const channelId = created.json?.['channelId'] as string;
    expect(created.json?.['enabled']).toBe(true);

    const updated = await call(`/admin/updates/channels/${channelId}`, {
      cookie,
      method: 'POST',
      body: { rolloutPercent: 35, required: true, enabled: false },
    });
    expect(updated.status).toBe(200);
    expect(updated.json?.['rolloutPercent']).toBe(35);
    expect(updated.json?.['required']).toBe(true);
    expect(updated.json?.['enabled']).toBe(false);

    // 停用通道的客户端清单必须是 204（不是错误）
    const manifest = await call('/updates/win32/x64/beta/manifest.json');
    expect(manifest.status).toBe(204);

    const rows = await allAuditRows(running.pool);
    expect(rows.some((row) => row.action === 'update.channel.create')).toBe(true);
    expect(
      rows.some(
        (row) =>
          row.action === 'update.channel.update' &&
          row.targetId === channelId &&
          row.detail?.includes('"rolloutPercent":35') === true,
      ),
    ).toBe(true);
  });

  it('同通道重复 sequence 被拒绝，且不产生第二条发布记录', async () => {
    const cookie = await cookieFor('u-super');
    const duplicate = await call('/admin/updates/releases', {
      cookie,
      method: 'POST',
      body: { ...publishBody, version: '1.4.1', build: 141 },
    });
    expect(duplicate.status).toBe(400);
    const history = await call('/admin/updates/releases?channelId=chan-mac-arm64-stable', {
      cookie,
    });
    expect((history.json as unknown as unknown[]).length).toBe(1);
  });

  it('ADM-AUD 只读：发布被 403 且审计留 deny', async () => {
    const cookie = await cookieFor('u-aud');
    const denied = await call('/admin/updates/releases', {
      cookie,
      method: 'POST',
      body: { ...publishBody, sequence: 2 },
    });
    expect(denied.status).toBe(403);
    const rows = await allAuditRows(running.pool);
    expect(
      rows.some(
        (row) =>
          row.action === 'authz.reject' &&
          row.result === 'deny' &&
          row.targetId.includes('/admin/updates/releases'),
      ),
    ).toBe(true);
  });

  it('下架后 currentVersion 回退为空，客户端清单变 204', async () => {
    const cookie = await cookieFor('u-super');
    const history = await call('/admin/updates/releases?channelId=chan-mac-arm64-stable', {
      cookie,
    });
    const releaseId = (history.json as unknown as Array<Record<string, unknown>>)[0]?.[
      'releaseId'
    ] as string;
    const yanked = await call(`/admin/updates/releases/${releaseId}/yank`, {
      cookie,
      method: 'POST',
      body: { reason: '联调下架：验证客户端回到无更新' },
    });
    expect(yanked.status).toBe(200);
    expect(yanked.json?.['yankedAt']).not.toBeNull();

    const channels = await call('/admin/updates/channels', { cookie });
    const stable = (channels.json as unknown as Array<Record<string, unknown>>).find(
      (channel) => channel['channelId'] === 'chan-mac-arm64-stable',
    );
    expect(stable?.['currentVersion']).toBeNull();

    const manifest = await call('/updates/darwin/arm64/stable/manifest.json');
    expect(manifest.status).toBe(204);
    expect(manifest.text).toBe('');

    const rows = await allAuditRows(running.pool);
    const yankAudit = rows.find((row) => row.action === 'update.release.yank');
    expect(yankAudit?.detail).toContain('联调下架');
  });
});

describe('持久化：写 → 关池 → 重连 → 读回', () => {
  it('Postgres 落盘后数据仍在（不是内存态）', async () => {
    const db = await createTestDatabase();
    await seedAll(db.pool);
    const pool = await db.reopen();
    expect((await getOrg(pool))?.name).toBe('华源能源集团');
    const members = await pool.query<{ total: number }>(
      'SELECT COUNT(*)::int AS total FROM member',
    );
    expect(members.rows[0]?.total).toBe(10);
    await db.drop();
  });
});
