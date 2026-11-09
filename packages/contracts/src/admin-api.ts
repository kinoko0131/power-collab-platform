/**
 * `/admin/*` HTTP 契约。治理/列表端点 + 更新通道管理端点，
 * 外加 1 条客户端更新清单端点，全部为唯一 schema 来源。
 * 管理后台前端与真实后端都只允许从这里导入请求/响应类型。
 *
 * 作者：Sam（@sam）
 */
import { z, type ZodTypeAny } from 'zod';
import {
  AdminRoleSchema,
  IsoDateTimeSchema,
  pagedSchema,
  type AdminErrorCode,
} from './admin-base.js';
import {
  PackageCreateSchema,
  PackagePageSchema,
  PackageQuerySchema,
  PackageSummarySchema,
  TemplateItemSchema,
  TemplateQuerySchema,
} from './admin-catalog.js';
import {
  AdminUpdateChannelCreateSchema,
  AdminUpdateChannelQuerySchema,
  AdminUpdateChannelSchema,
  AdminUpdateChannelUpdateSchema,
  AdminUpdateManifestSchema,
  AdminUpdateReleasePublishSchema,
  AdminUpdateReleaseQuerySchema,
  AdminUpdateReleaseSchema,
  AdminUpdateReleaseYankSchema,
} from './admin-updates.js';

/* ------------------------------ 会话与组织 ------------------------------ */

export const OrgSummarySchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(['active', 'suspended']),
  includeChildren: z.boolean(),
  syncedAt: IsoDateTimeSchema,
  syncDelaySeconds: z.number().int().nonnegative(),
});

export const LicenseItemSchema = z.object({
  resourceType: z.string().min(1),
  resourceId: z.string().min(1),
  label: z.string().min(1),
  effect: z.enum(['allow', 'deny']),
  reason: z.string().nullable(),
});

export const CurrentUserSchema = z.object({
  userId: z.string().min(1),
  personId: z.string().min(1),
  name: z.string().min(1),
  title: z.string(),
  primaryDeptId: z.string().min(1),
  primaryDeptName: z.string().min(1),
  deptIds: z.array(z.string().min(1)),
  roles: z.array(AdminRoleSchema),
});

export const SessionSchema = z.object({
  user: CurrentUserSchema,
  org: OrgSummarySchema,
  licenses: z.array(LicenseItemSchema),
  loginAt: IsoDateTimeSchema,
});

/* ------------------------------ 许可申请与授权 ------------------------------ */

export const EntitlementRequestStatusSchema = z.enum(['pending', 'approved', 'denied', 'expired']);

export const EntitlementRequestSchema = z.object({
  requestId: z.string().min(1),
  applicant: z.object({
    userId: z.string().min(1),
    name: z.string().min(1),
    deptId: z.string().min(1),
    deptName: z.string().min(1),
  }),
  resourceType: z.string().min(1),
  resourceId: z.string().min(1),
  resourceLabel: z.string().min(1),
  reason: z.string(),
  submittedAt: IsoDateTimeSchema,
  slaDueAt: IsoDateTimeSchema,
  status: EntitlementRequestStatusSchema,
  requiredRole: AdminRoleSchema,
  blockReason: z.string().nullable(),
  simulateFirstFailure: z.boolean(),
});

export const EntitlementGrantSchema = z.object({
  grantId: z.string().min(1),
  requestId: z.string().min(1),
  userId: z.string().min(1),
  userName: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().min(1),
  resourceLabel: z.string().min(1),
  // 生效对象只承载 allow；拒绝不产生 grant（ADR-033，F-ENT-10）
  effect: z.literal('allow'),
  scope: z.object({
    orgId: z.string().min(1),
    deptIds: z.array(z.string().min(1)),
  }),
  grantedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  grantedBy: z.string().min(1),
});

export const EntitlementDecisionRequestSchema = z.object({
  requestId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  // 理由 <5 字服务端返回 400 REASON_REQUIRED；此处提前在契约层拦截
  reason: z.string().min(5),
  actorId: z.string().min(1),
  actorName: z.string().min(1),
});

