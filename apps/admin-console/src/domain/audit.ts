/**
 * 审计动作字典（展示用），与 spec/45 §7.1 的审计动作族对齐。
 * 作者：Sam（@sam）
 */
export const AUDIT_ACTIONS: Array<{ code: string; label: string }> = [
  { code: 'auth.login', label: '登录' },
  { code: 'auth.guard', label: '未认证访问拦截' },
  { code: 'org.sync', label: '组织同步' },
  { code: 'member.update', label: '成员变更' },
  { code: 'member.read', label: '成员查询' },
  { code: 'role.grant', label: '角色授予' },
  { code: 'entitlement.request', label: '许可申请' },
  { code: 'entitlement.decision', label: '许可审批' },
  { code: 'package.review', label: '插件审核' },
  { code: 'package.yank', label: '插件下架' },
  { code: 'template.submit', label: '模板提交审核' },
  { code: 'template.approve', label: '模板内容审核' },
  { code: 'template.compliance', label: '模板合规复核' },
  { code: 'template.update', label: '模板版本更新' },
  { code: 'policy.publish', label: '策略发布' },
  { code: 'admin.export', label: '审计导出' },
];
