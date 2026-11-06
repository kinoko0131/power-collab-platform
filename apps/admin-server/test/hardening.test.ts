/**
 * 验收 F1–F8 的回归用例（黑盒 HTTP + 启动入口）。
 * 这些用例的共同点：**先证明漏洞可被利用，再证明修好后不可利用**——
 * 因此每条都断言具体数字或具体状态码，而不是「返回 403 就算过」。
 * 持久层已迁到 Postgres：每个用例组用独立 schema，直插夹具也走真实 SQL。
 * 作者：Sam（@sam）
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, type ServerConfig } from '../src/config.js';
import { allAuditRows } from '../src/db/audit-repository.js';
import { execute } from '../src/db/sql.js';
import { startAdminServer, type RunningServer } from '../src/http/server.js';
import { SESSION_COOKIE, issueSession } from '../src/http/session.js';
import { seedAll } from '../src/seed.js';
import { createTestDatabase, testDatabaseUrl, type TestDatabase } from './db-helper.js';

const APP_DIR = fileURLToPath(new URL('../', import.meta.url));
const VERIFIER = fileURLToPath(new URL('../scripts/verify-audit-csv.mjs', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  scripts: { start: string };
};

const DATABASE_URL = testDatabaseUrl();

/** 开发态配置：白名单只含 6 人，用来证明「页面只出白名单身份」 */
const DEV: ServerConfig = {
  port: 0,
  host: '127.0.0.1',
  database: { connectionString: DATABASE_URL },
  deployment: 'development',
  devLogin: true,
  devLoginUsers: ['u-super', 'u-aud', 'u-dept', 'u-user', 'u-aud-denied', 'u-org'],
  consoleOrigin: 'http://127.0.0.1:5174',
  sessionTtlSeconds: 3600,
  bodyLimitBytes: 64 * 1024,
  cookieSecure: 'auto',
};

interface Harness extends RunningServer {
  readonly testDb: TestDatabase;
  dispose(): Promise<void>;
}

async function startWith(config: ServerConfig): Promise<Harness> {
  const testDb = await createTestDatabase();
  await seedAll(testDb.pool);
  const server = await startAdminServer({ ...config }, testDb.pool);
  return {
    ...server,
    testDb,
    dispose: async () => {
      await server.close();
      await testDb.drop();
    },
  };
}

interface CallResult {
  readonly status: number;
  readonly json: Record<string, unknown> | null;
  readonly text: string;
  readonly headers: Headers;
}

async function call(
  base: string,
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
  const res = await fetch(`${base}${path}`, requestInit);
  const text = await res.text();
  return {
    status: res.status,
    json: text.length > 0 ? JSON.parse(text) : null,
    text,
    headers: res.headers,
  };
}

let running: Harness;
let api: string;
let origin: string;
const issued = new Map<string, string>();

async function cookieFor(userId: string): Promise<string> {
  const cached = issued.get(userId);
  if (cached !== undefined) return cached;
  const session = await issueSession(running.pool, DEV, userId, new Date());
  if (!session) throw new Error(`无法为 ${userId} 签发会话`);
  const cookie = `${SESSION_COOKIE}=${session.sid}`;
  issued.set(userId, cookie);
  return cookie;
}

beforeAll(async () => {
  running = await startWith(DEV);
  api = `http://127.0.0.1:${running.port}/api/v1`;
  origin = `http://127.0.0.1:${running.port}`;
});

afterAll(async () => {
  await running.dispose();
});

