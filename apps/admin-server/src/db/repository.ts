/**
 * 组织 / 部门 / 成员 / 角色 / 许可的读写。
 * SQL 只用 SQLite 与 Postgres 的公共子集（SELECT/INSERT/UPDATE + 显式列别名），
 * 换库时本文件改动集中在方言细节（如布尔与时间类型）。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AdminRole, LicenseItem, Member } from '@aster/contracts';
import { parseJsonArray, queryAll, queryOne, type SqlParam } from './sql.js';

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

export function getOrg(db: DatabaseSync): OrgRow | null {
  return queryOne<OrgRow>(
    db,
    `SELECT org_id AS orgId, name, status, include_children AS includeChildren,
            synced_at AS syncedAt, sync_delay_seconds AS syncDelaySeconds
       FROM org ORDER BY org_id LIMIT 1`,
  );
}

export function getDepartment(db: DatabaseSync, deptId: string): DeptRow | null {
  return queryOne<DeptRow>(
    db,
    `SELECT dept_id AS deptId, org_id AS orgId, name, parent_id AS parentId,
            order_index AS orderIndex, path AS pathJson
       FROM department WHERE dept_id = ?`,
    [deptId],
  );
}

export function listDepartments(db: DatabaseSync): DeptRow[] {
  return queryAll<DeptRow>(
    db,
    `SELECT dept_id AS deptId, org_id AS orgId, name, parent_id AS parentId,
            order_index AS orderIndex, path AS pathJson
       FROM department ORDER BY order_index, dept_id`,
  );
}

/** 部门子树（含自身），用于 ADM-DEPT 的数据范围裁剪 */
export function departmentSubtreeIds(db: DatabaseSync, rootDeptId: string): string[] {
  const rows = listDepartments(db);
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

export function listMembers(db: DatabaseSync): MemberRow[] {
  return queryAll<MemberRow>(
    db,
    `SELECT m.user_id AS userId, m.person_id AS personId, m.org_id AS orgId, m.name,
            m.title, m.primary_dept_id AS primaryDeptId,
            d.name AS primaryDeptName, m.status,
            m.joined_at AS joinedAt, m.last_synced_at AS lastSyncedAt
       FROM member m JOIN department d ON d.dept_id = m.primary_dept_id
      ORDER BY m.user_id`,
  );
}

/** 每个部门（member_dept 直接挂载）的成员数，用于部门树 memberCount */
export function countMembersByDept(db: DatabaseSync): Map<string, number> {
  const rows = queryAll<{ deptId: string; total: number }>(
    db,
    'SELECT dept_id AS deptId, COUNT(*) AS total FROM member_dept GROUP BY dept_id',
  );
  return new Map(rows.map((row) => [row.deptId, row.total]));
}

export function memberDeptIds(db: DatabaseSync, userId: string): string[] {
  const rows = queryAll<{ deptId: string }>(
    db,
    'SELECT dept_id AS deptId FROM member_dept WHERE user_id = ? ORDER BY is_primary DESC, dept_id',
    [userId],
  );
  return rows.map((row) => row.deptId);
}

export function deptNamesOf(db: DatabaseSync, deptIds: readonly string[]): string[] {
  if (deptIds.length === 0) return [];
  const params: SqlParam[] = [...deptIds];
  const rows = queryAll<{ deptId: string; name: string }>(
    db,
    `SELECT dept_id AS deptId, name FROM department WHERE dept_id IN (${deptIds.map(() => '?').join(',')})`,
    params,
  );
  return deptIds
    .map((id) => rows.find((row) => row.deptId === id)?.name)
    .filter((name): name is string => typeof name === 'string');
}

export function rolesOf(db: DatabaseSync, userId: string): AdminRole[] {
  const rows = queryAll<{ role: AdminRole }>(
    db,
    'SELECT role FROM role_binding WHERE user_id = ? ORDER BY role',
    [userId],
  );
  return rows.map((row) => row.role);
}

/** 用户直接许可 + 其角色许可（角色许可是「给这个角色的人」） */
export function licensesOf(
  db: DatabaseSync,
  userId: string,
  roles: readonly AdminRole[],
): LicenseRow[] {
  const rows = queryAll<LicenseRow>(
    db,
    `SELECT license_id AS licenseId, subject_type AS subjectType, subject_id AS subjectId,
            resource_type AS resourceType, resource_id AS resourceId, label, effect, reason
       FROM license
      WHERE (subject_type = 'user' AND subject_id = ?)
         OR (subject_type = 'role' AND subject_id IN (${roles.length > 0 ? roles.map(() => '?').join(',') : "''"}))
      ORDER BY license_id`,
    [userId, ...roles],
  );
  return rows;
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
export function toMember(db: DatabaseSync, row: MemberRow): Member {
  const deptIds = memberDeptIds(db, row.userId);
  const effectiveDeptIds = deptIds.length > 0 ? deptIds : [row.primaryDeptId];
  const roles = rolesOf(db, row.userId);
  return {
    userId: row.userId,
    personId: row.personId,
    name: row.name,
    primaryDeptId: row.primaryDeptId,
    primaryDeptName: row.primaryDeptName,
    deptIds: effectiveDeptIds,
    deptNames: deptNamesOf(db, effectiveDeptIds),
    title: row.title,
    status: row.status,
    roles,
    joinedAt: row.joinedAt,
    lastSyncedAt: row.lastSyncedAt,
    entitlements: licensesOf(db, row.userId, roles).map(toLicenseItem),
  };
}

export function getMemberRow(db: DatabaseSync, userId: string): MemberRow | null {
  return queryOne<MemberRow>(
    db,
    `SELECT m.user_id AS userId, m.person_id AS personId, m.org_id AS orgId, m.name,
            m.title, m.primary_dept_id AS primaryDeptId,
            d.name AS primaryDeptName, m.status,
            m.joined_at AS joinedAt, m.last_synced_at AS lastSyncedAt
       FROM member m JOIN department d ON d.dept_id = m.primary_dept_id
      WHERE m.user_id = ?`,
    [userId],
  );
}

/** 部门 path 列存的是名称路径（JSON 数组），直接用于契约 DepartmentNode.path */
export function deptPath(row: DeptRow): string[] {
  return parseJsonArray<string>(row.pathJson);
}