/**
 * 审批回执：status 与 grant 是同一次决策的两个投影，不能各自独立取值。
 * 批准必须能核对到生效对象，拒绝不得产生生效对象（F-ENT-10 / ADR-033）；
 * 此前两字段独立组合，让「批准却无 grant」「拒绝却发 grant」都通过校验，
 * 服务端也因此能把入库 DTO 直接当回执发出。
 *
 * 兼容性取舍（ADR-033）：只补回注释与既有消费者已经声明的关联约束，
 * 不删字段、不改 status 枚举、不收紧 pending/expired 的既有合法域，
 * 故不升 `aster.v1` 版本号；pending/expired 的语义另案裁决，不在此固化。
 */
export const EntitlementDecisionResponseSchema = z
  .object({
    requestId: z.string().min(1),
    status: EntitlementRequestStatusSchema,
    effectiveAt: IsoDateTimeSchema,
    auditEventId: z.string().min(1),
    // 允许时返回生效对象；拒绝时为 null
    grant: EntitlementGrantSchema.nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.status === 'approved' && value.grant === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['grant'],
        message: '批准回执必须携带生效对象',
      });
    }
    if (value.status === 'denied' && value.grant !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['grant'],
        message: '拒绝回执不得携带生效对象',
      });
    }
  });

/* ------------------------------ 审计 ------------------------------ */

export const AuditQuerySchema = z.object({
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
  actorId: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
  result: z.enum(['allow', 'deny']).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().positive().max(500).optional(),
});

export const AuditEventSchema = z.object({
  eventId: z.string().min(1),
  at: IsoDateTimeSchema,
  actor: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    // 后台自有会话用 AdminRole，市场审计里的真实用户可能来自身份网关（如 analyst），
    // 该字段只作展示与追溯，不再强行收敛到后台角色枚举
    role: z.string().min(1),
  }),
  orgId: z.string().min(1),
  action: z.string().min(1),
  actionLabel: z.string().min(1),
  targetType: z.string().min(1),
  targetId: z.string().min(1),
  targetLabel: z.string().min(1),
  result: z.enum(['allow', 'deny']),
  detail: z.string(),
  traceId: z.string().min(1),
  prevHash: z.string().min(1),
  hash: z.string().min(1),
});

export const AuditPageSchema = z.object({
  items: z.array(AuditEventSchema),
  nextCursor: z.string().nullable(),
  chainValid: z.boolean(),
  // 校验失败时首个断链事件 ID
  chainBrokenAt: z.string().nullable().optional(),
  snapshotAt: IsoDateTimeSchema,
});

/**
 * 导出请求：GET 不能携带请求体（HTTP 语义未定义，fetch 直接报错），
 * 故原 `AuditExportRequestSchema`（GET + body 含 actor）改为纯查询参数。
 * `actor` 不再由客户端提交：服务端从会话取身份，避免「前端自报身份 = 提权」；
 * `role` 仍由客户端声明，但必须是会话实际持有的角色，否则 403 SCOPE_DENIED。
 */
export const AuditExportQuerySchema = AuditQuerySchema.extend({
  purpose: z.string().min(1),
  role: AdminRoleSchema,
});

export const AuditExportResponseSchema = z.object({
  filename: z.string().min(1),
  csv: z.string(),
  rowCount: z.number().int().nonnegative(),
  traceId: z.string().min(1),
});

const AuthGuardWriteSchema = z.object({
  action: z.literal('auth.guard'),
  result: z.literal('deny'),
  route: z.string().min(1),
});

// M1 市场：桌面端安装/调用审计由客户端上报，服务端只做落链与可见化
const MarketInstallWriteSchema = z.object({
  action: z.literal('market.install'),
  result: z.literal('allow'),
  packageId: z.string().min(1),
  version: z.string().min(1),
  digest: z.string().min(1),
  keyId: z.string().min(1),
});

const MarketSnapshotWriteSchema = z.object({
  action: z.literal('market.file.snapshot'),
  result: z.literal('allow'),
  packageId: z.string().min(1),
  invokeId: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().min(1),
});

const MarketInvokeWriteSchema = z.object({
  action: z.literal('market.invoke'),
  // 审计链 DB 约束只接受 allow/deny（0001_init.sql result CHECK），调用成功记为 allow
  result: z.literal('allow'),
  packageId: z.string().min(1),
  invokeId: z.string().min(1),
  commandId: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
});

