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
  DepartmentNode,
  EntitlementDecisionInput,
  EntitlementDecisionResult,
  EntitlementRequest,
  Member,
  MemberQuery,
  Paged,
  PackageQuery,
  PackageSummary,
  Session,
  TemplateItem,
} from '../types';
import { DependencyRegistry, MockDingTalkDirectory } from '../registry';
import { CURRENT_USER, ENTITLEMENT_REQUESTS, MEMBERS, SESSION } from './fixtures/people';
import { PLUGINS, SKILLS } from './fixtures/packages';
import { TEMPLATES } from './fixtures/templates';
import { AUDIT_CHAIN_HEAD, buildAuditEvents, pseudoHash } from './fixtures/audit';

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

export class MockAdminApi implements AdminApi {
  private members: Member[] = clone(MEMBERS);
  private requests: EntitlementRequest[] = clone(ENTITLEMENT_REQUESTS);
  private plugins: PackageSummary[] = clone(PLUGINS);
  private skills: PackageSummary[] = clone(SKILLS);
  private templates: TemplateItem[] = clone(TEMPLATES);
  private audit: AuditEvent[] = buildAuditEvents();
  private auditHead: string = AUDIT_CHAIN_HEAD;
  private readonly failedOnce = new Set<string>();
  private traceSequence = 1;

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

  public async decideEntitlement(
    input: EntitlementDecisionInput,
  ): Promise<EntitlementDecisionResult> {
    const request = this.requests.find((item) => item.requestId === input.requestId);
    if (!request) {
      throw new MockApiError('NOT_FOUND', '申请不存在或已被处理。', 404, this.nextTraceId());
    }
    if (request.applicant.userId === input.actorId) {
      throw new MockApiError(
        'APPROVAL_SELF_DENIED',
        '审批不可自审：申请人不能审批自己的申请。',
        403,
        this.nextTraceId(),
      );
    }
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
    const actorRole = CURRENT_USER.roles[0] ?? 'ADM-ORG';
    const eventId = `AUD-${Date.now()}`;
    const traceId = this.nextTraceId();
    const prevHash = this.auditHead;
    const hash = pseudoHash(
      `${prevHash}|${eventId}|${effectiveAt}|entitlement.decision|${input.decision}`,
    );
    const event: AuditEvent = {
      eventId,
      at: effectiveAt,
      actor: { id: input.actorId, name: input.actorName, role: actorRole },
      orgId: 'org-huayuan',
      action: 'entitlement.decision',
      actionLabel: '许可审批',
      targetType: 'entitlement',
      targetId: request.requestId,
      targetLabel: `${request.applicant.name} / ${request.resourceLabel}`,
      result: input.decision === 'allow' ? 'allow' : 'deny',
      detail: `${input.decision === 'allow' ? '同意' : '拒绝'}；理由：${input.reason}`,
      traceId,
      prevHash,
      hash,
    };
    this.audit = [event, ...this.audit];
    this.auditHead = hash;

    return {
      requestId: input.requestId,
      status: input.decision === 'allow' ? 'approved' : 'denied',
      effectiveAt,
      auditEventId: eventId,
    };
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
    const limit = query.limit ?? 20;
    const filtered = this.audit.filter((event) => {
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
    return {
      items: paged.items,
      nextCursor: paged.nextCursor,
      chainValid: true,
      snapshotAt: nowIso(),
    };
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

    // 导出本身必须留痕
    const eventId = `AUD-${Date.now()}-EXPORT`;
    const prevHash = this.auditHead;
    const hash = pseudoHash(`${prevHash}|${eventId}|${exportedAt}|audit.export|allow`);
    const event: AuditEvent = {
      eventId,
      at: exportedAt,
      actor: { id: input.actor.userId, name: input.actor.name, role: input.role },
      orgId: 'org-huayuan',
      action: 'audit.export',
      actionLabel: '审计导出',
      targetType: 'audit',
      targetId: filename,
      targetLabel: `审计日志（${page.items.length} 条）`,
      result: 'allow',
      detail: `用途：${input.purpose}；水印四要素+traceId 已写入首行。`,
      traceId,
      prevHash,
      hash,
    };
    this.audit = [event, ...this.audit];
    this.auditHead = hash;

    return { filename, csv, rowCount: page.items.length, traceId };
  }

  private nextTraceId(): string {
    this.traceSequence += 1;
    return `tr-mock-${String(this.traceSequence).padStart(4, '0')}`;
  }
}
