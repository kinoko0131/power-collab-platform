/**
 * 组织与成员 mock 数据（12 名成员、9 个部门）。
 * 组织身份权威源为钉钉通讯录；此处仅本地 mock，真实实现由 DependencyRegistry 替换。
 * 作者：Sam（@sam）
 */
import type {
  CurrentUser,
  DepartmentNode,
  EntitlementRequest,
  LicenseItem,
  Member,
  OrgSummary,
  RoleId,
  Session,
} from '../../types';

export const ORG: OrgSummary = {
  orgId: 'org-huayuan',
  name: '华源能源集团',
  status: 'active',
  includeChildren: true,
  syncedAt: '2026-11-03T09:42:00+08:00',
  syncDelaySeconds: 180,
};

export const CURRENT_USER: CurrentUser = {
  userId: 'U001',
  personId: 'P-10231',
  name: '张启明',
  title: '信息化管理部 副主任',
  primaryDeptId: 'D-0701',
  primaryDeptName: '信息化管理部',
  deptIds: ['D-0701'],
  roles: ['ADM-ORG', 'ADM-AUD'],
};

const DEPARTMENTS: Array<Omit<DepartmentNode, 'children'>> = [
  { deptId: 'D-0001', name: '集团总部', parentId: null, path: ['D-0001'], order: 1, memberCount: 12 },
  { deptId: 'D-0201', name: '战略发展部', parentId: 'D-0001', path: ['D-0001', 'D-0201'], order: 2, memberCount: 2 },
  { deptId: 'D-0301', name: '生产技术部', parentId: 'D-0001', path: ['D-0001', 'D-0301'], order: 3, memberCount: 2 },
  { deptId: 'D-0401', name: '安全监察部', parentId: 'D-0001', path: ['D-0001', 'D-0401'], order: 4, memberCount: 2 },
  { deptId: 'D-0501', name: '财务资产部', parentId: 'D-0001', path: ['D-0001', 'D-0501'], order: 5, memberCount: 1 },
  { deptId: 'D-0601', name: '人力资源部', parentId: 'D-0001', path: ['D-0001', 'D-0601'], order: 6, memberCount: 1 },
  { deptId: 'D-0701', name: '信息化管理部', parentId: 'D-0001', path: ['D-0001', 'D-0701'], order: 7, memberCount: 2 },
  { deptId: 'D-0801', name: '党建工作部', parentId: 'D-0001', path: ['D-0001', 'D-0801'], order: 8, memberCount: 1 },
  { deptId: 'D-0901', name: '北岭电厂', parentId: 'D-0001', path: ['D-0001', 'D-0901'], order: 9, memberCount: 1 },
];

/** 组装部门树；members 计数来自成员主部门。 */
export function buildDepartmentTree(): DepartmentNode[] {
  const byParent = new Map<string | null, DepartmentNode[]>();
  const nodes: DepartmentNode[] = DEPARTMENTS.map((dept) => ({ ...dept, children: [] }));
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  const attach = (node: DepartmentNode): DepartmentNode => {
    const children = (byParent.get(node.deptId) ?? []).sort((a, b) => a.order - b.order);
    return { ...node, children: children.map(attach) };
  };
  const roots = (byParent.get(null) ?? []).sort((a, b) => a.order - b.order);
  return roots.map(attach);
}

function license(
  resourceType: string,
  resourceId: string,
  label: string,
  effect: 'allow' | 'deny',
  reason: string | null = null,
): LicenseItem {
  return { resourceType, resourceId, label, effect, reason };
}

function member(
  userId: string,
  personId: string,
  name: string,
  primaryDeptId: string,
  title: string,
  status: Member['status'],
  roles: RoleId[],
  entitlements: LicenseItem[],
  deptIds: string[] = [primaryDeptId],
): Member {
  const primary = DEPARTMENTS.find((dept) => dept.deptId === primaryDeptId);
  if (!primary) throw new Error(`未知部门：${primaryDeptId}`);
  const deptNames = deptIds.map((deptId) => {
    const found = DEPARTMENTS.find((item) => item.deptId === deptId);
    return found ? found.name : deptId;
  });
  return {
    userId,
    personId,
    name,
    primaryDeptId,
    primaryDeptName: primary.name,
    deptIds,
    deptNames,
    title,
    status,
    roles,
    joinedAt: '2019-07-01',
    lastSyncedAt: ORG.syncedAt,
    entitlements,
  };
}

