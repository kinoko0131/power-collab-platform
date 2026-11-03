/**
 * 真实后端适配器骨架。
 * 接口路径严格优先采用 docs/spec/25（市场）、docs/spec/15 §6.6（/admin/audit）；
 * 成员、许可、导出接口在 spec 中尚未定稿，已在 reports/admin-console/contract-requests.md 登记。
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
  MemberQuery,
  Paged,
  PackageQuery,
  PackageSummary,
  Session,
  TemplateItem,
} from '../types';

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
    return this.request<Session>('/me');
  }

  public getDepartments(): Promise<DepartmentNode[]> {
    return this.request<DepartmentNode[]>('/admin/departments');
  }

  public listMembers(query: MemberQuery): Promise<Paged<Member>> {
    return this.request<Paged<Member>>(
      `/admin/members${buildQuery({
        q: query.q,
        deptId: query.deptId,
        role: query.role,
        status: query.status,
        cursor: query.cursor,
        limit: query.limit,
      })}`,
    );
  }

  public listEntitlementRequests(): Promise<EntitlementRequest[]> {
    return this.request<EntitlementRequest[]>('/admin/entitlements/requests?status=pending');
  }

  listGrants(): Promise<EntitlementGrant[]> {
    return this.request<EntitlementGrant[]>('/admin/entitlements/grants');
  }

  /** 真实后端：未认证请求通常由服务端在 401 处留痕；此调用失败不阻断登录跳转 */
  async logAuthEvent(input: AuthDeniedInput): Promise<void> {
    await this.request<{ ok: boolean }>('/admin/audit/events', {
      method: 'POST',
      body: JSON.stringify({ action: 'auth.guard', result: 'deny', route: input.route }),
    });
  }

  public decideEntitlement(input: EntitlementDecisionInput): Promise<EntitlementDecisionResult> {
    return this.request<EntitlementDecisionResult>(
      `/admin/entitlements/${encodeURIComponent(input.requestId)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify({ decision: input.decision, reason: input.reason }),
      },
    );
  }

  public listPackages(query: PackageQuery): Promise<Paged<PackageSummary>> {
    return this.request<Paged<PackageSummary>>(
      `/market/packages${buildQuery({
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
      `/templates${buildQuery({ q: query?.q, category: query?.category })}`,
    );
  }

  public listAudit(query: AuditQuery): Promise<AuditPage> {
    return this.request<AuditPage>(
      `/admin/audit${buildQuery({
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
    return this.request<AuditExportResult>('/admin/audit/export', {
      method: 'POST',
      body: JSON.stringify({
        format: 'csv',
        filter: input.query,
        purpose: input.purpose,
      }),
    });
  }
}
