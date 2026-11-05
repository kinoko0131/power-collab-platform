/**
 * 种子重放回归（残留 R-5：`pnpm --filter @powercollab/admin-server seed` 退出码 1）。
 *
 * 这里锁死的三件事：
 * 1. 空 schema（全新环境）首次 seed 得到确定数据集；
 * 2. 同一 schema 连续第二次 seed 不再抛错——修复前是 23503 `template_owner_user_id_fkey`；
 * 3. 库里已有真实登录会话时 seed 仍可重放——修复前是 23503 `session_user_id_fkey`，
 *    即验收记录里那条 `schema:'public', table:'session'` 的报错。
 * 另加一条机器对账：`WIPE_TABLES` 的顺序必须与库内真实外键边拓扑相容，
 * 将来往 seed 里加表却放错位置，本用例直接红，不必等下次手工重跑才发现。
 *
 * 夹具与 authz.test.ts 同源：每个 describe 建一个独立 schema，结束即 DROP，不碰共享 dev 库的 public。
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import type { ServerConfig } from '../src/config.js';
import { execute, queryAll } from '../src/db/sql.js';
import { issueSession } from '../src/http/session.js';
import { seedAll, WIPE_TABLES } from '../src/seed.js';
import { createTestDatabase, testDatabaseUrl, type TestDatabase } from './db-helper.js';

const SESSION_CONFIG: ServerConfig = {
  port: 0,
  host: '127.0.0.1',
  database: { connectionString: testDatabaseUrl() },
  deployment: 'development',
  devLogin: true,
  devLoginUsers: ['u-super'],
  consoleOrigin: 'http://127.0.0.1:5174',
  sessionTtlSeconds: 3600,
  bodyLimitBytes: 64 * 1024,
  cookieSecure: 'auto',
};

/** seed 会写的表 + seed 不负责造但必须能清掉的表，逐张核对行数 */
const COUNTED_TABLES = [
  'org',
  'department',
  'member',
  'member_dept',
  'role_binding',
  'license',
  'entitlement_request',
  'entitlement_grant',
  'package',
  'template',
  'update_channel',
  'update_release',
  'audit_event',
  'session',
] as const;

/** 数据集形状由 seed.ts 常量决定；改动种子数据时这里同步，不接受「行数不清」 */
const EXPECTED_CLEAN: Readonly<Record<string, number>> = {
  org: 1,
  department: 5,
  member: 10,
  member_dept: 10,
  role_binding: 9,
  license: 5,
  entitlement_request: 6,
  entitlement_grant: 1,
  package: 2,
  template: 2,
  update_channel: 2,
  update_release: 0,
  audit_event: 0,
  session: 0,
};

async function countRows(pool: pg.Pool): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    const rows = await queryAll<{ total: number }>(
      pool,
      `SELECT COUNT(*)::int AS total FROM ${table}`,
    );
    result[table] = rows[0]?.total ?? 0;
  }
  return result;
}

/**
 * 造出「种子集合之外」的脏数据：全部走真实写入路径或真实表结构，
 * 目的是复现开发库的现状（后台登录过、E6 建过成员、发布过一版更新）。
 */
async function seedDirtyRows(pool: pg.Pool): Promise<void> {
  const now = new Date().toISOString();
  await issueSession(pool, SESSION_CONFIG, 'u-super', new Date());
  await issueSession(pool, SESSION_CONFIG, 'u-user', new Date());
  await execute(
    pool,
    `INSERT INTO member (user_id, person_id, org_id, name, title, primary_dept_id, status, joined_at, last_synced_at)
     VALUES ('u-probe-extra', 'P9001', 'org-hy', '探针成员', '测试岗', 'dept-hq', 'active', $1, $1)`,
    [now],
  );
  await execute(pool, 'INSERT INTO member_dept (user_id, dept_id, is_primary) VALUES ($1, $2, 1)', [
    'u-probe-extra',
    'dept-hq',
  ]);
  await execute(
    pool,
    'INSERT INTO role_binding (user_id, role, org_id, granted_at) VALUES ($1, $2, $3, $4)',
    ['u-probe-extra', 'ADM-USER', 'org-hy', now],
  );
  await issueSession(pool, SESSION_CONFIG, 'u-probe-extra', new Date());
  await execute(
    pool,
    `INSERT INTO audit_event (event_id, at, actor_id, actor_name, actor_role, org_id, action, action_label,
       target_type, target_id, target_label, result, detail, trace_id, prev_hash, hash)
     VALUES ('evt-probe-1', $1, 'u-super', '张启明', 'ADM-SUPER', 'org-hy', 'member.create', '新建成员',
       'member', 'u-probe-extra', '探针成员', 'allow', '探针写入', 'trace-probe-1', '0', '1')`,
    [now],
  );
  await execute(
    pool,
    `INSERT INTO update_release (release_id, channel_id, version, build, sequence, artifact_url, sha256,
       size_bytes, key_id, signature, notes, minimum_version, published_by, published_by_name, published_at)
     VALUES ('rel-probe-1', 'chan-mac-arm64-stable', '1.0.1', 1001, 1, 'http://127.0.0.1:4319/pkg.dmg',
       $1, 1024, 'key-2026', 'sig-probe', '探针发布', '1.0.0', 'u-super', '张启明', $2)`,
    ['a'.repeat(64), now],
  );
}