export const MEMBERS: Member[] = [
  member('U001', 'P-10231', '张启明', 'D-0701', '信息化管理部 副主任', 'active', ['ADM-ORG', 'ADM-AUD'], [
    license('model.public', 'deepseek-public', '公网模型', 'allow'),
    license('cap.terminal', 'terminal.local', '本地终端', 'allow'),
    license('cap.network', 'egress.registry.corp', '研发制品库外联', 'deny', '部门未开通外联白名单'),
    license('tpl.classification', 'L2', '模板密级上限 L2', 'allow'),
  ]),
  member('U002', 'P-10318', '李慧', 'D-0201', '战略发展部 处长', 'active', ['ADM-DEPT'], [
    license('model.public', 'deepseek-public', '公网模型', 'allow'),
    license('cap.terminal', 'terminal.local', '本地终端', 'deny', '岗位无需终端'),
    license('tpl.classification', 'L3', '模板密级上限 L3', 'allow'),
  ]),
  member('U003', 'P-10577', '王建国', 'D-0301', '生产技术部 主任工程师', 'active', ['ADM-DEPT'], [
    license('cap.terminal', 'terminal.local', '本地终端', 'allow'),
    license('pkg.plugin', 'com.corp.grid-connector', '电网数据连接', 'allow'),
  ]),
  member('U004', 'P-10904', '陈晓岚', 'D-0401', '安全监察部 主管', 'active', ['ADM-REV'], [
    license('pkg.plugin', 'com.corp.safety-checklist', '安全检查清单', 'allow'),
    license('cap.network', 'egress.registry.corp', '研发制品库外联', 'deny', '临时封禁至 2026-11-10'),
  ]),
  member('U005', 'P-11002', '赵鹏', 'D-0501', '财务资产部 副经理', 'active', ['ADM-TPL'], [
    license('tpl.classification', 'L3', '模板密级上限 L3', 'allow'),
    license('pkg.plugin', 'com.corp.finance-export', '财务报表导出', 'allow'),
  ]),
  member('U006', 'P-11219', '周敏', 'D-0601', '人力资源部 主管', 'active', ['ADM-USER'], [
    license('cap.mcp', 'mcp.local.stdio', '本地 MCP', 'allow'),
    license('model.public', 'deepseek-public', '公网模型', 'deny', '未提交申请'),
  ]),
  member('U007', 'P-11445', '吴志远', 'D-0701', '信息化管理部 系统运维', 'active', ['ADM-USER'], [
    license('cap.terminal', 'terminal.local', '本地终端', 'allow'),
    license('cap.browser', 'preview.local', '内置预览', 'allow'),
  ]),
  member('U008', 'P-11681', '孙倩', 'D-0801', '党建工作部 干事', 'active', ['ADM-TPL'], [
    license('tpl.classification', 'L3', '模板密级上限 L3', 'allow'),
  ]),
  member('U009', 'P-11802', '郑海涛', 'D-0901', '北岭电厂 运行值长', 'active', ['ADM-USER'], [
    license('cap.terminal', 'terminal.local', '本地终端', 'allow'),
    license('model.public', 'deepseek-public', '公网模型', 'allow'),
  ]),
  member('U010', 'P-12015', '马丽', 'D-0201', '战略发展部 研究员', 'disabled', ['ADM-USER'], [
    license('model.public', 'deepseek-public', '公网模型', 'deny', '账号已停用'),
  ]),
  member('U011', 'P-12176', '何俊', 'D-0301', '生产技术部 技术员', 'active', ['ADM-USER'], [
    license('cap.network', 'egress.registry.corp', '研发制品库外联', 'allow'),
    license('skill', 'skill.code-review', '代码评审 Skill', 'allow'),
  ]),
  member('U012', 'P-12309', '徐静', 'D-0401', '安全监察部 专员', 'left', ['ADM-USER'], [
    license('model.public', 'deepseek-public', '公网模型', 'deny', '离职人员许可已回收'),
  ]),
];

export const SESSION: Session = {
  user: CURRENT_USER,
  org: ORG,
  licenses: [
    license('model.public', 'deepseek-public', '公网模型', 'allow'),
    license('model.endpoint', 'ep-private-01', '内网私域模型端点', 'allow'),
    license('cap.terminal', 'terminal.local', '本地终端', 'allow'),
    license('cap.browser', 'preview.local', '内置预览', 'allow'),
    license('cap.network', 'egress.registry.corp', '研发制品库外联', 'deny', '部门未开通外联白名单'),
    license('cap.mcp', 'mcp.local.stdio', '本地 MCP', 'allow'),
    license('pkg.plugin', 'com.corp.doc-linter', '公文格式校验', 'allow'),
    license('pkg.skill', 'skill.dept-report', '部门报表 Skill', 'allow'),
    license('tpl.classification', 'L2', '模板密级上限 L2', 'allow'),
    license('admin.action', 'entitlement.write', '许可审批', 'allow'),
  ],
  loginAt: '2026-11-03T09:45:00+08:00',
};

