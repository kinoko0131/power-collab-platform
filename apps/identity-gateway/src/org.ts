/**
 * 组织同步、身份解析、许可与市场过滤。
 *
 * 组织数据每次授权登录时全量刷新；市场内容只返回调用者当前许可可见的条目，
 * 不可见条目不出现在响应中（而不是带 hidden 标记）。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import type { DbPool } from './db.js';
import type { DingtalkMember, DingtalkProvider } from './idp/dingtalk.js';
import type { FrozenIdentity, OrgSnapshot } from './identity-types.js';
import { AUTH_ORG_DENIED, GatewayError, ORG_DIRTY_DATA, ORG_SYNC_FAILED } from './errors.js';

export interface SyncOrgInput {
  readonly orgId: string;
  readonly orgName: string;
  readonly corpToken: string;
  readonly provider: DingtalkProvider;
  readonly now: Date;
}

export interface MarketItem {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly summary: string;
  readonly kind: 'plugin' | 'skill';
  readonly requiredLicense: string | null;
  readonly updatedAt: string;
}

const MAX_DEPARTMENTS = 100;
const MAX_DEPTH = 4;

/**
 * BFS 拉取部门树并逐部门拉取成员，然后覆盖写快照。
 * 上游失败统一转换为 ORG-3001（保留 retryable），避免把网关错误码泄露给客户端。
 */