describe('F1 开发登录默认关闭（开关 + 非生产 + 白名单 三重门控）', () => {
  it('生产默认：不签发会话，登录页不列任何身份', async () => {
    // 端口隔离：用临时端口（0）起服务，避免与本机常驻的 8787 admin-server 撞车
    const prod = { ...loadConfig({ NODE_ENV: 'production', DATABASE_URL }), port: 0 };
    expect(prod.deployment).toBe('production');
    expect(prod.devLogin).toBe(false);
    // 部署态读不到时按生产处理（fail-closed）
    expect(loadConfig({ DATABASE_URL }).deployment).toBe('production');

    const srv = await startWith(prod);
    const base = `http://127.0.0.1:${srv.port}`;
    const page = await fetch(`${base}/dev-login`);
    expect(await page.text()).not.toContain('张启明');
    const res = await fetch(`${base}/api/v1/auth/dev/session?as=u-super`, { redirect: 'manual' });
    expect(res.status).toBe(503);
    expect(res.headers.get('set-cookie')).toBeNull();
    await srv.dispose();
  });

  it('生产 + 开关为真 → 拒绝启动（进程 exit≠0，明确原因）', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        ADMIN_DEV_LOGIN: '1',
        ADMIN_DEV_LOGIN_USERS: 'u-super',
        DATABASE_URL,
      }),
    ).toThrow(ConfigError);

    // 以实际部署命令为准，避免只修测试参数后生产入口仍无法加载 TS。
    const [command, ...args] = manifest.scripts.start.split(/\s+/u);
    expect(command).toBe('node');
    const child = spawnSync(process.execPath, args, {
      cwd: APP_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        ADMIN_DEV_LOGIN: '1',
        ADMIN_DEV_LOGIN_USERS: 'u-super',
        DATABASE_URL,
      },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(child.status).toBe(1);
    expect(child.stderr).toContain('启动失败');
    expect(child.stderr).toContain('禁止开启开发登录');
  });

  it('非生产 + 开关假 → 关闭态（不列身份、dev/session 503）', async () => {
    const off = loadConfig({ NODE_ENV: 'development', DATABASE_URL });
    expect(off.deployment).toBe('development');
    expect(off.devLogin).toBe(false);

    const srv = await startWith({ ...DEV, devLogin: false });
    const base = `http://127.0.0.1:${srv.port}`;
    expect(await (await fetch(`${base}/dev-login`)).text()).not.toContain('u-user');
    const res = await fetch(`${base}/api/v1/auth/dev/session?as=u-user`, { redirect: 'manual' });
    expect(res.status).toBe(503);
    await srv.dispose();
  });

  it('开关为真但白名单为空 → 拒绝启动', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'development', ADMIN_DEV_LOGIN: '1', DATABASE_URL }),
    ).toThrow(/ADMIN_DEV_LOGIN_USERS 为空/);
  });

  it('非生产 + 开关真 + 白名单 → 只出白名单身份，白名单外一律拒绝', async () => {
    const page = await (await fetch(`${origin}/dev-login`)).text();
    expect(page).toContain('周洋');
    // 白名单外（模板管理员孙倩）不得出现在页面上
    expect(page).not.toContain('孙倩');

    const denied = await call(api, '/auth/dev/session?as=u-tpl');
    expect(denied.status).toBe(403);
    expect(denied.json?.['code']).toBe('SCOPE_DENIED');

    const allowed = await call(api, '/auth/dev/session?as=u-user');
    expect(allowed.status).toBe(302);
    const setCookie = allowed.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
  });
});

describe('F2 快照与 /admin/members 同一套成员范围', () => {
  it('u-user=1 / u-dept=3 / u-super=10，部门树同步裁剪', async () => {
    const cases = [
      ['u-user', 1, 1],
      ['u-dept', 3, 1],
      ['u-super', 10, 1],
    ] as const;
    for (const [userId, expectedMembers, expectedDepts] of cases) {
      const cookie = await cookieFor(userId);
      const members = await call(api, '/admin/members?limit=100', { cookie });
      const snapshot = await call(api, '/admin/dingtalk/snapshot', { cookie });
      const snapshotMembers = snapshot.json?.['members'] as unknown[];
      const snapshotDepts = snapshot.json?.['departments'] as unknown[];
      expect({ user: userId, members: members.json?.['total'] }).toEqual({
        user: userId,
        members: expectedMembers,
      });
      expect({ user: userId, snapshot: snapshotMembers.length }).toEqual({
        user: userId,
        snapshot: expectedMembers,
      });
      expect(snapshotDepts.length).toBe(expectedDepts);
    }
  });
});