/** 市场审计只允许三条产品动作；auth.guard 属后台自身拦截留痕，不在此列 */
export const MarketAuditEventWriteSchema = z.discriminatedUnion('action', [
  MarketInstallWriteSchema,
  MarketSnapshotWriteSchema,
  MarketInvokeWriteSchema,
]);

/** 未认证访问留痕：服务端在 401 分支写入，action 固定为 auth.guard */
export const AuditEventWriteSchema = z.discriminatedUnion('action', [
  AuthGuardWriteSchema,
  MarketInstallWriteSchema,
  MarketSnapshotWriteSchema,
  MarketInvokeWriteSchema,
]);

/* ------------------------------ 钉钉通讯录 ------------------------------ */

export interface DepartmentNode {
  deptId: string;
  name: string;
  parentId: string | null;
  path: string[];
  order: number;
  memberCount: number;
  children: DepartmentNode[];
}

export const DepartmentNodeSchema: z.ZodType<DepartmentNode> = z.lazy(() =>
  z.object({
    deptId: z.string().min(1),
    name: z.string().min(1),
    parentId: z.string().nullable(),
    path: z.array(z.string().min(1)),
    order: z.number().int(),
    memberCount: z.number().int().nonnegative(),
    children: z.array(DepartmentNodeSchema),
  }),
);

export const MemberSchema = z.object({
  userId: z.string().min(1),
  personId: z.string().min(1),
  name: z.string().min(1),
  primaryDeptId: z.string().min(1),
  primaryDeptName: z.string().min(1),
  deptIds: z.array(z.string().min(1)),
  deptNames: z.array(z.string().min(1)),
  title: z.string(),
  status: z.enum(['active', 'disabled', 'left']),
  roles: z.array(AdminRoleSchema),
  joinedAt: IsoDateTimeSchema,
  lastSyncedAt: IsoDateTimeSchema,
  entitlements: z.array(LicenseItemSchema),
});

export const EntitlementRequestsQuerySchema = z.object({
  status: EntitlementRequestStatusSchema.optional(),
});

/** 成员查询：`q` 匹配姓名/工号，`deptId` 含子树，`cursor` 为不透明游标 */
export const MemberQuerySchema = z.object({
  q: z.string().min(1).optional(),
  deptId: z.string().min(1).optional(),
  role: AdminRoleSchema.optional(),
  status: z.enum(['active', 'disabled', 'left']).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().positive().max(100).optional(),
});

export const DingTalkSnapshotSchema = z.object({
  org: OrgSummarySchema,
  departments: z.array(DepartmentNodeSchema),
  members: z.array(MemberSchema),
  syncedAt: IsoDateTimeSchema,
});

/* E6 写端点请求体：此前只存在于服务端实现，登记回契约唯一来源（§4.3） */
export const MemberCreateSchema = z.object({
  userId: z.string().min(1).max(128),
  name: z.string().min(1).max(64),
  title: z.string().max(64).default(''),
  deptId: z.string().min(1).max(128),
});

/** 角色绑定为整组原子替换；reason 最短 5 字，保证审计留痕可读且不可敷衍 */
export const MemberRolesUpdateSchema = z.object({
  roles: z.array(AdminRoleSchema).min(1).max(7),
  reason: z.string().min(5).max(200),
});

export const AuditNoteCreateSchema = z.object({ note: z.string().min(5).max(500) });

/* ------------------------------ 接口清单 ------------------------------ */

export interface AdminEndpoint {
  readonly id: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly request: ZodTypeAny;
  readonly response: ZodTypeAny;
  readonly errorCodes: readonly AdminErrorCode[];
}

