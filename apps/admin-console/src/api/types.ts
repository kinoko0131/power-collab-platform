/**
 * 管理后台领域类型。
 * 字段命名对齐 docs/spec/25（市场包、审计事件）、docs/spec/26（模板元数据）、
 * docs/spec/45（组织/成员/许可/RBAC）。后台扩展字段单独标注 adminOnly，避免与对外契约混淆。
 * 作者：Sam（@sam）
 */

export type RoleId =
  | 'ADM-SUPER'
  | 'ADM-ORG'
  | 'ADM-DEPT'
  | 'ADM-TPL'
  | 'ADM-REV'
  | 'ADM-AUD'
  | 'ADM-USER';

export type ResourceId =
  | 'org'
  | 'dept'
  | 'member'
  | 'role'
  | 'entitlement'
  | 'endpoint'
  | 'package'
  | 'review'
  | 'rollout'
  | 'template'
  | 'policy'
  | 'audit'
  | 'report'
  | 'dashboard';

export type PermissionLevel = 'F' | 'W' | 'R' | 'C' | '-';

export type AdminAction = 'read' | 'write' | 'approve' | 'delete' | 'export';

export interface RoleDef {
  id: RoleId;
  name: string;
  duty: string;
}

export interface ResourceDef {
  id: ResourceId;
  index: number;
  name: string;
  code: string;
}

export interface MatrixCell {
  role: RoleId;
  resource: ResourceId;
  level: PermissionLevel;
  /** 管理范围说明，如「本组织」「本部门子树」 */
  scope: string | null;
}

export interface PermissionMatrix {
  roles: RoleDef[];
  resources: ResourceDef[];
  cells: MatrixCell[];
}

export interface DecisionCheck {
  allowed: boolean;
  /** 命中的角色；多角色取并集后可能为多个 */
  viaRoles: RoleId[];
  level: PermissionLevel | null;
  reasonCode:
    | 'OK'
    | 'RBAC_DENIED'
    | 'SCOPE_DENIED'
    | 'APPROVAL_SELF_DENIED'
    | 'ROLE_ESCALATION_DENIED'
    | 'CONFIRM_REQUIRED';
  reasonText: string;
}

export interface CurrentUser {
  userId: string;
  personId: string;
  name: string;
  title: string;
  primaryDeptId: string;
  primaryDeptName: string;
  deptIds: string[];
  roles: RoleId[];
}

export interface OrgSummary {
  orgId: string;
  name: string;
  status: 'active' | 'suspended';
  includeChildren: boolean;
  syncedAt: string;
  syncDelaySeconds: number;
}

export interface LicenseItem {
  resourceType: string;
  resourceId: string;
  label: string;
  effect: 'allow' | 'deny';
  reason: string | null;
}

export interface Session {
  user: CurrentUser;
  org: OrgSummary;
  /** 企业内部只做布尔许可，不做额度/余额 */
  licenses: LicenseItem[];
  loginAt: string;
}

export interface DepartmentNode {
  deptId: string;
  name: string;
  parentId: string | null;
  path: string[];
  order: number;
  memberCount: number;
  children: DepartmentNode[];
}

export type MemberStatus = 'active' | 'disabled' | 'left';

export interface Member {
  userId: string;
  personId: string;
  name: string;
  primaryDeptId: string;
  primaryDeptName: string;
  deptIds: string[];
  deptNames: string[];
  title: string;
  status: MemberStatus;
  roles: RoleId[];
  joinedAt: string;
  lastSyncedAt: string;
  entitlements: LicenseItem[];
}

export interface MemberQuery {
  q?: string;
  deptId?: string;
  role?: RoleId;
  status?: MemberStatus;
  cursor?: string;
  limit?: number;
}

export interface Paged<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

export type EntitlementRequestStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface EntitlementRequest {
  requestId: string;
  applicant: {
    userId: string;
    name: string;
    deptId: string;
    deptName: string;
  };
  resourceType: string;
  resourceId: string;
  resourceLabel: string;
  reason: string;
  submittedAt: string;
  slaDueAt: string;
  status: EntitlementRequestStatus;
  requiredRole: RoleId;
  /** 自审冲突等前置阻断原因 */
  blockReason: string | null;
  /** mock 场景：首次审批模拟服务端 503，用于验证乐观回滚 */
  simulateFirstFailure: boolean;
}

export interface EntitlementDecisionInput {
  requestId: string;
  decision: 'allow' | 'deny';
  reason: string;
  actorId: string;
  actorName: string;
}