describe('F3 导出必须同时具备 audit 读与 report 导出', () => {
  const exportPath = `/admin/audit/export?purpose=${encodeURIComponent('季度合规检查')}&role=ADM-AUD`;

  it('deny(audit) → 403，且响应体不含 csv/filename/rowCount', async () => {
    const result = await call(api, exportPath, { cookie: await cookieFor('u-aud-denied') });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
    expect(result.text).not.toContain('csv');
    expect(result.text).not.toContain('filename');
    expect(result.text).not.toContain('rowCount');
  });

  it('deny(report) → 403（audit 通过也不能导出）', async () => {
    const cookie = await cookieFor('u-aud');
    await execute(
      running.pool,
      `INSERT INTO license (license_id, subject_type, subject_id, resource_type, resource_id, label, effect, reason)
       VALUES ('lic-test-report-deny', 'user', 'u-aud', 'report', 'report', '报表导出', 'deny', '测试用：暂停报表导出')`,
    );
    try {
      const result = await call(api, exportPath, { cookie });
      expect(result.status).toBe(403);
      expect(result.json?.['code']).toBe('SCOPE_DENIED');
      expect(result.text).not.toContain('csv');
    } finally {
      await execute(running.pool, 'DELETE FROM license WHERE license_id = $1', [
        'lic-test-report-deny',
      ]);
    }
  });

  it('两项都 allow 且角色真实持有 → 200 + CSV', async () => {
    const result = await call(api, exportPath, { cookie: await cookieFor('u-aud') });
    expect(result.status).toBe(200);
    expect(result.json?.['rowCount']).toBeGreaterThan(0);
  });
});

describe('F4 /admin/audit 的 dept 范围在服务端落实', () => {
  it('u-dept 只读到 dept-it 子树的成员事件（返回条数 = 库内同范围行数）', async () => {
    const dbRows = await allAuditRows(running.pool);
    const allowed = new Set(['u-dept', 'u-user', 'u-rev']);
    const result = await call(api, '/admin/audit?limit=500', { cookie: await cookieFor('u-dept') });
    expect(result.status).toBe(200);
    const items = result.json?.['items'] as Array<{ actor: { id: string } }>;
    const expected = dbRows.filter((row) => allowed.has(row.actorId)).length;
    // 库里确实存在跨部门事件（u-aud-denied 在 dept-hq），否则这条对照没有意义
    expect(dbRows.some((row) => !allowed.has(row.actorId))).toBe(true);
    expect(items.length).toBe(expected);
    expect(items.every((item) => allowed.has(item.actor.id))).toBe(true);
  });
});

describe('F5 审计写入需要权限', () => {
  const body = { action: 'auth.guard', route: '/admin/audit', result: 'deny' };

  it('u-user → 403，链上不出现他提交的记录（只留一条拒绝留痕）', async () => {
    const before = (await allAuditRows(running.pool)).length;
    const result = await call(api, '/admin/audit/events', {
      cookie: await cookieFor('u-user'),
      method: 'POST',
      body,
    });
    expect(result.status).toBe(403);
    expect(result.json?.['code']).toBe('SCOPE_DENIED');
    const rows = await allAuditRows(running.pool);
    expect(rows.length).toBe(before + 1);
    expect(rows[rows.length - 1]?.action).toBe('authz.reject');
    expect(rows.some((row) => row.actorId === 'u-user' && row.action === 'auth.guard')).toBe(false);
  });

  it('u-super（全量审计范围）→ 200 且落链', async () => {
    const before = (await allAuditRows(running.pool)).length;
    const result = await call(api, '/admin/audit/events', {
      cookie: await cookieFor('u-super'),
      method: 'POST',
      body,
    });
    expect(result.status).toBe(200);
    const rows = await allAuditRows(running.pool);
    expect(rows.length).toBe(before + 1);
    const last = rows[rows.length - 1];
    expect(last?.action).toBe('auth.guard');
    expect(last?.actorId).toBe('u-super');
  });
});

