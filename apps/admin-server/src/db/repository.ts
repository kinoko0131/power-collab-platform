/**
 * 组织 / 部门 / 成员 / 角色 / 许可的读写（Postgres）。
 *
 * 这一层是 SQL 的唯一出口：路由与 handler 只调用本文件导出的函数，不出现裸 SQL。
 * 全部函数为异步：`await pool.query(...)` 的失败必须冒泡到 handler，
 * 事务内的每条语句都必须 await（否则并发下会出现「事务已提交、写入还没发生」）。
 * 作者：Sam（@sam）
 */
import type { AdminRole, LicenseItem, Member } from '@aster/contracts';
import { parseJsonArray, queryAll, queryOne, type Queryable, type SqlParam } from './sql.js';

export interface OrgRow {
  readonly orgId: string;
  readonly name: string;
  readonly status: 'active' | 'suspended';
  readonly includeChildren: number;
  readonly syncedAt: string;
  readonly syncDelaySeconds: number;
}

export interface DeptRow {
  readonly deptId: string;
  readonly orgId: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly orderIndex: number;
  readonly pathJson: string;
}

export interface MemberRow {
  readonly userId: string;
  readonly personId: string;
  readonly orgId: string;
  readonly name: string;
  readonly title: string;
  readonly primaryDeptId: string;
  readonly primaryDeptName: string;
  readonly status: 'active' | 'disabled' | 'left';
  readonly joinedAt: string;
  readonly lastSyncedAt: string;
}

export interface LicenseRow {
  readonly licenseId: string;
  readonly subjectType: 'user' | 'role';
  readonly subjectId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly label: string;
  readonly effect: 'allow' | 'deny';
  readonly reason: string | null;
}

export async function getOrg(db: Queryable): Promise<OrgRow | null> {
  return queryOne<OrgRow>(
    db,
    `SELECT org_id AS "orgId", name, status, include_children AS "includeChildren",
            synced_at AS "syncedAt", sync_delay_seconds AS "syncDelaySeconds"
       FROM org ORDER BY org_id LIMIT 1`,
  );
}

export async function getDepartment(db: Queryable, deptId: string): Promise<DeptRow | null> {
  return queryOne<DeptRow>(
    db,
    `SELECT dept_id AS "deptId", org_id AS "orgId", name, parent_id AS "parentId",
            order_index AS "orderIndex", path AS "pathJson"
       FROM department WHERE dept_id = $1`,
    [deptId],
  );
}

export async function listDepartments(db: Queryable): Promise<DeptRow[]> {
  return queryAll<DeptRow>(
    db,
    `SELECT dept_id AS "deptId", org_id AS "orgId", name, parent_id AS "parentId",
            order_index AS "orderIndex", path AS "pathJson"
       FROM department ORDER BY order_index, dept_id`,
  );
}

/** 部门子树（含自身），用于 ADM-DEPT 的数据范围裁剪 */
export async function departmentSubtreeIds(db: Queryable, rootDeptId: string): Promise<string[]> {
  const rows = await listDepartments(db);
  const ids = new Set<string>([rootDeptId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (row.parentId && ids.has(row.parentId) && !ids.has(row.deptId)) {
        ids.add(row.deptId);
        changed = true;
      }
    }
  }
  return [...ids];
}

export async function listMembers(db: Queryable): Promise<MemberRow[]> {
  return queryAll<MemberRow>(
    db,
    `SELECT m.user_id AS "userId", m.person_id AS "personId", m.org_id AS "orgId", m.name,
            m.title, m.primary_dept_id AS "primaryDeptId",
            d.name AS "primaryDeptName", m.status,
            m.joined_at AS "joinedAt", m.last_synced_at AS "lastSyncedAt"
       FROM member m JOIN department d ON d.dept_id = m.primary_dept_id
      ORDER BY m.user_id`,
  );
}

/** 每个部门（member_dept 直接挂载）的成员数，用于部门树 memberCount */
export async function countMembersByDept(db: Queryable): Promise<Map<string, number>> {
  const rows = await queryAll<{ deptId: string; total: number }>(
    db,
    'SELECT dept_id AS "deptId", COUNT(*)::int AS total FROM member_dept GROUP BY dept_id',
  );
  return new Map(rows.map((row) => [row.deptId, row.total]));
}