export async function syncOrgSnapshot(pool: DbPool, input: SyncOrgInput): Promise<string> {
  const departments: {
    deptId: number;
    name: string;
    parentId: number;
    path: string;
    order: number;
  }[] = [{ deptId: 1, name: input.orgName, parentId: 0, path: input.orgName, order: 0 }];
  const queue: { deptId: number; path: string; depth: number }[] = [
    { deptId: 1, path: input.orgName, depth: 0 },
  ];
  const members = new Map<string, DingtalkMember>();
  try {
    while (queue.length > 0 && departments.length < MAX_DEPARTMENTS) {
      const current = queue.shift() as { deptId: number; path: string; depth: number };
      if (current.depth >= MAX_DEPTH) continue;
      const children = await input.provider.listDepartments(input.corpToken, current.deptId);
      for (const [index, child] of children.entries()) {
        if (departments.some((dept) => dept.deptId === child.deptId)) continue;
        // 客户端 Department.path 是可展示路径：父路径 + 部门名（不是 ID 串联）
        const path = `${current.path}/${child.name}`;
        departments.push({
          deptId: child.deptId,
          name: child.name,
          parentId: child.parentId,
          path,
          order: index,
        });
        queue.push({ deptId: child.deptId, path, depth: current.depth + 1 });
      }
    }
    for (const dept of departments) {
      const list = await input.provider.listMembers(input.corpToken, dept.deptId);
      for (const member of list) members.set(member.userId, member);
    }
  } catch (error) {
    const message = (error as Error).message;
    throw new GatewayError(ORG_SYNC_FAILED, `组织通讯录同步失败：${message}`, 502, true);
  }

  const orgVersion = createHash('sha256')
    .update(
      departments
        .map((dept) => dept.deptId)
        .sort((a, b) => a - b)
        .join(','),
    )
    .update('|')
    .update([...members.keys()].sort().join(','))
    .digest('hex');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO idp.orgs (org_id, name, status, org_version, synced_at)
       VALUES ($1, $2, 'active', $3, $4)
       ON CONFLICT (org_id) DO UPDATE SET name = $2, status = 'active', org_version = $3, synced_at = $4`,
      [input.orgId, input.orgName, orgVersion, input.now],
    );
    await client.query('DELETE FROM idp.departments WHERE org_id = $1', [input.orgId]);
    await client.query('DELETE FROM idp.members WHERE org_id = $1', [input.orgId]);
    for (const dept of departments) {
      await client.query(
        `INSERT INTO idp.departments (org_id, dept_id, name, parent_id, path, order_index, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
        [input.orgId, dept.deptId, dept.name, dept.parentId, dept.path, dept.order],
      );
    }
    for (const member of members.values()) {
      if (member.userId === '' || member.unionId === '') {
        throw new GatewayError(ORG_DIRTY_DATA, '通讯录成员缺少 userid/unionid', 502, true);
      }
      await client.query(
        `INSERT INTO idp.members (org_id, user_id, union_id, display_name, title, dept_ids, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.orgId,
          member.userId,
          member.unionId,
          member.name,
          member.title,
          member.deptIds,
          member.active ? 'active' : 'disabled',
        ],
      );
    }
    await client.query('COMMIT');
    return orgVersion;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

interface MemberRow {
  user_id: string;
  union_id: string;
  display_name: string;
  title: string;
  dept_ids: (number | string)[];
  status: string;
}

interface DepartmentRow {
  dept_id: string;
  path: string;
}

interface EntitlementRow {
  license_key: string;
  subject_type: 'org' | 'user';
  subject_id: string;
}

export async function loadEntitlements(
  pool: DbPool,
  orgId: string,
  userId: string,
): Promise<readonly EntitlementRow[]> {
  const result = await pool.query<EntitlementRow>(
    `SELECT license_key, subject_type, subject_id FROM idp.entitlements
     WHERE org_id = $1 AND ((subject_type = 'org') OR (subject_type = 'user' AND subject_id = $2))
     ORDER BY license_key`,
    [orgId, userId],
  );
  return result.rows;
}

/**
 * 由数据库快照解析登录身份；成员不存在或已停用直接拒绝，不签发令牌。
 */
export async function resolveIdentity(
  pool: DbPool,
  input: {
    orgId: string;
    orgName: string;
    userId: string;
    unionId: string;
    nick: string;
  },
): Promise<FrozenIdentity> {
  const member = await pool.query<MemberRow>(
    `SELECT user_id, union_id, display_name, title, dept_ids, status
     FROM idp.members WHERE org_id = $1 AND user_id = $2`,
    [input.orgId, input.userId],
  );
  const row = member.rows[0];
  if (row === undefined || row.union_id !== input.unionId) {
    throw new GatewayError(AUTH_ORG_DENIED, '当前账号不在组织通讯录中', 403);
  }
  if (row.status !== 'active') {
    throw new GatewayError(AUTH_ORG_DENIED, '当前账号已停用', 403);
  }
  const deptIds = row.dept_ids.length > 0 ? row.dept_ids.map((id) => Number(id)) : [1];
  const primaryDept = deptIds[0] as number;
  const dept = await pool.query<DepartmentRow>(
    'SELECT dept_id, path FROM idp.departments WHERE org_id = $1 AND dept_id = $2',
    [input.orgId, primaryDept],
  );
  const deptPath = dept.rows[0]?.path ?? input.orgName;
  const entitlements = await loadEntitlements(pool, input.orgId, input.userId);
  const licenses = entitlements.map((item) => item.license_key);
  const roles = licenses
    .filter((key) => key.startsWith('role.'))
    .map((key) => key.slice('role.'.length));
  const clearance =
    licenses.find((key) => key.startsWith('clearance.'))?.slice('clearance.'.length) ?? 'L1';
  return {
    user: {
      userId: row.user_id,
      unionId: row.union_id,
      displayName: row.display_name === '' ? input.nick : row.display_name,
      title: row.title,
      deptIds,
      status: 'active',
    },
    orgId: input.orgId,
    orgName: input.orgName,
    deptId: primaryDept,
    deptPath,
    roles: roles.length > 0 ? roles : ['R-01'],
    clearance,
    licenses,
  };
}

/** 由 unionId 定位组织内成员（钉钉授权只返回 unionId，不返回 userid） */
export async function findMemberByUnionId(
  pool: DbPool,
  orgId: string,
  unionId: string,
): Promise<{ userId: string; displayName: string; status: string } | undefined> {
  const result = await pool.query<{ user_id: string; display_name: string; status: string }>(
    'SELECT user_id, display_name, status FROM idp.members WHERE org_id = $1 AND union_id = $2',
    [orgId, unionId],
  );
  const row = result.rows[0];
  return row === undefined
    ? undefined
    : { userId: row.user_id, displayName: row.display_name, status: row.status };
}

export async function loadOrgSnapshot(
  pool: DbPool,
  orgId: string,
  requesterUserId: string,
): Promise<OrgSnapshot> {
  const org = await pool.query<{ name: string; org_version: string; synced_at: Date }>(
    'SELECT name, org_version, synced_at FROM idp.orgs WHERE org_id = $1',
    [orgId],
  );
  const orgRow = org.rows[0];
  if (orgRow === undefined) {
    throw new GatewayError(ORG_SYNC_FAILED, '组织尚未同步', 409, true);
  }
  const departments = await pool.query<{
    dept_id: string;
    name: string;
    parent_id: string;
    path: string;
    order_index: number;
  }>(
    'SELECT dept_id, name, parent_id, path, order_index FROM idp.departments WHERE org_id = $1 ORDER BY path',
    [orgId],
  );
  const members = await pool.query<MemberRow>(
    `SELECT user_id, union_id, display_name, title, dept_ids, status
     FROM idp.members WHERE org_id = $1 ORDER BY user_id`,
    [orgId],
  );
  // 只下发「org 级 ∪ 当前请求者」的许可，避免把其他成员的许可泄露给当前用户
  const entitlements = await loadEntitlements(pool, orgId, requesterUserId);
  const licenses = [...new Set(entitlements.map((row) => row.license_key))].sort();
  return {
    orgId,
    orgName: orgRow.name,
    orgVersion: orgRow.org_version,
    syncedAt: orgRow.synced_at.getTime(),
    departments: departments.rows.map((row) => ({
      deptId: Number(row.dept_id),
      name: row.name,
      parentId: Number(row.parent_id),
      path: row.path,
      order: row.order_index,
      status: 'active' as const,
    })),
    members: members.rows.map((row) => ({
      userId: row.user_id,
      unionId: row.union_id,
      displayName: row.display_name,
      title: row.title,
      deptIds: row.dept_ids.map((id) => Number(id)),
      status: row.status === 'active' ? ('active' as const) : ('disabled' as const),
      // 通讯录未提供修改时间时固定 0，客户端按可空数值消费
      modifiedAt: 0,
    })),
    licenses,
  };
}

/**
 * 市场过滤：许可为 org 级 ∪ user 级；required_license 为空表示公开条目。
 */
export async function listMarketItems(
  pool: DbPool,
  kind: 'plugin' | 'skill',
  orgId: string,
  userId: string,
): Promise<{ items: MarketItem[]; entitlements: string[] }> {
  const entitlements = await loadEntitlements(pool, orgId, userId);
  const licenses = new Set(entitlements.map((item) => item.license_key));
  const result = await pool.query<{
    item_id: string;
    name: string;
    version: string;
    summary: string;
    required_license: string | null;
    updated_at: Date;
  }>(
    `SELECT item_id, name, version, summary, required_license, updated_at
     FROM idp.market_items WHERE kind = $1 AND status = 'published' ORDER BY item_id`,
    [kind],
  );
  const items = result.rows
    .filter((row) => row.required_license === null || licenses.has(row.required_license))
    .map((row) => ({
      id: row.item_id,
      name: row.name,
      version: row.version,
      summary: row.summary,
      kind,
      requiredLicense: row.required_license,
      updatedAt: row.updated_at.toISOString(),
    }));
  return { items, entitlements: [...licenses].sort() };
}