describe('F6 导出 CSV 可独立复算链', () => {
  function cell(text: string): string[] {
    return text.slice(1, -1).split('","');
  }

  it('表头含 seq/orgId，按 seq 升序；只读 CSV 即可复算通过', async () => {
    const result = await call(
      api,
      `/admin/audit/export?purpose=${encodeURIComponent('季度合规检查')}&role=ADM-AUD`,
      { cookie: await cookieFor('u-aud') },
    );
    expect(result.status).toBe(200);
    const csv = String(result.json?.['csv']);
    const lines = csv.split('\n');
    const header = cell(lines[0] ?? '');
    expect(header).toContain('seq');
    expect(header).toContain('orgId');
    const seqs = lines.slice(1).map((line) => Number(cell(line)[0]));
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);

    const dir = mkdtempSync(join(tmpdir(), 'audit-csv-'));
    try {
      const good = join(dir, 'good.csv');
      writeFileSync(good, csv);
      const verify = spawnSync(process.execPath, [VERIFIER, good], { encoding: 'utf8' });
      const report = JSON.parse(verify.stdout) as { chainValid: boolean; checked: number };
      expect(report.chainValid).toBe(true);
      expect(report.checked).toBe(seqs.length);

      // 人为改一行哈希 → 必须报断链，并给出断点位置
      const tampered = [...lines];
      const lastIndex = tampered.length - 1;
      const cells = cell(tampered[lastIndex] ?? '');
      cells[header.indexOf('hash')] = 'f'.repeat(64);
      tampered[lastIndex] = cells.map((value) => `"${value}"`).join(',');
      const broken = join(dir, 'broken.csv');
      writeFileSync(broken, tampered.join('\n'));
      const bad = spawnSync(process.execPath, [VERIFIER, broken], { encoding: 'utf8' });
      const badReport = JSON.parse(bad.stdout) as { chainValid: boolean; brokenAt: string | null };
      expect(badReport.chainValid).toBe(false);
      expect(badReport.brokenAt).toBe(cell(lines[lastIndex] ?? '')[header.indexOf('eventId')]);
      expect(bad.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('F7 / F8 Cookie 健壮性与安全属性', () => {
  it('畸形 Cookie → 401（不是 5xx），且不泄露堆栈', async () => {
    const result = await call(api, '/me', { cookie: 'pc_admin_session=%E0%A4%A' });
    expect(result.status).toBe(401);
    expect(result.status).toBeLessThan(500);
    expect(result.json?.['code']).toBe('UNAUTHENTICATED');
    expect(result.text).not.toContain('URIError');
  });

  it('http 不加 Secure；x-forwarded-proto: https 时加 Secure', async () => {
    const plain = await fetch(`${api}/auth/dev/session?as=u-user`, { redirect: 'manual' });
    expect(plain.headers.get('set-cookie') ?? '').not.toContain('Secure');
    const https = await fetch(`${api}/auth/dev/session?as=u-user`, {
      redirect: 'manual',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(https.headers.get('set-cookie') ?? '').toContain('Secure');
  });

  it('显式 ADMIN_COOKIE_SECURE=always 时，本机 http 也下发 Secure', async () => {
    const cfg = {
      ...loadConfig({
        NODE_ENV: 'development',
        ADMIN_DEV_LOGIN: '1',
        ADMIN_DEV_LOGIN_USERS: 'u-user',
        ADMIN_COOKIE_SECURE: 'always',
        DATABASE_URL,
      }),
      port: 0,
    };
    expect(cfg.cookieSecure).toBe('always');
    const srv = await startWith(cfg);
    const base = `http://127.0.0.1:${srv.port}`;
    const res = await fetch(`${base}/api/v1/auth/dev/session?as=u-user`, { redirect: 'manual' });
    expect(res.headers.get('set-cookie') ?? '').toContain('Secure');
    await srv.dispose();
  });
});