/** 接口清单：path 中的 `{requestId}` 为路径参数，其余查询/体由 request schema 校验 */
export const ADMIN_ENDPOINTS: readonly AdminEndpoint[] = Object.freeze([
  {
    id: 'session',
    method: 'GET',
    path: '/me',
    request: z.object({}),
    response: SessionSchema,
    errorCodes: ['UNAUTHENTICATED'],
  },
  {
    id: 'entitlementRequests',
    method: 'GET',
    path: '/admin/entitlements/requests',
    request: EntitlementRequestsQuerySchema,
    response: z.array(EntitlementRequestSchema),
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED'],
  },
  {
    id: 'entitlementGrants',
    method: 'GET',
    path: '/admin/entitlements/grants',
    request: z.object({}),
    response: z.array(EntitlementGrantSchema),
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED'],
  },
  {
    id: 'decideEntitlement',
    method: 'POST',
    path: '/admin/entitlements/{requestId}/decision',
    request: EntitlementDecisionRequestSchema,
    response: EntitlementDecisionResponseSchema,
    errorCodes: [
      'UNAUTHENTICATED',
      'INVALID_REQUEST',
      'SCOPE_DENIED',
      'REASON_REQUIRED',
      'APPROVAL_SELF_DENIED',
      'ROLE_ESCALATION_DENIED',
      'SERVICE_BUSY',
      'NOT_FOUND',
    ],
  },
  {
    id: 'auditList',
    method: 'GET',
    path: '/admin/audit',
    request: AuditQuerySchema,
    response: AuditPageSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },
  {
    id: 'auditExport',
    method: 'GET',
    path: '/admin/audit/export',
    request: AuditExportQuerySchema,
    response: AuditExportResponseSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },
  {
    id: 'auditEventWrite',
    method: 'POST',
    path: '/admin/audit/events',
    request: AuditEventWriteSchema,
    response: z.object({ ok: z.boolean() }),
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED'],
  },
  {
    id: 'marketAuditWrite',
    method: 'POST',
    path: '/market/audit/events',
    request: MarketAuditEventWriteSchema,
    response: z.object({ ok: z.boolean() }),
    // 该端点以身份网关签发的 access token 鉴权（服务端向网关复核），不依赖后台 Cookie
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SERVICE_BUSY'],
  },
  {
    id: 'dingtalkSnapshot',
    method: 'GET',
    path: '/admin/dingtalk/snapshot',
    request: z.object({}),
    response: DingTalkSnapshotSchema,
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED', 'SERVICE_BUSY'],
  },

  /* --------- 以下 4 条原属「契约外调用」，收敛后与服务端同源 --------- */
  {
    id: 'departments',
    method: 'GET',
    path: '/admin/departments',
    request: z.object({}),
    response: z.array(DepartmentNodeSchema),
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED'],
  },
  {
    id: 'members',
    method: 'GET',
    path: '/admin/members',
    request: MemberQuerySchema,
    response: pagedSchema(MemberSchema),
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },
  {
    id: 'packages',
    method: 'GET',
    path: '/market/packages',
    request: PackageQuerySchema,
    response: PackagePageSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },
  {
    id: 'templates',
    method: 'GET',
    path: '/templates',
    request: TemplateQuerySchema,
    response: z.array(TemplateItemSchema),
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },

  /* --------- E6 后台三页真实读写：写端点与服务端 directory-write-routes.ts 同源 --------- */
  {
    id: 'createMember',
    method: 'POST',
    path: '/admin/members',
    request: MemberCreateSchema,
    response: MemberSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED', 'NOT_FOUND', 'SERVICE_BUSY'],
  },
  {
    id: 'updateMemberRoles',
    method: 'POST',
    path: '/admin/members/{userId}/roles',
    request: MemberRolesUpdateSchema,
    response: MemberSchema,
    errorCodes: [
      'UNAUTHENTICATED',
      'INVALID_REQUEST',
      'SCOPE_DENIED',
      'ROLE_ESCALATION_DENIED',
      'NOT_FOUND',
      'SERVICE_BUSY',
    ],
  },
  {
    id: 'createPackage',
    method: 'POST',
    path: '/market/packages',
    request: PackageCreateSchema,
    response: PackageSummarySchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED', 'SERVICE_BUSY'],
  },
  {
    id: 'disablePackage',
    method: 'POST',
    path: '/market/packages/{packageId}/disable',
    // 「下架」是子资源动作，无请求体；幂等性由服务端保证（重复置 deprecated）
    request: z.object({}),
    response: PackageSummarySchema,
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED', 'NOT_FOUND', 'SERVICE_BUSY'],
  },
  {
    id: 'addAuditNote',
    method: 'POST',
    path: '/admin/audit/notes',
    request: AuditNoteCreateSchema,
    response: z.object({ ok: z.boolean(), eventId: z.string().min(1) }),
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },

  /* --------- 更新通道管理：写操作全部落审计 --------- */
  {
    id: 'updateChannels',
    method: 'GET',
    path: '/admin/updates/channels',
    request: AdminUpdateChannelQuerySchema,
    response: z.array(AdminUpdateChannelSchema),
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },
  {
    id: 'createUpdateChannel',
    method: 'POST',
    path: '/admin/updates/channels',
    request: AdminUpdateChannelCreateSchema,
    response: AdminUpdateChannelSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED', 'NOT_FOUND', 'SERVICE_BUSY'],
  },
  {
    id: 'updateUpdateChannel',
    method: 'POST',
    path: '/admin/updates/channels/{channelId}',
    request: AdminUpdateChannelUpdateSchema,
    response: AdminUpdateChannelSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED', 'NOT_FOUND'],
  },
  {
    id: 'updateReleases',
    method: 'GET',
    path: '/admin/updates/releases',
    request: AdminUpdateReleaseQuerySchema,
    response: z.array(AdminUpdateReleaseSchema),
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED'],
  },
  {
    id: 'publishUpdateRelease',
    method: 'POST',
    path: '/admin/updates/releases',
    request: AdminUpdateReleasePublishSchema,
    response: AdminUpdateReleaseSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED', 'NOT_FOUND', 'SERVICE_BUSY'],
  },
  {
    id: 'yankUpdateRelease',
    method: 'POST',
    path: '/admin/updates/releases/{releaseId}/yank',
    request: AdminUpdateReleaseYankSchema,
    response: AdminUpdateReleaseSchema,
    errorCodes: ['UNAUTHENTICATED', 'INVALID_REQUEST', 'SCOPE_DENIED', 'NOT_FOUND'],
  },
  {
    // 客户端面：不依赖后台 Cookie，只返回已签名清单；无可用版本返回 204
    id: 'updateManifest',
    method: 'GET',
    path: '/updates/{platform}/{arch}/{channel}/manifest.json',
    request: z.object({}),
    response: AdminUpdateManifestSchema,
    errorCodes: ['INVALID_REQUEST', 'NOT_FOUND'],
  },
]);