export const ENTITLEMENT_REQUESTS: EntitlementRequest[] = [
  {
    requestId: 'REQ-2026-1103-001',
    applicant: { userId: 'U002', name: '李慧', deptId: 'D-0201', deptName: '战略发展部' },
    resourceType: 'model.public',
    resourceId: 'deepseek-public',
    resourceLabel: '公网模型 deepseek-public',
    reason: '编写区域能源规划对标分析，需要检索公开资料并生成摘要。',
    submittedAt: '2026-11-03T09:10:00+08:00',
    slaDueAt: '2026-11-03T09:40:00+08:00',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
    blockReason: null,
    simulateFirstFailure: false,
  },
  {
    requestId: 'REQ-2026-1103-002',
    applicant: { userId: 'U003', name: '王建国', deptId: 'D-0301', deptName: '生产技术部' },
    resourceType: 'cap.terminal',
    resourceId: 'terminal.local',
    resourceLabel: '本地终端 terminal.local',
    reason: '运行机组振动频谱分析脚本，需要在本机终端执行只读采集命令。',
    submittedAt: '2026-11-03T09:18:00+08:00',
    slaDueAt: '2026-11-03T09:48:00+08:00',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
    blockReason: null,
    simulateFirstFailure: false,
  },
  {
    requestId: 'REQ-2026-1103-003',
    applicant: { userId: 'U004', name: '陈晓岚', deptId: 'D-0401', deptName: '安全监察部' },
    resourceType: 'pkg.plugin',
    resourceId: 'com.corp.safety-checklist',
    resourceLabel: '插件 安全检查清单 1.2.0',
    reason: '开展秋季安全生产大检查，需要按集团清单模板生成检查记录。',
    submittedAt: '2026-11-03T09:22:00+08:00',
    slaDueAt: '2026-11-03T09:52:00+08:00',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
    blockReason: null,
    simulateFirstFailure: false,
  },
  {
    requestId: 'REQ-2026-1103-004',
    applicant: { userId: 'U005', name: '赵鹏', deptId: 'D-0501', deptName: '财务资产部' },
    resourceType: 'tpl.classification',
    resourceId: 'L3',
    resourceLabel: '模板密级上限 L3（秘密）',
    reason: '编制年度经营分析报告，需使用 L3 经营分析模板。',
    submittedAt: '2026-11-03T09:26:00+08:00',
    slaDueAt: '2026-11-03T09:56:00+08:00',
    status: 'pending',
    requiredRole: 'ADM-ORG',
    blockReason: null,
    simulateFirstFailure: false,
  },
  {
    requestId: 'REQ-2026-1103-005',
    applicant: { userId: 'U001', name: '张启明', deptId: 'D-0701', deptName: '信息化管理部' },
    resourceType: 'cap.network',
    resourceId: 'egress.registry.corp',
    resourceLabel: '网络出口 egress.registry.corp',
    reason: '调试制品库同步任务，需要临时开通研发制品库外联。',
    submittedAt: '2026-11-03T09:30:00+08:00',
    slaDueAt: '2026-11-03T10:00:00+08:00',
    status: 'pending',
    requiredRole: 'ADM-ORG',
    blockReason: '申请人与当前登录人相同，按 §1.5 不可自审，需由其他 ADM-ORG 处理。',
    simulateFirstFailure: false,
  },
  {
    requestId: 'REQ-2026-1103-006',
    applicant: { userId: 'U006', name: '周敏', deptId: 'D-0601', deptName: '人力资源部' },
    resourceType: 'cap.mcp',
    resourceId: 'mcp.local.stdio',
    resourceLabel: '本地 MCP mcp.local.stdio',
    reason: '使用人事档案检索 MCP 完成年度培训需求统计。',
    submittedAt: '2026-11-03T09:34:00+08:00',
    slaDueAt: '2026-11-03T10:04:00+08:00',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
    blockReason: null,
    simulateFirstFailure: true,
  },
];

export const DEPT_NAMES: Record<string, string> = Object.fromEntries(
  DEPARTMENTS.map((dept) => [dept.deptId, dept.name]),
);