/** 审批通过后的生效对象：可查询、可核对，避免「只改状态、无生效记录」 */
export interface EntitlementGrant {
  grantId: string;
  requestId: string;
  userId: string;
  userName: string;
  resourceType: string;
  resourceId: string;
  resourceLabel: string;
  effect: 'allow';
  scope: {
    orgId: string;
    deptIds: string[];
  };
  grantedAt: string;
  expiresAt: string;
  grantedBy: string;
}

export interface EntitlementDecisionResult {
  requestId: string;
  status: EntitlementRequestStatus;
  effectiveAt: string;
  auditEventId: string;
  /** 允许时返回生效对象；拒绝时为 null */
  grant: EntitlementGrant | null;
}

/** 未认证访问被路由守卫拦截时写入审计的入参 */
export interface AuthDeniedInput {
  route: string;
  at?: string;
}

export type PackageType = 'plugin' | 'skill';
export type PackageStatus = 'published' | 'deprecated' | 'yanked' | 'revoked';
export type Classification = 'public' | 'internal' | 'secret' | 'confidential';
export type SignatureStatus = 'verified' | 'unsigned' | 'invalid';
export type VisibilityScope = 'org' | 'dept' | 'user';

export interface LocalizedText {
  'zh-CN': string;
  'en-US'?: string;
}

export interface PackageSummary {
  packageId: string;
  type: PackageType;
  displayName: LocalizedText;
  summary: LocalizedText;
  latestVersion: string;
  publisher: {
    id: string;
    name: string;
    verified: boolean;
  };
  classification: Classification;
  downloads: number;
  rating: number;
  updatedAt: string;
  status: PackageStatus;
  tags: string[];
  compatible: boolean;
  category: string;
  /** 后台扩展：签名状态来自 /attestation */
  signature: {
    status: SignatureStatus;
    keyId: string;
  };
  /** 后台扩展：可见范围来自有效策略/密级取交集 */
  visibility: {
    scope: VisibilityScope;
    deptIds: string[];
    roles: RoleId[];
  };
  /** Skill 专属来源，插件为 null */
  source: 'internal' | 'external' | 'official' | null;
}

export interface PackageQuery {
  type: PackageType;
  q?: string;
  status?: PackageStatus;
  category?: string;
  cursor?: string;
  limit?: number;
}

export interface TemplateItem {
  templateId: string;
  title: LocalizedText;
  summary: LocalizedText;
  categoryPath: {
    primary: string;
    secondary: string[];
  };
  classification: 'L1' | 'L2' | 'L3' | 'L4';
  version: string;
  status: 'draft' | 'pending_review' | 'published' | 'expired' | 'revoked';
  owner: {
    deptId: string;
    deptName: string;
    userId: string;
    name: string;
  };
  deptScope: string[];
  updatedAt: string;
  previewLines: string[];
}

export interface AuditEvent {
  eventId: string;
  at: string;
  actor: {
    id: string;
    name: string;
    /** ANON 仅用于未认证访问被拦截的审计留痕，不代表任何后台角色 */
    role: RoleId | 'ANON';
  };
  orgId: string;
  action: string;
  actionLabel: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  result: 'allow' | 'deny';
  detail: string;
  traceId: string;
  prevHash: string;
  hash: string;
}

