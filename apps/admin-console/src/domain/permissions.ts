/**
 * RBAC 矩阵与最小权限判定。
 * 数据逐格对齐 docs/spec/45 §2.3（7 角色 × 14 资源 = 98 格），不新增第二套权限模型。
 * 作者：Sam（@sam）
 */
import type {
  AdminAction,
  DecisionCheck,
  MatrixCell,
  PermissionLevel,
  PermissionMatrix,
  ResourceDef,
  ResourceId,
  RoleDef,
  RoleId,
} from '../api/types';

export const ROLES: RoleDef[] = [
  { id: 'ADM-SUPER', name: '超级管理员', duty: '平台级配置、跨组织治理、紧急处置' },
  { id: 'ADM-ORG', name: '组织管理员', duty: '本组织成员、角色、许可、策略、审批编排' },
  { id: 'ADM-DEPT', name: '部门管理员', duty: '本部门（含子树）成员与许可' },
  { id: 'ADM-TPL', name: '模板管理员', duty: '模板内容审核、部门模板维护' },
  { id: 'ADM-REV', name: '审核员', duty: '市场包审核、模板合规复核' },
  { id: 'ADM-AUD', name: '审计只读', duty: '全量审计查询与导出，不可写配置' },
  { id: 'ADM-USER', name: '普通用户', duty: '仅本人范围只读与申请' },
];

export const RESOURCES: ResourceDef[] = [
  { id: 'org', index: 1, name: '组织', code: 'org' },
  { id: 'dept', index: 2, name: '部门', code: 'dept' },
  { id: 'member', index: 3, name: '成员', code: 'member' },
  { id: 'role', index: 4, name: '角色/授权', code: 'role' },
  { id: 'entitlement', index: 5, name: '使用许可', code: 'entitlement' },
  { id: 'endpoint', index: 6, name: '模型端点', code: 'endpoint' },
  { id: 'package', index: 7, name: '插件/Skills 包', code: 'package' },
  { id: 'review', index: 8, name: '审核队列', code: 'review' },
  { id: 'rollout', index: 9, name: '灰度/吊销', code: 'rollout' },
  { id: 'template', index: 10, name: '模板', code: 'template' },
  { id: 'policy', index: 11, name: '策略', code: 'policy' },
  { id: 'audit', index: 12, name: '审计日志', code: 'audit' },
  { id: 'report', index: 13, name: '报表/导出', code: 'report' },
  { id: 'dashboard', index: 14, name: '运营看板', code: 'dashboard' },
];

/** 原始矩阵：按「资源 → 角色」顺序逐格转录 spec/45 §2.3。 */
const RAW_MATRIX: Record<ResourceId, Array<[PermissionLevel, string | null]>> = {
  org: [
    ['F', null],
    ['R', '本组织'],
    ['-', null],
    ['-', null],
    ['-', null],
    ['R', null],
    ['R', '本组织'],
  ],
  dept: [
    ['F', null],
    ['F', '本组织'],
    ['R', '本部门子树'],
    ['R', null],
    ['-', null],
    ['R', null],
    ['R', '本部门'],
  ],
  member: [
    ['F', null],
    ['F', '本组织'],
    ['W', '本部门'],
    ['-', null],
    ['-', null],
    ['R', null],
    ['R', '仅本人'],
  ],
  role: [
    ['F', null],
    ['W', null],
    ['-', null],
    ['-', null],
    ['-', null],
    ['R', null],
    ['R', '仅本人'],
  ],
  entitlement: [
    ['F', null],
    ['W', '本组织'],
    ['W', '本部门'],
    ['-', null],
    ['-', null],
    ['R', null],
    ['R', '仅本人'],
  ],
  endpoint: [
    ['F', null],
    ['R', null],
    ['-', null],
    ['-', null],
    ['-', null],
    ['R', null],
    ['R', '仅可用'],
  ],
  package: [
    ['F', null],
    ['R', null],
    ['R', null],
    ['-', null],
    ['R', null],
    ['R', null],
    ['R', '可见范围'],
  ],
  review: [
    ['F', null],
    ['R', null],
    ['-', null],
    ['W', '模板内容'],
    ['W', '市场/合规'],
    ['R', null],
    ['-', null],
  ],
  rollout: [
    ['F', '吊销需双签'],
    ['R', null],
    ['-', null],
    ['-', null],
    ['-', null],
    ['R', null],
    ['-', null],
  ],
  template: [
    ['F', null],
    ['R', null],
    ['R', '本部门'],
    ['F', '本部门'],
    ['W', '指定环节'],
    ['R', null],
    ['R', '可见范围'],
  ],
  policy: [
    ['F', null],
    ['W', null],
    ['-', null],
    ['-', null],
    ['-', null],
    ['R', null],
    ['R', '仅生效项'],
  ],
  audit: [
    ['R', null],
    ['R', '本组织'],
    ['R', '本部门'],
    ['R', '模板范围'],
    ['R', '审核记录'],
    ['R', '全量'],
    ['R', '仅本人'],
  ],
  report: [
    ['F', null],
    ['W', null],
    ['R', '本部门'],
    ['R', null],
    ['-', null],
    ['C', '全量导出'],
    ['-', null],
  ],
  dashboard: [
    ['R', null],
    ['R', '本组织'],
    ['R', '本部门'],
    ['R', '模板'],
    ['R', '审核'],
    ['R', null],
    ['-', null],
  ],
};

