/**
 * 组织目录的领域逻辑：部门树装配与成员筛选。
 * 筛选放在应用层而非 SQL：本服务规模小，且能保证「范围裁剪」与「角色过滤」用同一份判定，
 * 换 Postgres 数据上量后应把过滤下推成 WHERE（接口不变）。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AdminRole, DepartmentNode, Member } from '@aster/contracts';
import {
  departmentSubtreeIds,
  deptPath,
  listDepartments,
  listMembers,
  toMember,
  type DeptRow,
} from '../db/repository.js';
import { queryAll } from '../db/sql.js';

function memberCounts(db: DatabaseSync): Map<string, number> {
  const rows = queryAll<{ deptId: string; total: number }>(
    db,
    'SELECT dept_id AS deptId, COUNT(*) AS total FROM member_dept GROUP BY dept_id',
  );
  return new Map(rows.map((row) => [row.deptId, row.total]));
}

/**
 * 装配部门树。visible=null 表示全量；非 null 时只输出该集合内的节点，
 * 若父节点不在集合内，该节点升级为根（ADM-DEPT 只看到自己子树时不会出现「半棵树」）。
 */
export function buildDepartmentTree(
  db: DatabaseSync,
  visible: Set<string> | null,
): DepartmentNode[] {
  const rows = listDepartments(db).filter((row) => visible === null || visible.has(row.deptId));
  const counts = memberCounts(db);
  const childrenOf = new Map<string, DeptRow[]>();
  const roots: DeptRow[] = [];

  for (const row of rows) {
    if (row.parentId === null || !rows.some((candidate) => candidate.deptId === row.parentId)) {
      roots.push(row);
      continue;
    }
    const list = childrenOf.get(row.parentId) ?? [];
    list.push(row);
    childrenOf.set(row.parentId, list);
  }

  const sortRows = (list: DeptRow[]): DeptRow[] =>
    [...list].sort((a, b) => a.orderIndex - b.orderIndex || a.deptId.localeCompare(b.deptId));

  const toNode = (row: DeptRow): DepartmentNode => ({
    deptId: row.deptId,
    name: row.name,
    parentId: row.parentId,
    path: deptPath(row),
    order: row.orderIndex,
    memberCount: counts.get(row.deptId) ?? 0,
    children: sortRows(childrenOf.get(row.deptId) ?? []).map(toNode),
  });

  return sortRows(roots).map(toNode);
}

export interface MemberFilter {
  readonly q?: string | undefined;
  readonly deptId?: string | undefined;
  readonly role?: AdminRole | undefined;
  readonly status?: Member['status'] | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  /** null=全量；否则只保留这些部门内的成员 */
  readonly visibleDeptIds: Set<string> | null;
  /** self 范围：只看自己 */
  readonly onlyUserId: string | null;
}

export interface MemberPage {
  readonly items: Member[];
  readonly total: number;
  readonly nextCursor: string | null;
}

function matches(member: Member, filter: MemberFilter, deptSubtree: Set<string> | null): boolean {
  if (filter.onlyUserId !== null && member.userId !== filter.onlyUserId) return false;
  if (filter.status !== undefined && member.status !== filter.status) return false;
  if (filter.role !== undefined && !member.roles.includes(filter.role)) return false;
  if (
    filter.visibleDeptIds !== null &&
    !member.deptIds.some((deptId) => filter.visibleDeptIds?.has(deptId))
  ) {
    return false;
  }
  if (deptSubtree !== null && !member.deptIds.some((deptId) => deptSubtree.has(deptId)))
    return false;
  if (filter.q !== undefined) {
    const needle = filter.q.toLowerCase();
    const hit =
      member.name.toLowerCase().includes(needle) ||
      member.personId.toLowerCase().includes(needle) ||
      member.userId.toLowerCase().includes(needle);
    if (!hit) return false;
  }
  return true;
}

export function queryMembers(db: DatabaseSync, filter: MemberFilter): MemberPage {
  const deptSubtree =
    filter.deptId !== undefined ? new Set(departmentSubtreeIds(db, filter.deptId)) : null;
  const members = listMembers(db)
    .map((row) => toMember(db, row))
    .filter((member) => matches(member, filter, deptSubtree));

  const limit = filter.limit ?? 20;
  const offset = filter.cursor === undefined ? 0 : Number.parseInt(filter.cursor, 10);
  const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
  const items = members.slice(start, start + limit);
  const nextOffset = start + items.length;
  return {
    items,
    total: members.length,
    nextCursor: nextOffset < members.length ? String(nextOffset) : null,
  };
}
