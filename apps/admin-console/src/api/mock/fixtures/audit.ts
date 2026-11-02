/**
 * 审计日志 mock 数据（20 条，带哈希链）。
 * 字段对齐 docs/spec/15 §2.18 与 §6.6（/admin/audit），动作覆盖许可、角色、市场、模板、登录。
 * 作者：Sam（@sam）
 */
import type { AuditEvent, RoleId } from '../../types';

interface AuditSeed {
  eventId: string;
  at: string;
  actorId: string;
  actorName: string;
  actorRole: RoleId;
  action: string;
  actionLabel: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  result: 'allow' | 'deny';
  detail: string;
  traceId: string;
}

const SEEDS: AuditSeed[] = [
  {
    eventId: 'AUD-20261103-0001',
    at: '2026-11-03T09:52:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'entitlement.decision',
    actionLabel: '许可审批',
    targetType: 'entitlement',
    targetId: 'REQ-2026-1102-014',
    targetLabel: '李慧 / 公网模型许可',
    result: 'allow',
    detail: '同意；理由：区域规划对标分析需要公开资料检索。',
    traceId: 'tr-9c41a2',
  },
  {
    eventId: 'AUD-20261103-0002',
    at: '2026-11-03T09:47:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-AUD',
    action: 'audit.export',
    actionLabel: '审计导出',
    targetType: 'audit',
    targetId: 'export-9f27',
    targetLabel: '许可审批记录（CSV）',
    result: 'allow',
    detail: '用途：季度合规抽查；水印四要素齐全；导出本身留痕。',
    traceId: 'tr-7b12e0',
  },
  {
    eventId: 'AUD-20261103-0003',
    at: '2026-11-03T09:40:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'role.grant',
    actionLabel: '角色授予',
    targetType: 'role',
    targetId: 'U004',
    targetLabel: '陈晓岚 / ADM-REV',
    result: 'allow',
    detail: '授予市场包审核员，二次确认已通过；授权人张启明。',
    traceId: 'tr-31bd88',
  },
  {
    eventId: 'AUD-20261103-0004',
    at: '2026-11-03T09:31:00+08:00',
    actorId: 'U004',
    actorName: '陈晓岚',
    actorRole: 'ADM-REV',
    action: 'package.review',
    actionLabel: '插件审核',
    targetType: 'package',
    targetId: 'com.corp.grid-connector@1.0.5',
    targetLabel: '电网数据连接 1.0.5',
    result: 'deny',
    detail: '签名校验失败（MK-1412）；退回开发者重签，不允许上架。',
    traceId: 'tr-6e0a17',
  },
  {
    eventId: 'AUD-20261103-0005',
    at: '2026-11-03T09:22:00+08:00',
    actorId: 'U003',
    actorName: '王建国',
    actorRole: 'ADM-DEPT',
    action: 'entitlement.decision',
    actionLabel: '许可审批',
    targetType: 'entitlement',
    targetId: 'REQ-2026-1103-007',
    targetLabel: '何俊 / 研发制品库外联',
    result: 'allow',
    detail: '同意；理由：制品库同步任务需要只读外联，有效期 7 天。',
    traceId: 'tr-2d5f44',
  },
  {
    eventId: 'AUD-20261103-0006',
    at: '2026-11-03T09:05:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'org.sync',
    actionLabel: '组织同步',
    targetType: 'org',
    targetId: 'org-huayuan',
    targetLabel: '华源能源集团',
    result: 'allow',
    detail: '钉钉增量同步 3 人变更、1 人离职；延迟 3 分钟。',
    traceId: 'tr-5a3c90',
  },
  {
    eventId: 'AUD-20261102-0007',
    at: '2026-11-02T17:48:00+08:00',
    actorId: 'U008',
    actorName: '孙倩',
    actorRole: 'ADM-TPL',
    action: 'template.submit',
    actionLabel: '模板提交审核',
    targetType: 'template',
    targetId: 'TPL-JY-004@1.1.0',
    targetLabel: '党委会会议纪要 1.1.0',
    result: 'allow',
    detail: '提交内容审核；密级 L3 需双人双审。',
    traceId: 'tr-44c1b2',
  },
  {
    eventId: 'AUD-20261102-0008',
    at: '2026-11-02T16:30:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'policy.publish',
    actionLabel: '策略发布',
    targetType: 'policy',
    targetId: 'policy-2026-11-02',
    targetLabel: '外联白名单策略 v3',
    result: 'deny',
    detail: '策略写配置属 P1，当前 P0 后台不提供写入口，请求被拒绝。',
    traceId: 'tr-90f3a1',
  },
  {
    eventId: 'AUD-20261102-0009',
    at: '2026-11-02T15:12:00+08:00',
    actorId: 'U005',
    actorName: '赵鹏',
    actorRole: 'ADM-TPL',
    action: 'template.approve',
    actionLabel: '模板内容审核',
    targetType: 'template',
    targetId: 'TPL-FA-003@1.5.2',
    targetLabel: '专项工作实施方案 1.5.2',
    result: 'allow',
    detail: '内容审核通过；同意上架至集团范围。',
    traceId: 'tr-0b7e35',
  },
  {
    eventId: 'AUD-20261102-0010',
    at: '2026-11-02T14:20:00+08:00',
    actorId: 'U004',
    actorName: '陈晓岚',
    actorRole: 'ADM-REV',
    action: 'template.compliance',
    actionLabel: '模板合规复核',
    targetType: 'template',
    targetId: 'TPL-HB-002@2.0.1',
    targetLabel: '季度经营分析汇报 2.0.1',
    result: 'allow',
    detail: '密级 L3 复核通过；可见范围限集团总部与财务资产部。',
    traceId: 'tr-8ad001',
  },
  {
    eventId: 'AUD-20261102-0011',
    at: '2026-11-02T11:05:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'member.update',
    actionLabel: '成员停用',
    targetType: 'member',
    targetId: 'U010',
    targetLabel: '马丽',
    result: 'allow',
    detail: '按人力资源部离职流程停用账号；许可同步回收。',
    traceId: 'tr-6c2b44',
  },
  {
    eventId: 'AUD-20261102-0012',
    at: '2026-11-02T10:16:00+08:00',
    actorId: 'U007',
    actorName: '吴志远',
    actorRole: 'ADM-USER',
    action: 'auth.login',
    actionLabel: '登录',
    targetType: 'session',
    targetId: 'sess-3f91',
    targetLabel: '钉钉扫码登录',
    result: 'allow',
    detail: '钉钉 OIDC 登录成功；耗时 1.8 秒。',
    traceId: 'tr-1a7f22',
  },
  {
    eventId: 'AUD-20261101-0013',
    at: '2026-11-01T17:35:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'package.yank',
    actionLabel: '插件下架',
    targetType: 'package',
    targetId: 'com.corp.grid-connector@1.0.5',
    targetLabel: '电网数据连接 1.0.5',
    result: 'allow',
    detail: '因签名校验失败下架；已安装用户保留只读使用。',
    traceId: 'tr-5f8c33',
  },
  {
    eventId: 'AUD-20261101-0014',
    at: '2026-11-01T16:02:00+08:00',
    actorId: 'U006',
    actorName: '周敏',
    actorRole: 'ADM-USER',
    action: 'entitlement.request',
    actionLabel: '许可申请',
    targetType: 'entitlement',
    targetId: 'REQ-2026-1103-006',
    targetLabel: '本地 MCP mcp.local.stdio',
    result: 'allow',
    detail: '提交申请；理由：年度培训需求统计。',
    traceId: 'tr-9d1e77',
  },
  {
    eventId: 'AUD-20261101-0015',
    at: '2026-11-01T14:25:00+08:00',
    actorId: 'U002',
    actorName: '李慧',
    actorRole: 'ADM-DEPT',
    action: 'member.read',
    actionLabel: '成员查询',
    targetType: 'member',
    targetId: 'D-0201',
    targetLabel: '战略发展部成员',
    result: 'allow',
    detail: '查看本部门成员列表；仅返回可见字段。',
    traceId: 'tr-2b8a90',
  },
  {
    eventId: 'AUD-20261101-0016',
    at: '2026-11-01T11:40:00+08:00',
    actorId: 'U010',
    actorName: '马丽',
    actorRole: 'ADM-USER',
    action: 'auth.login',
    actionLabel: '登录',
    targetType: 'session',
    targetId: 'sess-7c02',
    targetLabel: '钉钉扫码登录',
    result: 'deny',
    detail: '账号已停用，拒绝登录并提示联系组织管理员。',
    traceId: 'tr-3e5d11',
  },
  {
    eventId: 'AUD-20261101-0017',
    at: '2026-11-01T10:08:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-AUD',
    action: 'audit.export',
    actionLabel: '审计导出',
    targetType: 'audit',
    targetId: 'export-6a13',
    targetLabel: '全量审计日志（CSV）',
    result: 'allow',
    detail: '用途：集团内控检查；全量导出二次确认通过；traceId tr-6a13。',
    traceId: 'tr-6a13c0',
  },
  {
    eventId: 'AUD-20261031-0018',
    at: '2026-10-31T16:20:00+08:00',
    actorId: 'U008',
    actorName: '孙倩',
    actorRole: 'ADM-TPL',
    action: 'template.update',
    actionLabel: '模板版本更新',
    targetType: 'template',
    targetId: 'TPL-JY-004@1.0.9',
    targetLabel: '党委会会议纪要 1.0.9',
    result: 'allow',
    detail: '新增「列席人员」变量；版本进入待审核。',
    traceId: 'tr-4c9b12',
  },
  {
    eventId: 'AUD-20261031-0019',
    at: '2026-10-31T09:15:00+08:00',
    actorId: 'U001',
    actorName: '张启明',
    actorRole: 'ADM-ORG',
    action: 'entitlement.decision',
    actionLabel: '许可审批',
    targetType: 'entitlement',
    targetId: 'REQ-2026-1031-003',
    targetLabel: '徐静 / 公网模型许可',
    result: 'deny',
    detail: '拒绝；申请人已离职，许可应回收而非授予。',
    traceId: 'tr-7e0c44',
  },
  {
    eventId: 'AUD-20261030-0020',
    at: '2026-10-30T15:00:00+08:00',
    actorId: 'U004',
    actorName: '陈晓岚',
    actorRole: 'ADM-REV',
    action: 'package.review',
    actionLabel: '插件审核',
    targetType: 'package',
    targetId: 'com.thirdparty.translator@0.9.4',
    targetLabel: '外部翻译插件 0.9.4',
    result: 'deny',
    detail: '存在数据出境风险，签名方未认证；拒绝并建议吊销。',
    traceId: 'tr-0d2a55',
  },
];

/** 稳定的 16 位十六进制伪哈希：仅用于 mock 链式展示，不冒充真实密码学哈希。 */
export function pseudoHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = (h1 ^ code) * 0x01000193;
    h2 = (h2 + code * (i + 7)) * 0x85ebca6b;
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** 按时间正序构建哈希链，返回按时间倒序的审计列表。 */
export function buildAuditEvents(): AuditEvent[] {
  const ascending = [...SEEDS].sort((a, b) => (a.at < b.at ? -1 : 1));
  let prevHash = 'genesis';
  const chained = ascending.map((seed) => {
    const hash = pseudoHash(`${prevHash}|${seed.eventId}|${seed.at}|${seed.action}|${seed.result}`);
    const event: AuditEvent = {
      ...seed,
      actor: { id: seed.actorId, name: seed.actorName, role: seed.actorRole },
      orgId: 'org-huayuan',
      prevHash,
      hash,
    };
    prevHash = hash;
    return event;
  });
  return chained.reverse();
}

export const AUDIT_CHAIN_HEAD = buildAuditEvents()[0]?.hash ?? 'genesis';
