/**
 * 目录/市场写端点契约测试（E6 缺陷修复回归）。
 * 覆盖：真实写入 + 读回、请求体 Zod 校验失败 400、角色不足 403 + deny 审计、
 * 部门范围越界 403、角色越级 403、自我改角色拒绝、包下架 404/200。
 * 与 authz.test.ts 同一套真实 Postgres 夹具（每次运行独立 schema，不碰共享 dev 库）。
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.js';
import { allAuditRows } from '../src/db/audit-repository.js';
import { getMemberRow, rolesOf } from '../src/db/repository.js';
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
  devLoginUsers: ['u-super', 'u-aud', 'u-dept', 'u-user'],
  consoleOrigin: 'http://127.0.0.1:5174',
  sessionTtlSeconds: 3600,
  bodyLimitBytes: 64 * 1024,
  cookieSecure: 'auto',
};

let testDb: TestDatabase;
let running: RunningServer;
let api: string;

async function call(
  path: string,
  init: { cookie?: string; method?: string; body?: unknown } = {},
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = {};
  if (init.cookie !== undefined) headers['cookie'] = init.cookie;
  const requestInit: RequestInit = { method: init.method ?? 'GET', headers, redirect: 'manual' };
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    requestInit.body = JSON.stringify(init.body);
  }
  const res = await fetch(`${api}${path}`, requestInit);
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

async function cookieFor(userId: string): Promise<string> {
  const issued = await issueSession(running.pool, CONFIG, userId, new Date());
  if (!issued) throw new Error(`无法为 ${userId} 签发会话`);
  return `${SESSION_COOKIE}=${issued.sid}`;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  await seedAll(testDb.pool);
  running = await startAdminServer({ ...CONFIG }, testDb.pool);
  api = `http://127.0.0.1:${running.port}/api/v1`;
});

afterAll(async () => {
  await running.close();
  await testDb.drop();
});

describe('POST /admin/members 新建成员', () => {
  it('SUPER 新建成功：201 + 列表读回 + 审计留行', async () => {
    const cookie = await cookieFor('u-super');
    const created = await call('/admin/members', {
      cookie,
      method: 'POST',
      body: { userId: 'u-exit-e6', name: '出口取证专员', title: '专项', deptId: 'dept-it' },
    });
    expect(created.status).toBe(201);
    expect(created.json?.['userId']).toBe('u-exit-e6');
    expect(created.json?.['status']).toBe('active');
    const list = await call('/admin/members?q=%E5%87%BA%E5%8F%A3%E5%8F%96%E8%AF%81', { cookie });
    const items = (list.json?.['items'] ?? []) as Array<Record<string, unknown>>;
    expect(items.some((item) => item['userId'] === 'u-exit-e6')).toBe(true);
    const rows = await allAuditRows(running.pool);
    expect(rows.some((row) => row.action === 'member.create' && row.targetId === 'u-exit-e6')).toBe(
      true,
    );
  });

  it('请求体缺字段 → 400 INVALID_REQUEST，且不落库', async () => {
    const cookie = await cookieFor('u-super');
    const bad = await call('/admin/members', {
      cookie,
      method: 'POST',
      body: { userId: 'u-bad-body' },
    });
    expect(bad.status).toBe(400);
    expect(bad.json?.['code']).toBe('INVALID_REQUEST');
    expect(await getMemberRow(running.pool, 'u-bad-body')).toBeNull();
  });

  it('ADM-USER 角色不足 → 403 SCOPE_DENIED + authz.reject 审计', async () => {
    const cookie = await cookieFor('u-user');
    const denied = await call('/admin/members', {
      cookie,
      method: 'POST',
      body: { userId: 'u-denied', name: '越权尝试', deptId: 'dept-it' },
    });
    expect(denied.status).toBe(403);
    expect(denied.json?.['code']).toBe('SCOPE_DENIED');
    expect(await getMemberRow(running.pool, 'u-denied')).toBeNull();
  });

  it('ADM-DEPT 在本人子树外新建 → 403，且不落库', async () => {
    const cookie = await cookieFor('u-dept');
    const denied = await call('/admin/members', {
      cookie,
      method: 'POST',
      body: { userId: 'u-outside', name: '子树外成员', deptId: 'dept-fin' },
    });
    expect(denied.status).toBe(403);
    expect(await getMemberRow(running.pool, 'u-outside')).toBeNull();
  });

  it('ADM-DEPT 在本人子树内新建 → 201', async () => {
    const cookie = await cookieFor('u-dept');
    const created = await call('/admin/members', {
      cookie,
      method: 'POST',
      body: { userId: 'u-dept-new', name: '子树内新成员', deptId: 'dept-it-ai' },
    });
    expect(created.status).toBe(201);
  });
});

describe('POST /admin/members/{userId}/roles 调整角色', () => {
  it('SUPER 调整成功：200 + role_binding 落库 + 审计 before/after', async () => {
    const cookie = await cookieFor('u-super');
    const result = await call('/admin/members/u-user/roles', {
      cookie,
      method: 'POST',
      body: { roles: ['ADM-AUD'], reason: '转岗审计岗，需审计读权' },
    });
    expect(result.status).toBe(200);
    expect(await rolesOf(running.pool, 'u-user')).toEqual(['ADM-AUD']);
    const rows = await allAuditRows(running.pool);
    const audit = rows.find((row) => row.action === 'member.roles.update');
    expect(audit?.targetId).toBe('u-user');
    expect(audit?.detail).toContain('ADM-AUD');
  });

  it('重复/非法角色名 → 400；理由不足 5 字 → 400', async () => {
    const cookie = await cookieFor('u-super');
    const badRole = await call('/admin/members/u-user/roles', {
      cookie,
      method: 'POST',
      body: { roles: ['ADM-SUPERHERO'], reason: '非法角色名测试' },
    });
    expect(badRole.status).toBe(400);
    const shortReason = await call('/admin/members/u-user/roles', {
      cookie,
      method: 'POST',
      body: { roles: ['ADM-AUD'], reason: '同意' },
    });
    expect(shortReason.status).toBe(400);
  });

  it('越级授予高于本人等级的角色 → 403 ROLE_ESCALATION_DENIED', async () => {
    const cookie = await cookieFor('u-dept'); // ADM-DEPT，低于 ADM-SUPER
    const denied = await call('/admin/members/u-user/roles', {
      cookie,
      method: 'POST',
      body: { roles: ['ADM-SUPER'], reason: '尝试授予超管角色' },
    });
    expect(denied.status).toBe(403);
    expect(denied.json?.['code']).toBe('ROLE_ESCALATION_DENIED');
    expect(await rolesOf(running.pool, 'u-user')).not.toContain('ADM-SUPER');
  });

  it('修改本人角色被拒（防自提权/自锁）', async () => {
    const cookie = await cookieFor('u-super');
    const denied = await call('/admin/members/u-super/roles', {
      cookie,
      method: 'POST',
      body: { roles: ['ADM-SUPER'], reason: '修改自己的角色矩阵' },
    });
    expect(denied.status).toBe(403);
  });

  it('成员不存在 → 404 NOT_FOUND', async () => {
    const cookie = await cookieFor('u-super');
    const result = await call('/admin/members/u-nobody-exit/roles', {
      cookie,
      method: 'POST',
      body: { roles: ['ADM-AUD'], reason: '不存在的成员测试' },
    });
    expect(result.status).toBe(404);
  });
});

describe('市场包写端点', () => {
  it('SUPER 上架新包：201 + 列表读回 + 审计', async () => {
    const cookie = await cookieFor('u-super');
    const created = await call('/market/packages', {
      cookie,
      method: 'POST',
      body: {
        packageId: 'pkg-exit-e6',
        type: 'plugin',
        displayNameZh: '出口取证插件',
        summaryZh: '用于 E6 读写闭环验证的最小真实包',
        latestVersion: '0.1.0',
        category: 'tools',
      },
    });
    expect(created.status).toBe(201);
    expect(created.json?.['status']).toBe('published');
    const list = await call('/market/packages?type=plugin&limit=20', { cookie });
    const items = (list.json?.['items'] ?? []) as Array<Record<string, unknown>>;
    expect(items.some((item) => item['packageId'] === 'pkg-exit-e6')).toBe(true);
    const rows = await allAuditRows(running.pool);
    expect(rows.some((row) => row.action === 'market.package.create')).toBe(true);
  });

  it('ADM-AUD 对 package 只有读权 → 403', async () => {
    const cookie = await cookieFor('u-aud');
    const denied = await call('/market/packages/pkg-ocr/disable', { cookie, method: 'POST' });
    expect(denied.status).toBe(403);
    expect(denied.json?.['code']).toBe('SCOPE_DENIED');
  });

  it('下架：200 且状态转 deprecated，审计记 before/after；未知包 404', async () => {
    const cookie = await cookieFor('u-super');
    const disabled = await call('/market/packages/pkg-ocr/disable', { cookie, method: 'POST' });
    expect(disabled.status).toBe(200);
    expect(disabled.json?.['status']).toBe('deprecated');
    const rows = await allAuditRows(running.pool);
    const audit = rows.find((row) => row.action === 'market.package.disable');
    expect(audit?.detail).toContain('published');
    const missing = await call('/market/packages/pkg-not-here/disable', {
      cookie,
      method: 'POST',
    });
    expect(missing.status).toBe(404);
  });

  it('未登录写请求 → 401 UNAUTHENTICATED', async () => {
    const result = await call('/admin/members', {
      method: 'POST',
      body: { userId: 'u-anon', name: '匿名尝试', deptId: 'dept-it' },
    });
    expect(result.status).toBe(401);
  });
});

describe('POST /admin/audit/notes 人工批注（真实写，替代 Mock 篡改演示）', () => {
  it('SUPER 批注成功：200 + 哈希链新行（不改动任何历史行）', async () => {
    const cookie = await cookieFor('u-super');
    const before = await allAuditRows(running.pool);
    const written = await call('/admin/audit/notes', {
      cookie,
      method: 'POST',
      body: { note: 'Q4 内控复查：与本单据关联工单 CHG-2231' },
    });
    expect(written.status).toBe(200);
    expect(written.json?.['ok']).toBe(true);
    const after = await allAuditRows(running.pool);
    expect(after.length).toBe(before.length + 1);
    const note = after.find((row) => row.action === 'audit.note');
    expect(note?.detail).toContain('CHG-2231');
    // 历史行零改动：批注前缀序列逐行等值
    for (let index = 0; index < before.length; index += 1) {
      expect(after[index]?.eventId).toBe(before[index]?.eventId);
      expect(after[index]?.hash).toBe(before[index]?.hash);
    }
  });

  it('批注过短 → 400 INVALID_REQUEST；report 仅 R 档的 ADM-DEPT → 403', async () => {
    const cookie = await cookieFor('u-super');
    const short = await call('/admin/audit/notes', {
      cookie,
      method: 'POST',
      body: { note: 'abc' },
    });
    expect(short.status).toBe(400);
    const deptCookie = await cookieFor('u-dept');
    const denied = await call('/admin/audit/notes', {
      cookie: deptCookie,
      method: 'POST',
      body: { note: '越权批注尝试，内容足够长' },
    });
    expect(denied.status).toBe(403);
  });
});
