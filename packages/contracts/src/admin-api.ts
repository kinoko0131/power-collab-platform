/**
 * `/admin/*` HTTP 契约定稿（spec/25 补充）。8 个接口的唯一 schema 来源。
 * 管理后台前端与真实后端（K1/K2）都只允许从这里导入请求/响应类型。
 *
 * 作者：Sam（@sam）
 */
import { z, type ZodTypeAny } from 'zod';

/** 后台角色（与 admin-console 的 RoleId 保持一致） */
export const ADMIN_ROLES = [
  'ADM-SUPER',
  'ADM-ORG',
  'ADM-DEPT',
  'ADM-TPL',
  'ADM-REV',
  'ADM-AUD',
  'ADM-USER',
] as const;
export const AdminRoleSchema = z.enum(ADMIN_ROLES);

/**
 * 后台 HTTP 错误码：与 401/403/503 的映射是契约的一部分。
 * 注意这些码不进入 IPC 的 `ERROR_REGISTRY`（后者仅承载 ASTER-* 应用错误）。
 */
export const ADMIN_ERROR_CODE_VALUES = [
  'UNAUTHENTICATED',
  'REASON_REQUIRED',
  'APPROVAL_SELF_DENIED',
  'SCOPE_DENIED',
  'ROLE_ESCALATION_DENIED',
  'NOT_FOUND',
  'SERVICE_BUSY',
] as const;
export type AdminErrorCode = (typeof ADMIN_ERROR_CODE_VALUES)[number];
export const AdminErrorCodeSchema = z.enum(ADMIN_ERROR_CODE_VALUES);

/** 错误码 → HTTP 状态码的唯一映射 */
export const ADMIN_ERROR_STATUS: Readonly<Record<AdminErrorCode, number>> = Object.freeze({
  UNAUTHENTICATED: 401,
  REASON_REQUIRED: 400,
  APPROVAL_SELF_DENIED: 403,
  SCOPE_DENIED: 403,
  ROLE_ESCALATION_DENIED: 403,
  NOT_FOUND: 404,
  SERVICE_BUSY: 503,
});

export const AdminErrorSchema = z.object({
  code: AdminErrorCodeSchema,
  message: z.string().min(1),
});

const IsoDateTimeSchema = z.string().datetime({ offset: true });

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
  // 生效对象只承载 allow；拒绝不产生 grant（spec/25 定稿）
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

export const EntitlementDecisionResponseSchema = z.object({
  requestId: z.string().min(1),
  status: EntitlementRequestStatusSchema,
  effectiveAt: IsoDateTimeSchema,
  auditEventId: z.string().min(1),
  // 允许时返回生效对象；拒绝时为 null
  grant: EntitlementGrantSchema.nullable(),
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
    role: z.union([AdminRoleSchema, z.literal('ANON')]),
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

export const AuditExportRequestSchema = z.object({
  query: AuditQuerySchema,
  purpose: z.string().min(1),
  actor: CurrentUserSchema,
  role: AdminRoleSchema,
});

export const AuditExportResponseSchema = z.object({
  filename: z.string().min(1),
  csv: z.string(),
  rowCount: z.number().int().nonnegative(),
  traceId: z.string().min(1),
});

/** 未认证访问留痕：服务端在 401 分支写入，action 固定为 auth.guard */
export const AuditEventWriteSchema = z.object({
  action: z.literal('auth.guard'),
  result: z.literal('deny'),
  route: z.string().min(1),
});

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

export const DingTalkSnapshotSchema = z.object({
  org: OrgSummarySchema,
  departments: z.array(DepartmentNodeSchema),
  members: z.array(MemberSchema),
  syncedAt: IsoDateTimeSchema,
});

/* ------------------------------ 8 个接口 ------------------------------ */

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
    request: z.object({ status: EntitlementRequestStatusSchema.optional() }),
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
    errorCodes: ['UNAUTHENTICATED', 'SCOPE_DENIED'],
  },
  {
    id: 'auditExport',
    method: 'GET',
    path: '/admin/audit/export',
    request: AuditExportRequestSchema,
    response: AuditExportResponseSchema,
    errorCodes: ['SCOPE_DENIED'],
  },
  {
    id: 'auditEventWrite',
    method: 'POST',
    path: '/admin/audit/events',
    request: AuditEventWriteSchema,
    response: z.object({ ok: z.boolean() }),
    errorCodes: ['UNAUTHENTICATED'],
  },
  {
    id: 'dingtalkSnapshot',
    method: 'GET',
    path: '/admin/dingtalk/snapshot',
    request: z.object({}),
    response: DingTalkSnapshotSchema,
    errorCodes: ['SCOPE_DENIED', 'SERVICE_BUSY'],
  },
]);