function buildCells(): MatrixCell[] {
  const cells: MatrixCell[] = [];
  for (const resource of RESOURCES) {
    const row = RAW_MATRIX[resource.id];
    ROLES.forEach((role, index) => {
      const pair = row[index];
      if (!pair) return;
      cells.push({ role: role.id, resource: resource.id, level: pair[0], scope: pair[1] });
    });
  }
  return cells;
}

export const PERMISSION_MATRIX: PermissionMatrix = {
  roles: ROLES,
  resources: RESOURCES,
  cells: buildCells(),
};

const LEVEL_RANK: Record<PermissionLevel, number> = { '-': 0, R: 1, W: 2, C: 3, F: 4 };

const ACTION_REQUIRES: Record<AdminAction, PermissionLevel[]> = {
  read: ['R', 'W', 'C', 'F'],
  write: ['W', 'C', 'F'],
  approve: ['F'],
  delete: ['F'],
  // 导出对齐服务端 report.export 门槛：R/W 只能查看，C/F 才能导出（ADM-AUD 起）
  export: ['C', 'F'],
};

const ROLE_RANK: Record<RoleId, number> = {
  'ADM-SUPER': 7,
  'ADM-ORG': 6,
  'ADM-DEPT': 5,
  'ADM-TPL': 4,
  'ADM-REV': 4,
  'ADM-AUD': 4,
  'ADM-USER': 1,
};

export function getRole(roleId: RoleId): RoleDef {
  const role = ROLES.find((item) => item.id === roleId);
  if (!role) throw new Error(`未知角色：${roleId}`);
  return role;
}

export function getResource(resourceId: ResourceId): ResourceDef {
  const resource = RESOURCES.find((item) => item.id === resourceId);
  if (!resource) throw new Error(`未知资源：${resourceId}`);
  return resource;
}

export function getCell(matrix: PermissionMatrix, role: RoleId, resource: ResourceId): MatrixCell {
  const cell = matrix.cells.find((item) => item.role === role && item.resource === resource);
  if (!cell) throw new Error(`矩阵缺少格子：${role} × ${resource}`);
  return cell;
}

export function roleCan(level: PermissionLevel, action: AdminAction): boolean {
  return ACTION_REQUIRES[action].includes(level);
}

export interface PermissionContext {
  /** 目标部门是否在当前用户主部门子树内；null 表示不涉及部门范围 */
  targetInActorDept: boolean | null;
  /** 目标数据是否仅本人；null 表示不涉及本人范围 */
  targetIsSelf: boolean | null;
  /** 审批场景的申请人 ID */
  applicantId: string | null;
  /** 当前操作人 ID */
  actorId: string | null;
  /** 角色授予场景的目标角色 */
  targetRole: RoleId | null;
}

const DEFAULT_CONTEXT: PermissionContext = {
  targetInActorDept: null,
  targetIsSelf: null,
  applicantId: null,
  actorId: null,
  targetRole: null,
};