/* ---------------- 类型导出：一律从 schema 推导，禁止手写重复结构 ---------------- */

export type OrgSummary = z.infer<typeof OrgSummarySchema>;
export type LicenseItem = z.infer<typeof LicenseItemSchema>;
export type CurrentUser = z.infer<typeof CurrentUserSchema>;
export type Session = z.infer<typeof SessionSchema>;
export type EntitlementRequestStatus = z.infer<typeof EntitlementRequestStatusSchema>;
export type EntitlementRequest = z.infer<typeof EntitlementRequestSchema>;
export type EntitlementGrant = z.infer<typeof EntitlementGrantSchema>;
export type EntitlementDecisionRequest = z.infer<typeof EntitlementDecisionRequestSchema>;
export type EntitlementDecisionResponse = z.infer<typeof EntitlementDecisionResponseSchema>;
export type AuditQuery = z.infer<typeof AuditQuerySchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;
export type AuditPage = z.infer<typeof AuditPageSchema>;
export type AuditExportQuery = z.infer<typeof AuditExportQuerySchema>;
export type AuditExportResponse = z.infer<typeof AuditExportResponseSchema>;
export type AuditEventWrite = z.infer<typeof AuditEventWriteSchema>;
export type EntitlementRequestsQuery = z.infer<typeof EntitlementRequestsQuerySchema>;
export type Member = z.infer<typeof MemberSchema>;
export type MemberQuery = z.infer<typeof MemberQuerySchema>;
export type MemberCreate = z.infer<typeof MemberCreateSchema>;
export type MemberRolesUpdate = z.infer<typeof MemberRolesUpdateSchema>;
export type AuditNoteCreate = z.infer<typeof AuditNoteCreateSchema>;
export type DingTalkSnapshot = z.infer<typeof DingTalkSnapshotSchema>;
