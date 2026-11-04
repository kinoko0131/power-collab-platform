/**
 * Mock 数据层：内存态可写，用于认证/后端联调前的完整交互验证。
 * 返回形状与真实 HTTP 适配器一致；页面不得绕过 AdminApi 直接读 fixture。
 * 作者：Sam（@sam）
 */
import type {
  AdminApi,
  ApiErrorShape,
  AuditEvent,
  AuditExportInput,
  AuditExportResult,
  AuditPage,
  AuditQuery,
  AuthDeniedInput,
  DepartmentNode,
  EntitlementDecisionInput,
  EntitlementDecisionResult,
  EntitlementGrant,
  EntitlementRequest,
  Member,
  MemberCreateInput,
  MemberQuery,
  Paged,
  PackageCreateInput,
  PackageQuery,
  PackageSummary,
  RoleId,
  Session,
  TemplateItem,
  UpdateChannel,
  UpdateChannelCreateInput,
  UpdateChannelPatch,
  UpdateRelease,
  UpdateReleasePublishInput,
} from '../types';
import { DependencyRegistry } from '../registry';
import { MockDingTalkDirectory } from './dingtalk';
import { CURRENT_USER, ENTITLEMENT_REQUESTS, MEMBERS, ORG, SESSION } from '../fixtures/people';
import { PLUGINS, SKILLS } from '../fixtures/packages';
import { TEMPLATES } from '../fixtures/templates';
import { AUDIT_SEEDS } from '../fixtures/audit';
import { buildAuditChain, chainHash, verifyAuditChain } from '../auditChain';

export class MockApiError extends Error implements ApiErrorShape {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly traceId: string;

  public constructor(code: string, message: string, httpStatus: number, traceId: string) {
    super(message);
    this.name = 'MockApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.traceId = traceId;
  }
}

