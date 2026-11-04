/**
 * 前端使用的端点路径唯一来源，逐条对应 `packages/contracts` 的 `ADMIN_ENDPOINTS`。
 * 为什么不在这里直接 import 契约包：契约包依赖 zod，进入 React 产物会多带一份校验库；
 * 一致性改由 `endpoints.test.ts` 在测试环境（走 vitest alias，不进产物）对照断言。
 * 作者：Sam（@sam）
 */

/** 路径参数占位符写法与契约一致：`{requestId}` */
export const DECISION_PATH_TEMPLATE = '/admin/entitlements/{requestId}/decision';
export const UPDATE_CHANNEL_PATH_TEMPLATE = '/admin/updates/channels/{channelId}';
export const YANK_RELEASE_PATH_TEMPLATE = '/admin/updates/releases/{releaseId}/yank';
export const MEMBER_ROLES_PATH_TEMPLATE = '/admin/members/{userId}/roles';
export const PACKAGE_DISABLE_PATH_TEMPLATE = '/market/packages/{packageId}/disable';

export const ADMIN_PATHS = {
  session: '/me',
  entitlementRequests: '/admin/entitlements/requests',
  entitlementGrants: '/admin/entitlements/grants',
  auditList: '/admin/audit',
  auditExport: '/admin/audit/export',
  auditEventWrite: '/admin/audit/events',
  auditNote: '/admin/audit/notes',
  dingtalkSnapshot: '/admin/dingtalk/snapshot',
  departments: '/admin/departments',
  members: '/admin/members',
  packages: '/market/packages',
  templates: '/templates',
  updateChannels: '/admin/updates/channels',
  updateReleases: '/admin/updates/releases',
} as const;

/** 把路径参数编码后填入契约模板；requestId 可能含 `/`，必须 encodeURIComponent */
export function decisionPath(requestId: string): string {
  return DECISION_PATH_TEMPLATE.replace('{requestId}', encodeURIComponent(requestId));
}

export function updateChannelPath(channelId: string): string {
  return UPDATE_CHANNEL_PATH_TEMPLATE.replace('{channelId}', encodeURIComponent(channelId));
}

export function yankReleasePath(releaseId: string): string {
  return YANK_RELEASE_PATH_TEMPLATE.replace('{releaseId}', encodeURIComponent(releaseId));
}

/**
 * E6 写端点路径：已登记进 ADMIN_ENDPOINTS（createMember / updateMemberRoles /
 * createPackage / disablePackage / addAuditNote），与 endpoints.test.ts 的逐条对照同批生效。
 */
export function memberRolesPath(userId: string): string {
  return MEMBER_ROLES_PATH_TEMPLATE.replace('{userId}', encodeURIComponent(userId));
}

export function packageDisablePath(packageId: string): string {
  return PACKAGE_DISABLE_PATH_TEMPLATE.replace('{packageId}', encodeURIComponent(packageId));
}