/** 判定多角色并集下的最小必要权限；任何拒绝条件优先返回。 */
export function checkPermission(
  roles: RoleId[],
  resource: ResourceId,
  action: AdminAction,
  context: Partial<PermissionContext> = {},
  matrix: PermissionMatrix = PERMISSION_MATRIX,
): DecisionCheck {
  const ctx: PermissionContext = { ...DEFAULT_CONTEXT, ...context };

  // 硬规则：任何 review / 许可审批动作的提交人 = 审批人 → 403
  if (
    (action === 'approve' || (resource === 'entitlement' && action === 'write')) &&
    ctx.actorId &&
    ctx.applicantId &&
    ctx.actorId === ctx.applicantId
  ) {
    return {
      allowed: false,
      viaRoles: [],
      level: null,
      reasonCode: 'APPROVAL_SELF_DENIED',
      reasonText: '审批不可自审：申请人不能审批自己的申请（APPROVAL_SELF_DENIED）。',
    };
  }

  const allowedRoles: RoleId[] = [];
  let bestLevel: PermissionLevel | null = null;
  let scopeDenied = false;

  for (const role of roles) {
    const cell = getCell(matrix, role, resource);
    if (!roleCan(cell.level, action)) continue;

    // 部门管理员管理范围 = 主部门及其子树，越级一律拒绝
    if (role === 'ADM-DEPT' && ctx.targetInActorDept === false) {
      scopeDenied = true;
      continue;
    }
    // 普通用户仅本人范围
    if (role === 'ADM-USER' && ctx.targetIsSelf === false) {
      scopeDenied = true;
      continue;
    }
    // 角色授予不可越级：组织管理员不得授予超级管理员
    if (
      role === 'ADM-ORG' &&
      resource === 'role' &&
      action === 'write' &&
      ctx.targetRole === 'ADM-SUPER'
    ) {
      continue;
    }

    allowedRoles.push(role);
    if (!bestLevel || LEVEL_RANK[cell.level] > LEVEL_RANK[bestLevel]) {
      bestLevel = cell.level;
    }
  }

  if (allowedRoles.length === 0) {
    if (
      resource === 'role' &&
      action === 'write' &&
      ctx.targetRole === 'ADM-SUPER' &&
      !roles.includes('ADM-SUPER')
    ) {
      return {
        allowed: false,
        viaRoles: [],
        level: null,
        reasonCode: 'ROLE_ESCALATION_DENIED',
        reasonText: '角色授予不可越级：仅 ADM-SUPER 可授予超级管理员。',
      };
    }
    return {
      allowed: false,
      viaRoles: [],
      level: null,
      reasonCode: scopeDenied ? 'SCOPE_DENIED' : 'RBAC_DENIED',
      reasonText: scopeDenied
        ? '超出管理范围：ADM-DEPT 仅能管理主部门及其子树，兼任部门只有可见性。'
        : `权限矩阵拒绝：当前角色对「${getResource(resource).name}」无 ${action} 权限。`,
    };
  }

  if (bestLevel === 'C') {
    return {
      allowed: true,
      viaRoles: allowedRoles,
      level: bestLevel,
      reasonCode: 'CONFIRM_REQUIRED',
      reasonText: '该动作需要二次确认或双人确认，确认后方可执行。',
    };
  }

  return {
    allowed: true,
    viaRoles: allowedRoles,
    level: bestLevel,
    reasonCode: 'OK',
    reasonText: '矩阵允许；仍需通过许可（entitlement）与策略（policy）判定才可执行。',
  };
}

/** 从用户角色中挑出真正具备该动作权限的最小角色，避免多角色时误报 403。 */
export function pickRoleForAction(
  roles: RoleId[],
  resource: ResourceId,
  action: AdminAction,
  matrix: PermissionMatrix = PERMISSION_MATRIX,
): RoleId | null {
  const candidates = roles.filter((role) => roleCan(getCell(matrix, role, resource).level, action));
  return candidates.sort(compareRole)[0] ?? null;
}

/** 角色排序：用于「最小必要角色」提示与授予越级校验。 */
export function compareRole(a: RoleId, b: RoleId): number {
  return ROLE_RANK[a] - ROLE_RANK[b];
}

/** 对某个资源/动作，列出矩阵中具备该能力的最小角色集合。 */
export function leastPrivilegeRoles(
  resource: ResourceId,
  action: AdminAction,
  matrix: PermissionMatrix = PERMISSION_MATRIX,
): RoleDef[] {
  const candidates = matrix.roles.filter((role) =>
    roleCan(getCell(matrix, role.id, resource).level, action),
  );
  if (candidates.length <= 1) return candidates;
  const minRank = Math.min(...candidates.map((role) => ROLE_RANK[role.id]));
  return candidates.filter((role) => ROLE_RANK[role.id] === minRank);
}

/** 单元格的可读说明，供矩阵详情面板使用。 */
export function describeCell(cell: MatrixCell): string {
  const levelText: Record<PermissionLevel, string> = {
    F: '全权：增删改 + 审批',
    W: '写：可新增/修改，不可审批或删除',
    R: '只读',
    C: '写，但需二次确认或双人确认',
    '-': '无权：写操作必须 403 并审计',
  };
  const scope = cell.scope ? `；范围：${cell.scope}` : '';
  return `${getRole(cell.role).name} 对「${getResource(cell.resource).name}」：${levelText[cell.level]}${scope}。`;
}
