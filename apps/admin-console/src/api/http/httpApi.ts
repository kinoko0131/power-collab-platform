/**
 * 真实后端适配器。
 * 端点路径统一来自 `endpoints.ts`（与 packages/contracts 的 ADMIN_ENDPOINTS 逐条对照），
 * 不再有任何「契约外偷偷调用」的字面量路径。
 * 作者：Sam（@sam）
 */
import type {
  AdminApi,
  ApiErrorShape,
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
import {
  ADMIN_PATHS,
  decisionPath,
  memberRolesPath,
  packageDisablePath,
  updateChannelPath,
  yankReleasePath,
} from './endpoints';

export class HttpApiError extends Error implements ApiErrorShape {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly traceId: string;

  public constructor(code: string, message: string, httpStatus: number, traceId: string) {
    super(message);
    this.name = 'HttpApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.traceId = traceId;
  }
}

/**
 * 审批是写操作：服务端违约的「成功体」必须进明确失败状态，不能被 UI 当作已批准。
 * 不引入运行期 zod（后台前端产物体积约束，见 ADR-033），只校验与决策直接相关的字段；
 * 服务端已由 EntitlementDecisionResponseSchema.parse 保证发出的是合法回执，此处是消费侧兜底。
 */
function assertDecisionResult(value: unknown): EntitlementDecisionResult {
  if (typeof value !== 'object' || value === null) {
    throw new HttpApiError('INVALID_DECISION_RESPONSE', '审批回执不是对象', 200, 'unknown');
  }
  const body = value as Partial<EntitlementDecisionResult>;
  if (
    typeof body.requestId !== 'string' ||
    typeof body.effectiveAt !== 'string' ||
    typeof body.auditEventId !== 'string' ||
    (body.status !== 'approved' && body.status !== 'denied')
  ) {
    throw new HttpApiError('INVALID_DECISION_RESPONSE', '审批回执缺少必填字段', 200, 'unknown');
  }
  const grant = body.grant;
  if (body.status === 'approved') {
    if (
      grant === null ||
      grant === undefined ||
      grant.effect !== 'allow' ||
      typeof grant.scope?.orgId !== 'string' ||
      !Array.isArray(grant.scope.deptIds)
    ) {
      throw new HttpApiError(
        'INVALID_DECISION_RESPONSE',
        '批准回执缺少合法生效对象',
        200,
        'unknown',
      );
    }
  } else if (grant !== null) {
    throw new HttpApiError('INVALID_DECISION_RESPONSE', '拒绝回执不得携带生效对象', 200, 'unknown');
  }
  return body as EntitlementDecisionResult;
}

type QueryValue = string | number | undefined;

function buildQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export class HttpAdminApi implements AdminApi {
  public constructor(private readonly baseUrl: string) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
    if (!response.ok) {
      let shape: Partial<ApiErrorShape> = {};
      try {
        shape = (await response.json()) as Partial<ApiErrorShape>;
      } catch {
        shape = {};
      }
      throw new HttpApiError(
        shape.code ?? `HTTP_${response.status}`,
        shape.message ?? `请求失败：HTTP ${response.status}`,
        response.status,
        shape.traceId ?? response.headers.get('x-trace-id') ?? 'unknown',
      );
    }
    return (await response.json()) as T;
  }

  public getSession(): Promise<Session> {
    return this.request<Session>(ADMIN_PATHS.session);
  }

  public getDepartments(): Promise<DepartmentNode[]> {
    return this.request<DepartmentNode[]>(ADMIN_PATHS.departments);
  }

  public listMembers(query: MemberQuery): Promise<Paged<Member>> {
    return this.request<Paged<Member>>(
      `${ADMIN_PATHS.members}${buildQuery({
        q: query.q,
        deptId: query.deptId,
        role: query.role,
        status: query.status,
        cursor: query.cursor,
        limit: query.limit,
      })}`,
    );
  }

  /** status 过滤不下发到服务端：与 Mock 保持一致，由页面按状态筛选 */
  public listEntitlementRequests(): Promise<EntitlementRequest[]> {
    return this.request<EntitlementRequest[]>(ADMIN_PATHS.entitlementRequests);
  }

  listGrants(): Promise<EntitlementGrant[]> {
    return this.request<EntitlementGrant[]>(ADMIN_PATHS.entitlementGrants);
  }

  /** 真实后端：未认证请求通常由服务端在 401 处留痕；此调用失败不阻断登录跳转 */
  async logAuthEvent(input: AuthDeniedInput): Promise<void> {
    await this.request<{ ok: boolean }>(ADMIN_PATHS.auditEventWrite, {
      method: 'POST',
      body: JSON.stringify({ action: 'auth.guard', result: 'deny', route: input.route }),
    });
  }

  public async decideEntitlement(
    input: EntitlementDecisionInput,
  ): Promise<EntitlementDecisionResult> {
    const raw = await this.request<unknown>(decisionPath(input.requestId), {
      method: 'POST',
      // 契约为准：请求体必须带 requestId + actorId/actorName，服务端会用会话身份复核
      body: JSON.stringify({
        requestId: input.requestId,
        decision: input.decision,
        reason: input.reason,
        actorId: input.actorId,
        actorName: input.actorName,
      }),
    });
    return assertDecisionResult(raw);
  }

  public listPackages(query: PackageQuery): Promise<Paged<PackageSummary>> {
    return this.request<Paged<PackageSummary>>(
      `${ADMIN_PATHS.packages}${buildQuery({
        type: query.type,
        q: query.q,
        status: query.status,
        category: query.category,
        cursor: query.cursor,
        limit: query.limit,
      })}`,
    );
  }

  public listTemplates(query?: { q?: string; category?: string }): Promise<TemplateItem[]> {
    return this.request<TemplateItem[]>(
      `${ADMIN_PATHS.templates}${buildQuery({ q: query?.q, category: query?.category })}`,
    );
  }

  public listAudit(query: AuditQuery): Promise<AuditPage> {
    return this.request<AuditPage>(
      `${ADMIN_PATHS.auditList}${buildQuery({
        from: query.from,
        to: query.to,
        actorId: query.actorId,
        action: query.action,
        result: query.result,
        cursor: query.cursor,
        limit: query.limit,
      })}`,
    );
  }

  public exportAudit(input: AuditExportInput): Promise<AuditExportResult> {
    // 契约为准：GET + 查询参数。导出人身份不随请求上送，服务端从会话取，防止自报身份提权；
    // role 必须与查询串一并上送，服务端会校验该角色确实属于当前会话。
    return this.request<AuditExportResult>(
      `${ADMIN_PATHS.auditExport}${buildQuery({
        purpose: input.purpose,
        role: input.role,
        from: input.query.from,
        to: input.query.to,
        actorId: input.query.actorId,
        action: input.query.action,
        result: input.query.result,
        cursor: input.query.cursor,
        limit: input.query.limit,
      })}`,
    );
  }

  public listUpdateChannels(): Promise<UpdateChannel[]> {
    return this.request<UpdateChannel[]>(ADMIN_PATHS.updateChannels);
  }

  public createUpdateChannel(input: UpdateChannelCreateInput): Promise<UpdateChannel> {
    return this.request<UpdateChannel>(ADMIN_PATHS.updateChannels, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public updateUpdateChannel(channelId: string, patch: UpdateChannelPatch): Promise<UpdateChannel> {
    return this.request<UpdateChannel>(updateChannelPath(channelId), {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  }

  public listUpdateReleases(channelId?: string): Promise<UpdateRelease[]> {
    return this.request<UpdateRelease[]>(
      `${ADMIN_PATHS.updateReleases}${buildQuery({ channelId })}`,
    );
  }

  public publishUpdateRelease(input: UpdateReleasePublishInput): Promise<UpdateRelease> {
    return this.request<UpdateRelease>(ADMIN_PATHS.updateReleases, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public yankUpdateRelease(releaseId: string, reason: string): Promise<UpdateRelease> {
    return this.request<UpdateRelease>(yankReleasePath(releaseId), {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  /* ---------------- E6 写路径（端点已登记进 ADMIN_ENDPOINTS，见 endpoints.test.ts 对照） ---------------- */

  public createMember(input: MemberCreateInput): Promise<Member> {
    return this.request<Member>(ADMIN_PATHS.members, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public assignMemberRoles(
    userId: string,
    input: { roles: RoleId[]; reason: string },
  ): Promise<Member> {
    return this.request<Member>(memberRolesPath(userId), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public createPackage(input: PackageCreateInput): Promise<PackageSummary> {
    return this.request<PackageSummary>(ADMIN_PATHS.packages, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public disablePackage(packageId: string): Promise<PackageSummary> {
    return this.request<PackageSummary>(packageDisablePath(packageId), { method: 'POST' });
  }

  public addAuditNote(note: string): Promise<{ ok: boolean; eventId: string }> {
    return this.request<{ ok: boolean; eventId: string }>(ADMIN_PATHS.auditNote, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
  }
}