/** mock 种子记录：哈希由 buildAuditChain 计算，种子本身不携带 hash */
export interface AuditSeedRecord {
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

export interface AuditChainVerification {
  valid: boolean;
  /** 首个断链事件的 eventId；正常链为 null */
  brokenAt: string | null;
  checked: number;
}

export interface AuditQuery {
  from?: string;
  to?: string;
  actorId?: string;
  action?: string;
  result?: 'allow' | 'deny';
  cursor?: string;
  limit?: number;
}

export interface AuditPage {
  items: AuditEvent[];
  nextCursor: string | null;
  chainValid: boolean;
  /** 校验失败时首个断链事件 ID，便于定位被篡改记录 */
  chainBrokenAt?: string | null;
  snapshotAt: string;
}

export interface AuditExportInput {
  query: AuditQuery;
  purpose: string;
  actor: CurrentUser;
  role: RoleId;
}

export interface AuditExportResult {
  filename: string;
  csv: string;
  rowCount: number;
  traceId: string;
}

export type UpdateChannelName = 'stable' | 'beta' | 'hotfix';

export interface UpdateChannel {
  channelId: string;
  platform: 'darwin' | 'win32' | 'linux';
  arch: 'arm64' | 'x64';
  name: UpdateChannelName;
  currentVersion: string | null;
  rolloutPercent: number;
  required: boolean;
  enabled: boolean;
  updatedAt: string;
}

export interface UpdateRelease {
  releaseId: string;
  channelId: string;
  platform: UpdateChannel['platform'];
  arch: UpdateChannel['arch'];
  channel: UpdateChannelName;
  version: string;
  build: number;
  sequence: number;
  artifactUrl: string;
  sha256: string;
  sizeBytes: number;
  keyId: string;
  signature: string;
  notes: string;
  minimumVersion: string;
  publishedBy: string;
  publishedByName: string;
  publishedAt: string;
  yankedAt: string | null;
}

export interface UpdateChannelCreateInput {
  platform: UpdateChannel['platform'];
  arch: UpdateChannel['arch'];
  name: UpdateChannelName;
  rolloutPercent?: number;
  required?: boolean;
  enabled?: boolean;
}

export interface UpdateChannelPatch {
  rolloutPercent?: number;
  required?: boolean;
  enabled?: boolean;
}

export interface UpdateReleasePublishInput {
  channelId: string;
  version: string;
  build: number;
  /** 参与签名；必须与签名载荷一致，服务端不改写 */
  sequence: number;
  artifactUrl: string;
  sha256: string;
  sizeBytes: number;
  keyId: string;
  signature: string;
  notes?: string;
  minimumVersion: string;
}

/** 真实后端 / mock 必须实现的同一接口；页面只依赖此接口。 */
export interface AdminApi {
  getSession(): Promise<Session>;
  getDepartments(): Promise<DepartmentNode[]>;
  listMembers(query: MemberQuery): Promise<Paged<Member>>;
  listEntitlementRequests(): Promise<EntitlementRequest[]>;
  /** 已生效许可实例：审批通过后可核验 grantId / scope / expiresAt */
  listGrants(): Promise<EntitlementGrant[]>;
  decideEntitlement(input: EntitlementDecisionInput): Promise<EntitlementDecisionResult>;
  /** 未认证访问的审计留痕（真实后端缺会话时由服务端记录） */
  logAuthEvent(input: AuthDeniedInput): Promise<void>;
  listPackages(query: PackageQuery): Promise<Paged<PackageSummary>>;
  listTemplates(query?: { q?: string; category?: string }): Promise<TemplateItem[]>;
  listAudit(query: AuditQuery): Promise<AuditPage>;
  exportAudit(input: AuditExportInput): Promise<AuditExportResult>;
  listUpdateChannels(): Promise<UpdateChannel[]>;
  createUpdateChannel(input: UpdateChannelCreateInput): Promise<UpdateChannel>;
  updateUpdateChannel(channelId: string, patch: UpdateChannelPatch): Promise<UpdateChannel>;
  listUpdateReleases(channelId?: string): Promise<UpdateRelease[]>;
  publishUpdateRelease(input: UpdateReleasePublishInput): Promise<UpdateRelease>;
  yankUpdateRelease(releaseId: string, reason: string): Promise<UpdateRelease>;
  /** E6 写路径：人员页新建成员（服务端 Zod 校验 + 审计留行） */
  createMember(input: MemberCreateInput): Promise<Member>;
  /** E6 写路径：成员角色调整（服务端做越级/范围/自我变更三重守卫） */
  assignMemberRoles(userId: string, input: { roles: RoleId[]; reason: string }): Promise<Member>;
  /** E6 写路径：市场页上架包 */
  createPackage(input: PackageCreateInput): Promise<PackageSummary>;
  /** E6 写路径：市场页下架包（status → deprecated） */
  disablePackage(packageId: string): Promise<PackageSummary>;
  /** E6 写路径：审计页人工批注，落同一条哈希链（替代已删除的 Mock 篡改演示） */
  addAuditNote(note: string): Promise<{ ok: boolean; eventId: string }>;
}

export interface MemberCreateInput {
  userId: string;
  name: string;
  title?: string;
  deptId: string;
}

export interface PackageCreateInput {
  packageId: string;
  type: 'plugin' | 'skill';
  displayNameZh: string;
  summaryZh: string;
  latestVersion: string;
  category: string;
}

export interface ApiErrorShape {
  code: string;
  message: string;
  httpStatus: number;
  traceId: string;
}