interface FkEdge {
  readonly child: string;
  readonly parent: string;
  readonly constraint: string;
}

/** 从当前 schema 的 pg_catalog 取真实外键边，用来对账清空顺序 */
async function foreignKeyEdges(pool: pg.Pool): Promise<FkEdge[]> {
  return queryAll<FkEdge>(
    pool,
    `SELECT c.conrelid::regclass::text AS child,
            c.confrelid::regclass::text AS parent,
            c.conname AS constraint
       FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE c.contype = 'f' AND n.nspname = current_schema()`,
  );
}

describe('seed：全新环境（空 schema）首次写入', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db.drop();
  });

  it('迁移后未 seed 的 schema 是空的，seed 一次得到确定数据集', async () => {
    expect(await countRows(db.pool)).toEqual(Object.fromEntries(COUNTED_TABLES.map((t) => [t, 0])));
    await seedAll(db.pool);
    expect(await countRows(db.pool)).toEqual(EXPECTED_CLEAN);
  });

  it('清空顺序与该 schema 的真实外键边拓扑相容', async () => {
    const edges = await foreignKeyEdges(db.pool);
    const position = new Map(WIPE_TABLES.map((table, index) => [table, index]));
    const misplaced = edges
      .filter((edge) => position.has(edge.child) && position.has(edge.parent))
      .filter((edge) => (position.get(edge.child) ?? 0) > (position.get(edge.parent) ?? 0))
      .map((edge) => `${edge.constraint}: ${edge.child} 必须先于 ${edge.parent}`);
    expect(misplaced).toEqual([]);
    expect(edges.length).toBeGreaterThan(0);
  });

  it('每张被清空的外键父表也在清空列表里，否则删父表必然 23503', async () => {
    const edges = await foreignKeyEdges(db.pool);
    const uncovered = edges
      .filter((edge) => WIPE_TABLES.includes(edge.child) && !WIPE_TABLES.includes(edge.parent))
      .map((edge) => `${edge.constraint}: 子表 ${edge.child} 被清，父表 ${edge.parent} 却没清`);
    expect(uncovered).toEqual([]);
  });
});

describe('seed：同一库连续重放（R-5 回归）', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db.drop();
  });

  it('第二次 seed 不抛错，且行数与第一次完全一致（幂等，不是追加）', async () => {
    await seedAll(db.pool);
    const first = await countRows(db.pool);
    await expect(seedAll(db.pool)).resolves.toBeUndefined();
    expect(await countRows(db.pool)).toEqual(first);
  });

  it('库内已有真实登录会话/额外成员/发布记录/审计行时，seed 仍可重放并回到确定数据集', async () => {
    await seedDirtyRows(db.pool);
    const dirty = await countRows(db.pool);
    expect(dirty['session']).toBe(3);
    expect(dirty['member']).toBe(11);
    expect(dirty['update_release']).toBe(1);
    expect(dirty['audit_event']).toBe(1);
    await expect(seedAll(db.pool)).resolves.toBeUndefined();
    expect(await countRows(db.pool)).toEqual(EXPECTED_CLEAN);
  });

  it('反复重放五次仍然得到同一数据集（全新环境可复现的最低要求）', async () => {
    for (let round = 0; round < 5; round += 1) {
      await expect(seedAll(db.pool)).resolves.toBeUndefined();
    }
    expect(await countRows(db.pool)).toEqual(EXPECTED_CLEAN);
  });
});
