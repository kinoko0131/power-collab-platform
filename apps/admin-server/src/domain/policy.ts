/**
 * 服务端授权判定（权威）。
 * 前端 `domain/permissions.ts` 的 checkPermission 仅作 UI 提示；是否放行只认这里。
 * 矩阵逐格转录 docs/spec/45 §2.3 的子集（仅本服务实际服务的 8 个资源），
 * 与前端矩阵的差异只允许「收紧」，不许放宽。
 * 作者：Sam（@sam）
 */
import type { AdminRole, LicenseItem } from '@aster/contracts';

export type AdminResource =
  | 'org'
  | 'dept'
  | 'member'
  | 'entitlement'
  | 'package'
  | 'template'
  | 'audit'
  | 'report'
  | 'rollout';

export type AdminActionName = 'read' | 'approve' | 'export';

/** all=全量；dept=仅本部门子树；self=仅本人 */
export type DataScope = 'all' | 'dept' | 'self';

type Level = '-' | 'R' | 'W' | 'C' | 'F';

interface Cell {
  readonly level: Level;
  readonly scope: DataScope;
}

/** 列顺序固定为 ADMIN_ROLES：SUPER / ORG / DEPT / TPL / REV / AUD / USER */
const ROWS: Record<AdminResource, readonly [Level, DataScope][]> = {
  org: [
    ['F', 'all'],
    ['R', 'all'],
    ['-', 'all'],
    ['-', 'all'],
    ['-', 'all'],
    ['R', 'all'],
    ['R', 'all'],
  ],
  dept: [
    ['F', 'all'],
    ['F', 'all'],
    ['R', 'dept'],
    ['R', 'all'],
    ['-', 'all'],
    ['R', 'all'],
    ['R', 'all'],
  ],
  member: [
    ['F', 'all'],
    ['F', 'all'],
    ['W', 'dept'],
    ['-', 'all'],
    ['-', 'all'],
    ['R', 'all'],
    ['R', 'self'],
  ],
  entitlement: [
    ['F', 'all'],
    ['W', 'all'],
    ['W', 'dept'],
    ['-', 'all'],
    ['-', 'all'],
    ['R', 'all'],
    ['R', 'self'],
  ],
  package: [
    ['F', 'all'],
    ['R', 'all'],
    ['R', 'all'],
    ['-', 'all'],
    ['R', 'all'],
    ['R', 'all'],
    ['R', 'all'],
  ],
  template: [
    ['F', 'all'],
    ['R', 'all'],
    ['R', 'dept'],
    ['F', 'dept'],
    ['W', 'all'],
    ['R', 'all'],
    ['R', 'all'],
  ],
  audit: [
    ['R', 'all'],
    ['R', 'all'],
    ['R', 'dept'],
    ['R', 'all'],
    ['R', 'all'],
    ['R', 'all'],
    ['R', 'self'],
  ],
  // 导出按 spec/45 的「报表/导出」资源判权：ADM-AUD 的 C（全量导出）是唯一非超管通道
  report: [
    ['F', 'all'],
    ['W', 'all'],
    ['R', 'dept'],
    ['R', 'all'],
    ['-', 'all'],
    ['C', 'all'],
    ['-', 'all'],
  ],
  // 更新通道发布/下架：只有 SUPER 达到 W（F），ORG/AUD 可读，其余不可见
  rollout: [
    ['F', 'all'],
    ['R', 'all'],
    ['-', 'all'],
    ['-', 'all'],
    ['-', 'all'],
    ['R', 'all'],
    ['-', 'all'],
  ],
};

const ROLE_ORDER = [
  'ADM-SUPER',
  'ADM-ORG',
  'ADM-DEPT',
  'ADM-TPL',
  'ADM-REV',
  'ADM-AUD',
  'ADM-USER',
] as const;

/** 动作所需的最低等级：读=R、审批=W、导出=C/D 之上（导出属高危，不因 R 放行） */
const ACTION_MIN_RANK: Record<AdminActionName, number> = { read: 1, approve: 2, export: 3 };
const LEVEL_RANK: Record<Level, number> = { '-': 0, R: 1, W: 2, C: 3, F: 4 };
const SCOPE_RANK: Record<DataScope, number> = { self: 0, dept: 1, all: 2 };

function cellOf(resource: AdminResource, role: AdminRole): Cell | null {
  const index = ROLE_ORDER.indexOf(role);
  const row = ROWS[resource][index];
  if (!row) return null;
  return { level: row[0], scope: row[1] };
}

/** 角色等级：SUPER 最高、USER 最低；用于「不得审批高于自己角色的申请」 */
export function roleRank(role: AdminRole): number {
  const index = ROLE_ORDER.indexOf(role);
  return index < 0 ? -1 : ROLE_ORDER.length - index;
}

export interface AccessDecision {
  readonly allowed: boolean;
  readonly scope: DataScope;
  readonly viaRoles: readonly AdminRole[];
}

/**
 * 多角色取并集：只要任一角色达到动作所需等级即放行，数据范围取其中最宽的一档。
 * 未登录取空角色数组即必然拒绝——服务端不提供任何匿名放行路径。
 */
export function authorize(
  roles: readonly AdminRole[],
  resource: AdminResource,
  action: AdminActionName,
): AccessDecision {
  const needed = ACTION_MIN_RANK[action];
  const viaRoles: AdminRole[] = [];
  let scope: DataScope | null = null;

  for (const role of roles) {
    const cell = cellOf(resource, role);
    if (!cell || LEVEL_RANK[cell.level] < needed) continue;
    viaRoles.push(role);
    if (scope === null || SCOPE_RANK[cell.scope] > SCOPE_RANK[scope]) scope = cell.scope;
  }

  return {
    allowed: scope !== null,
    scope: scope ?? 'self',
    viaRoles,
  };
}

/**
 * 许可 deny 是「一票否决」：不区分角色、不看矩阵，命中即拒且不返回任何数据。
 * 传入的 licenses 已经是「当前用户在当期角色下适用的全部许可」（由 licensesOf 按 subject 过滤），
 * 所以这里只按资源匹配，不做二次主体判断。
 * 只做布尔许可，不做额度（企业内部口径）。
 */
export function licenseDeniedFor(
  licenses: readonly LicenseItem[],
  resource: AdminResource,
): LicenseItem | null {
  return (
    licenses.find((license) => license.effect === 'deny' && license.resourceType === resource) ??
    null
  );
}