/** 生成真正的东八区 ISO 时间（带 +08:00 偏移），避免直接替换 Z 造成的时区错位 */
function nowIso(): string {
  const now = new Date();
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return `${shifted.toISOString().slice(0, 19)}+08:00`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function includesText(haystack: string, needle: string): boolean {
  return haystack.toLocaleLowerCase('zh-CN').includes(needle.toLocaleLowerCase('zh-CN'));
}

function paginate<T>(items: T[], cursor: string | undefined, limit: number): Paged<T> {
  const offset = cursor ? Number.parseInt(cursor, 10) : 0;
  const safeOffset = Number.isFinite(offset) && offset > 0 ? offset : 0;
  const page = items.slice(safeOffset, safeOffset + limit);
  const next = safeOffset + limit < items.length ? String(safeOffset + limit) : null;
  return { items: page, nextCursor: next, total: items.length };
}

function csvCell(value: string | number): string {
  const text = String(value).replace(/"/g, '""');
  return `"${text}"`;
}

function formatChinaTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 许可有效期（天）；企业内部只做允许/禁止，不做额度 */
const GRANT_DAYS = 180;

function addDaysIso(iso: string, days: number): string {
  const base = new Date(iso);
  const shifted = new Date(base.getTime() + days * 24 * 60 * 60 * 1000 + 8 * 60 * 60 * 1000);
  return `${shifted.toISOString().slice(0, 19)}+08:00`;
}

export class MockAdminApi implements AdminApi {
  private members: Member[] = clone(MEMBERS);
  private requests: EntitlementRequest[] = clone(ENTITLEMENT_REQUESTS);
  private plugins: PackageSummary[] = clone(PLUGINS);
  private skills: PackageSummary[] = clone(SKILLS);
  private templates: TemplateItem[] = clone(TEMPLATES);
  /** 审计按时间正序保存在内存中，链校验必须基于正序 */
  private auditAscending: AuditEvent[] = [];
  private auditReady: Promise<void> | null = null;
  private grants: EntitlementGrant[] = [];
  private updateChannels: UpdateChannel[] = [
    {
      channelId: 'chan-mac-arm64-stable',
      platform: 'darwin',
      arch: 'arm64',
      name: 'stable',
      currentVersion: null,
      rolloutPercent: 100,
      required: false,
      enabled: true,
      updatedAt: nowIso(),
    },
    {
      channelId: 'chan-mac-arm64-beta',
      platform: 'darwin',
      arch: 'arm64',
      name: 'beta',
      currentVersion: null,
      rolloutPercent: 20,
      required: false,
      enabled: true,
      updatedAt: nowIso(),
    },
  ];
  private updateReleases: UpdateRelease[] = [];
  private readonly failedOnce = new Set<string>();
  private traceSequence = 1;
  private sequence = 1;

  public constructor() {
    if (!DependencyRegistry.has('dingtalk.directory')) {
      DependencyRegistry.register('dingtalk.directory', new MockDingTalkDirectory());
    }
  }

  public async getSession(): Promise<Session> {
    return clone(SESSION);
  }

  public async getDepartments(): Promise<DepartmentNode[]> {
    const directory = DependencyRegistry.resolve<MockDingTalkDirectory>('dingtalk.directory');
    const snapshot = await directory.pullDirectory();
    return snapshot.departments;
  }

  public async listMembers(query: MemberQuery): Promise<Paged<Member>> {
    const limit = query.limit ?? 20;
    const filtered = this.members.filter((member) => {
      if (query.deptId && !member.deptIds.includes(query.deptId)) return false;
      if (query.role && !member.roles.includes(query.role)) return false;
      if (query.status && member.status !== query.status) return false;
      if (query.q) {
        const text = `${member.name} ${member.title} ${member.primaryDeptName} ${member.userId} ${member.personId}`;
        if (!includesText(text, query.q)) return false;
      }
      return true;
    });
    return paginate(clone(filtered), query.cursor, limit);
  }

  public async listEntitlementRequests(): Promise<EntitlementRequest[]> {
    return clone(this.requests).sort((a, b) => (a.submittedAt < b.submittedAt ? -1 : 1));
  }

  public async listGrants(): Promise<EntitlementGrant[]> {
    return clone(this.grants).sort((a, b) => (a.grantedAt < b.grantedAt ? 1 : -1));
  }

  public async decideEntitlement(
    input: EntitlementDecisionInput,
  ): Promise<EntitlementDecisionResult> {
    await this.ensureAudit();
    const request = this.requests.find((item) => item.requestId === input.requestId);
    if (!request) {
      throw new MockApiError('NOT_FOUND', '申请不存在或已被处理。', 404, this.nextTraceId());
    }
    // 服务端（适配器层）强制理由校验，不能只依赖 UI 弹窗
    const reason = input.reason.trim();
    if (reason.length < 5) {
      throw new MockApiError(
        'REASON_REQUIRED',
        '审批理由至少 5 个字，未填写不予受理。',
        400,
        this.nextTraceId(),
      );
    }
    if (request.applicant.userId === input.actorId) {
      throw new MockApiError(
        'APPROVAL_SELF_DENIED',
        '审批不可自审：申请人不能审批自己的申请。',
        403,
        this.nextTraceId(),
      );
    }
    // 503 必须在任何写操作之前抛出，保证回滚后无脏写（状态/生效对象/审计均不变）
    if (request.simulateFirstFailure && !this.failedOnce.has(request.requestId)) {
      this.failedOnce.add(request.requestId);
      throw new MockApiError(
        'SERVICE_BUSY',
        '审批服务繁忙，本次操作已回滚，请重试（mock 故障演练）。',
        503,
        this.nextTraceId(),
      );
    }

    const effectiveAt = nowIso();
    request.status = input.decision === 'allow' ? 'approved' : 'denied';

    const grant: EntitlementGrant | null =
      input.decision === 'allow'
        ? {
            grantId: `GRT-${String(this.sequence++).padStart(4, '0')}`,
            requestId: request.requestId,
            userId: request.applicant.userId,
            userName: request.applicant.name,
            resourceType: request.resourceType,
            resourceId: request.resourceId,
            resourceLabel: request.resourceLabel,
            effect: 'allow',
            scope: { orgId: ORG.orgId, deptIds: [request.applicant.deptId] },
            grantedAt: effectiveAt,
            expiresAt: addDaysIso(effectiveAt, GRANT_DAYS),
            grantedBy: input.actorId,
          }
        : null;
    if (grant) this.grants = [grant, ...this.grants];

    const actorRole = CURRENT_USER.roles[0] ?? 'ADM-ORG';
    const eventId = `AUD-${Date.now()}-${this.sequence}`;
    const traceId = this.nextTraceId();
    const detail = grant
      ? `同意；理由：${reason}；生效对象 ${grant.grantId}，范围 org=${grant.scope.orgId}/dept=${grant.scope.deptIds.join(',')}，到期 ${grant.expiresAt}。`
      : `拒绝；理由：${reason}；未产生生效对象。`;
    await this.appendAudit({
      eventId,
      at: effectiveAt,
      actor: { id: input.actorId, name: input.actorName, role: actorRole },
      orgId: ORG.orgId,
      action: 'entitlement.decision',
      actionLabel: '许可审批',
      targetType: 'entitlement',
      targetId: request.requestId,
      targetLabel: `${request.applicant.name} / ${request.resourceLabel}`,
      result: input.decision === 'allow' ? 'allow' : 'deny',
      detail,
      traceId,
      prevHash: '',
      hash: '',
    });

    return {
      requestId: input.requestId,
      status: input.decision === 'allow' ? 'approved' : 'denied',
      effectiveAt,
      auditEventId: eventId,
      grant,
    };
  }

  /** 未认证访问留痕：不依赖会话，仅追加审计 */
  public async logAuthEvent(input: AuthDeniedInput): Promise<void> {
    await this.ensureAudit();
    const at = input.at ?? nowIso();
    await this.appendAudit({
      eventId: `AUD-${Date.now()}-${this.sequence++}-GUARD`,
      at,
      actor: { id: 'anonymous', name: '未认证访问', role: 'ANON' },
      orgId: ORG.orgId,
      action: 'auth.guard',
      actionLabel: '未认证访问拦截',
      targetType: 'route',
      targetId: input.route,
      targetLabel: input.route,
      result: 'deny',
      detail: `未认证访问 ${input.route}，已重定向登录页并留痕。`,
      traceId: this.nextTraceId(),
      prevHash: '',
      hash: '',
    });
  }

  public async listPackages(query: PackageQuery): Promise<Paged<PackageSummary>> {
    const limit = query.limit ?? 20;
    const source = query.type === 'plugin' ? this.plugins : this.skills;
    const filtered = source.filter((item) => {
      if (query.status && item.status !== query.status) return false;
      if (query.category && item.category !== query.category) return false;
      if (query.q) {
        const text = `${item.displayName['zh-CN']} ${item.packageId} ${item.publisher.name} ${item.tags.join(' ')}`;
        if (!includesText(text, query.q)) return false;
      }
      return true;
    });
    return paginate(clone(filtered), query.cursor, limit);
  }

  public async listTemplates(query?: { q?: string; category?: string }): Promise<TemplateItem[]> {
    const q = query?.q ?? '';
    const category = query?.category ?? '';
    return clone(
      this.templates.filter((item) => {
        if (category && item.categoryPath.primary !== category) return false;
        if (q) {
          const text = `${item.title['zh-CN']} ${item.summary['zh-CN']} ${item.templateId} ${item.owner.deptName}`;
          if (!includesText(text, q)) return false;
        }
        return true;
      }),
    );
  }

  public async listAudit(query: AuditQuery): Promise<AuditPage> {
    await this.ensureAudit();
    const limit = query.limit ?? 20;
    const descending = [...this.auditAscending].reverse();
    const filtered = descending.filter((event) => {
      const date = event.at.slice(0, 10);
      if (query.from && date < query.from) return false;
      if (query.to && date > query.to) return false;
      if (query.actorId && !includesText(`${event.actor.id} ${event.actor.name}`, query.actorId)) {
        return false;
      }
      if (query.action && event.action !== query.action) return false;
      if (query.result && event.result !== query.result) return false;
      return true;
    });
    const paged = paginate(clone(filtered), query.cursor, limit);
    // 每次都基于完整正序链重算，chainValid 不再是常量
    const verification = await verifyAuditChain(this.auditAscending);
    return {
      items: paged.items,
      nextCursor: paged.nextCursor,
      chainValid: verification.valid,
      chainBrokenAt: verification.brokenAt,
      snapshotAt: nowIso(),
    };
  }

  /**
   * E6 写路径的 Mock 镜像：与 httpApi 同名方法保持一致的形状与留痕语义，
   * 仅用于本地无后端联调；真实权限/校验以 admin-server 为准。
   */
  public async createMember(input: MemberCreateInput): Promise<Member> {
    if (this.members.some((member) => member.userId === input.userId)) {
      throw new MockApiError('INVALID_REQUEST', '该用户已存在于目录中。', 400, this.nextTraceId());
    }
    const departments = await this.getDepartments();
    const dept = departments.find((item) => item.deptId === input.deptId);
    if (!dept) {
      throw new MockApiError('NOT_FOUND', '部门不存在', 404, this.nextTraceId());
    }
    const at = nowIso();
    const member: Member = {
      userId: input.userId,
      personId: `ding-${input.userId}`,
      name: input.name,
      primaryDeptId: dept.deptId,
      primaryDeptName: dept.name,
      deptIds: [dept.deptId],
      deptNames: [dept.name],
      title: input.title ?? '',
      status: 'active',
      roles: [],
      joinedAt: at,
      lastSyncedAt: at,
      entitlements: [],
    };
    this.members.push(member);
    await this.writeAudit(
      'member.create',
      '成员建档',
      'member',
      member.userId,
      member.name,
      `新建成员 ${member.name}（${member.userId}），主部门 ${dept.name}。`,
    );
    return clone(member);
  }

  public async assignMemberRoles(
    userId: string,
    input: { roles: RoleId[]; reason: string },
  ): Promise<Member> {
    const member = this.members.find((item) => item.userId === userId);
    if (!member) {
      throw new MockApiError('NOT_FOUND', '成员不存在', 404, this.nextTraceId());
    }
    const reason = input.reason.trim();
    if (reason.length < 5) {
      throw new MockApiError('REASON_REQUIRED', '变更理由至少 5 个字。', 400, this.nextTraceId());
    }
    if (userId === CURRENT_USER.userId) {
      throw new MockApiError(
        'SCOPE_DENIED',
        '不能修改本人的后台角色（防自提权/自锁）。',
        403,
        this.nextTraceId(),
      );
    }
    const before = member.roles.join(',') || '（无）';
    member.roles = [...input.roles];
    member.lastSyncedAt = nowIso();
    await this.writeAudit(
      'member.roles.update',
      '角色调整',
      'member',
      userId,
      member.name,
      `角色 ${before} → ${member.roles.join(',') || '（无）'}；理由：${reason}`,
    );
    return clone(member);
  }

  public async createPackage(input: PackageCreateInput): Promise<PackageSummary> {
    const source = input.type === 'plugin' ? this.plugins : this.skills;
    if (source.some((item) => item.packageId === input.packageId)) {
      throw new MockApiError('INVALID_REQUEST', '包标识已存在。', 400, this.nextTraceId());
    }
    const summary: PackageSummary = {
      packageId: input.packageId,
      type: input.type,
      displayName: { 'zh-CN': input.displayNameZh },
      summary: { 'zh-CN': input.summaryZh },
      latestVersion: input.latestVersion,
      publisher: { id: CURRENT_USER.userId, name: CURRENT_USER.name, verified: true },
      classification: 'internal',
      downloads: 0,
      rating: 0,
      updatedAt: nowIso(),
      status: 'published',
      tags: [],
      compatible: true,
      category: input.category,
      signature: { status: 'unsigned', keyId: 'key-pending' },
      visibility: { scope: 'org', deptIds: [], roles: [] },
      source: input.type === 'plugin' ? null : 'internal',
    };
    source.push(summary);
    await this.writeAudit(
      'market.package.create',
      '包上架',
      'package',
      input.packageId,
      input.displayNameZh,
      `上架 ${input.type} 包 ${input.packageId}（${input.displayNameZh}）。`,
    );
    return clone(summary);
  }

  public async disablePackage(packageId: string): Promise<PackageSummary> {
    const target = [...this.plugins, ...this.skills].find((item) => item.packageId === packageId);
    if (!target) {
      throw new MockApiError('NOT_FOUND', '包不存在', 404, this.nextTraceId());
    }
    const before = target.status;
    target.status = 'deprecated';
    target.updatedAt = nowIso();
    await this.writeAudit(
      'market.package.disable',
      '包下架',
      'package',
      packageId,
      target.displayName['zh-CN'],
      `状态 ${before} → deprecated（下架）。`,
    );
    return clone(target);
  }

  /** 审计页人工批注：走与导出/审批同一条哈希链（替代已删除的篡改演示入口） */
  public async addAuditNote(note: string): Promise<{ ok: boolean; eventId: string }> {
    await this.ensureAudit();
    const trimmed = note.trim();
    if (trimmed.length < 5 || trimmed.length > 500) {
      throw new MockApiError('INVALID_REQUEST', '批注需为 5-500 字。', 400, this.nextTraceId());
    }
    return this.writeAudit('audit.note', '人工批注', 'audit', 'manual', '审计台账', trimmed);
  }

  /** 追加一条审计并返回事件 id（内部共用：所有写动作都必须留痕） */
  private async writeAudit(
    action: string,
    actionLabel: string,
    targetType: string,
    targetId: string,
    targetLabel: string,
    detail: string,
  ): Promise<{ ok: boolean; eventId: string }> {
    await this.ensureAudit();
    const eventId = `AUD-${Date.now()}-${this.sequence++}-${action.slice(0, 6).toUpperCase()}`;
    const traceId = this.nextTraceId();
    await this.appendAudit({
      eventId,
      at: nowIso(),
      actor: {
        id: CURRENT_USER.userId,
        name: CURRENT_USER.name,
        role: CURRENT_USER.roles[0] ?? 'ADM-ORG',
      },
      orgId: ORG.orgId,
      action,
      actionLabel,
      targetType,
      targetId,
      targetLabel,
      result: 'allow',
      detail,
      traceId,
      prevHash: '',
      hash: '',
    });
    return { ok: true, eventId };
  }

  public async exportAudit(input: AuditExportInput): Promise<AuditExportResult> {
    const query: AuditQuery = { ...input.query, limit: 1000 };
    const page = await this.listAudit(query);
    const traceId = this.nextTraceId();
    const exportedAt = nowIso();
    const header = [
      `# 导出人ID: ${input.actor.userId} | 角色: ${input.role} | 时间: ${exportedAt} | 用途声明: ${input.purpose} | traceId: ${traceId}`,
      [
        '事件ID',
        '时间',
        '操作人ID',
        '操作人',
        '角色',
        '动作',
        '对象类型',
        '对象ID',
        '结果',
        '详情',
        'traceId',
      ]
        .map(csvCell)
        .join(','),
    ];
    const rows = page.items.map((event) =>
      [
        event.eventId,
        formatChinaTime(event.at),
        event.actor.id,
        event.actor.name,
        event.actor.role,
        event.actionLabel,
        event.targetType,
        event.targetId,
        event.result,
        event.detail,
        event.traceId,
      ]
        .map(csvCell)
        .join(','),
    );
    // 每 100 行插入水印注释，降低整表搬运后的溯源难度
    const body: string[] = [];
    rows.forEach((row, index) => {
      if (index > 0 && index % 100 === 0) {
        body.push(`# 水印行 ${index / 100} | 导出人: ${input.actor.userId} | traceId: ${traceId}`);
      }
      body.push(row);
    });

    const filename = `audit-${exportedAt.slice(0, 10)}-${traceId}.csv`;
    const csv = `\uFEFF${[...header, ...body].join('\n')}\n`;

    // 导出本身必须留痕（动作名对齐 spec §7.3：admin.export）
    const eventId = `AUD-${Date.now()}-${this.sequence++}-EXPORT`;
    await this.appendAudit({
      eventId,
      at: exportedAt,
      actor: { id: input.actor.userId, name: input.actor.name, role: input.role },
      orgId: ORG.orgId,
      action: 'admin.export',
      actionLabel: '审计导出',
      targetType: 'audit',
      targetId: filename,
      targetLabel: `审计日志（${page.items.length} 条）`,
      result: 'allow',
      detail: `用途：${input.purpose}；水印四要素+traceId 已写入首行。`,
      traceId,
      prevHash: '',
      hash: '',
    });

    return { filename, csv, rowCount: page.items.length, traceId };
  }

  public async listUpdateChannels(): Promise<UpdateChannel[]> {
    return clone(this.updateChannels);
  }

  public async createUpdateChannel(input: UpdateChannelCreateInput): Promise<UpdateChannel> {
    if (
      this.updateChannels.some(
        (channel) =>
          channel.platform === input.platform &&
          channel.arch === input.arch &&
          channel.name === input.name,
      )
    ) {
      throw new MockApiError(
        'INVALID_REQUEST',
        '同平台/架构/通道名已存在',
        400,
        this.nextTraceId(),
      );
    }
    const channel: UpdateChannel = {
      channelId: `chan-mock-${this.sequence++}`,
      platform: input.platform,
      arch: input.arch,
      name: input.name,
      currentVersion: null,
      rolloutPercent: input.rolloutPercent ?? 100,
      required: input.required ?? false,
      enabled: input.enabled ?? true,
      updatedAt: nowIso(),
    };
    this.updateChannels.push(channel);
    return clone(channel);
  }

  public async updateUpdateChannel(
    channelId: string,
    patch: UpdateChannelPatch,
  ): Promise<UpdateChannel> {
    const channel = this.updateChannels.find((candidate) => candidate.channelId === channelId);
    if (!channel) throw new MockApiError('NOT_FOUND', '更新通道不存在', 404, this.nextTraceId());
    Object.assign(channel, patch, { updatedAt: nowIso() });
    return clone(channel);
  }

  public async listUpdateReleases(channelId?: string): Promise<UpdateRelease[]> {
    const items = channelId
      ? this.updateReleases.filter((release) => release.channelId === channelId)
      : this.updateReleases;
    return clone([...items].sort((a, b) => b.sequence - a.sequence));
  }

  public async publishUpdateRelease(input: UpdateReleasePublishInput): Promise<UpdateRelease> {
    const channel = this.updateChannels.find(
      (candidate) => candidate.channelId === input.channelId,
    );
    if (!channel) throw new MockApiError('NOT_FOUND', '更新通道不存在', 404, this.nextTraceId());
    if (
      this.updateReleases.some(
        (release) => release.channelId === input.channelId && release.sequence === input.sequence,
      )
    ) {
      throw new MockApiError('INVALID_REQUEST', '该通道的发布序号已存在', 400, this.nextTraceId());
    }
    const release: UpdateRelease = {
      releaseId: `rel-mock-${this.sequence++}`,
      channelId: channel.channelId,
      platform: channel.platform,
      arch: channel.arch,
      channel: channel.name,
      version: input.version,
      build: input.build,
      sequence: input.sequence,
      artifactUrl: input.artifactUrl,
      sha256: input.sha256,
      sizeBytes: input.sizeBytes,
      keyId: input.keyId,
      signature: input.signature,
      notes: input.notes ?? '',
      minimumVersion: input.minimumVersion,
      publishedBy: CURRENT_USER.userId,
      publishedByName: CURRENT_USER.name,
      publishedAt: nowIso(),
      yankedAt: null,
    };
    this.updateReleases.push(release);
    channel.currentVersion = release.version;
    channel.updatedAt = release.publishedAt;
    return clone(release);
  }

  public async yankUpdateRelease(releaseId: string): Promise<UpdateRelease> {
    const release = this.updateReleases.find((candidate) => candidate.releaseId === releaseId);
    if (!release) throw new MockApiError('NOT_FOUND', '发布记录不存在', 404, this.nextTraceId());
    release.yankedAt ??= nowIso();
    const channel = this.updateChannels.find(
      (candidate) => candidate.channelId === release.channelId,
    );
    if (channel) {
      const latest = this.updateReleases
        .filter((candidate) => candidate.channelId === release.channelId && !candidate.yankedAt)
        .sort((a, b) => b.sequence - a.sequence)[0];
      channel.currentVersion = latest?.version ?? null;
      channel.updatedAt = release.yankedAt;
    }
    return clone(release);
  }

  /** 首次使用时按正序构建初始链；后续追加事件沿用链头 */
  private ensureAudit(): Promise<void> {
    this.auditReady ??= buildAuditChain(AUDIT_SEEDS).then((chain) => {
      this.auditAscending = chain;
    });
    return this.auditReady;
  }

  /** 追加一条审计并计算真实链值（prevHash + canonical 记录的 SHA-256） */
  private async appendAudit(event: AuditEvent): Promise<void> {
    const prevHash = this.auditAscending.at(-1)?.hash ?? 'genesis';
    const hash = await chainHash(prevHash, event);
    this.auditAscending.push({ ...event, prevHash, hash });
  }

  private nextTraceId(): string {
    this.traceSequence += 1;
    return `tr-mock-${String(this.traceSequence).padStart(4, '0')}`;
  }
}