export async function memberDeptIds(db: Queryable, userId: string): Promise<string[]> {
  const rows = await queryAll<{ deptId: string }>(
    db,
    'SELECT dept_id AS "deptId" FROM member_dept WHERE user_id = $1 ORDER BY is_primary DESC, dept_id',
    [userId],
  );
  return rows.map((row) => row.deptId);
}

export async function deptNamesOf(db: Queryable, deptIds: readonly string[]): Promise<string[]> {
  if (deptIds.length === 0) return [];
  // 占位符从 $1 起逐个对齐 deptIds，个数与顺序必须与参数数组一致
  const placeholders = deptIds.map((_, index) => `$${index + 1}`).join(', ');
  const params: SqlParam[] = [...deptIds];
  const rows = await queryAll<{ deptId: string; name: string }>(
    db,
    `SELECT dept_id AS "deptId", name FROM department WHERE dept_id IN (${placeholders})`,
    params,
  );
  return deptIds
    .map((id) => rows.find((row) => row.deptId === id)?.name)
    .filter((name): name is string => typeof name === 'string');
}

export async function rolesOf(db: Queryable, userId: string): Promise<AdminRole[]> {
  const rows = await queryAll<{ role: AdminRole }>(
    db,
    'SELECT role FROM role_binding WHERE user_id = $1 ORDER BY role',
    [userId],
  );
  return rows.map((row) => row.role);
}

/** 用户直接许可 + 其角色许可（角色许可是「给这个角色的人」） */
export async function licensesOf(
  db: Queryable,
  userId: string,
  roles: readonly AdminRole[],
): Promise<LicenseRow[]> {
  // 角色列表为空时不能生成空的 IN ()，整段 OR 分支直接省略（只查用户级许可）
  const roleClause =
    roles.length > 0
      ? `OR (subject_type = 'role' AND subject_id IN (${roles
          .map((_, index) => `$${index + 2}`)
          .join(', ')}))`
      : '';
  return queryAll<LicenseRow>(
    db,
    `SELECT license_id AS "licenseId", subject_type AS "subjectType", subject_id AS "subjectId",
            resource_type AS "resourceType", resource_id AS "resourceId", label, effect, reason
       FROM license
      WHERE (subject_type = 'user' AND subject_id = $1)
         ${roleClause}
      ORDER BY license_id`,
    [userId, ...roles],
  );
}

export function toLicenseItem(row: LicenseRow): LicenseItem {
  return {
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    label: row.label,
    effect: row.effect,
    reason: row.reason,
  };
}

/** 组装契约 Member；deptIds 为空时回落到主部门 */
export async function toMember(db: Queryable, row: MemberRow): Promise<Member> {
  const deptIds = await memberDeptIds(db, row.userId);
  const effectiveDeptIds = deptIds.length > 0 ? deptIds : [row.primaryDeptId];
  const roles = await rolesOf(db, row.userId);
  const licenses = await licensesOf(db, row.userId, roles);
  return {
    userId: row.userId,
    personId: row.personId,
    name: row.name,
    primaryDeptId: row.primaryDeptId,
    primaryDeptName: row.primaryDeptName,
    deptIds: effectiveDeptIds,
    deptNames: await deptNamesOf(db, effectiveDeptIds),
    title: row.title,
    status: row.status,
    roles,
    joinedAt: row.joinedAt,
    lastSyncedAt: row.lastSyncedAt,
    entitlements: licenses.map(toLicenseItem),
  };
}

export async function getMemberRow(db: Queryable, userId: string): Promise<MemberRow | null> {
  return queryOne<MemberRow>(
    db,
    `SELECT m.user_id AS "userId", m.person_id AS "personId", m.org_id AS "orgId", m.name,
            m.title, m.primary_dept_id AS "primaryDeptId",
            d.name AS "primaryDeptName", m.status,
            m.joined_at AS "joinedAt", m.last_synced_at AS "lastSyncedAt"
       FROM member m JOIN department d ON d.dept_id = m.primary_dept_id
      WHERE m.user_id = $1`,
    [userId],
  );
}

/** 部门 path 列存的是名称路径（JSON 数组），直接用于契约 DepartmentNode.path */
export function deptPath(row: DeptRow): string[] {
  return parseJsonArray<string>(row.pathJson);
}
