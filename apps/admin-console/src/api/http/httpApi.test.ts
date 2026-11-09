/**
 * HTTP 适配器用例：逐方法校验路径/方法/查询串，并覆盖 4xx/5xx、非 JSON 错误体与网络异常。
 * 目的：保证后端到位后切配置即可用，错误形状与 MockApiError 对齐。
 * 作者：Sam（@sam）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpAdminApi, HttpApiError } from './httpApi';
import type { AuditQuery } from '../types';

const BASE = 'https://api.example.com/admin';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
let calls: Array<{ url: string; init: RequestInit | undefined }>;
/** 各用例可覆盖的成功响应体；缺省为旧版占位体，用于证明消费侧不再盲信它 */
let defaultBody: unknown;

const DECISION_INPUT = {
  requestId: 'REQ/01',
  decision: 'allow' as const,
  reason: '工作需要使用',
  actorId: 'u1',
  actorName: '张三',
};

const LEGAL_GRANT = {
  grantId: 'g-1',
  requestId: 'REQ/01',
  userId: 'u-2',
  userName: '李四',
  resourceType: 'plugin',
  resourceId: 'r-1',
  resourceLabel: '审计插件',
  effect: 'allow',
  scope: { orgId: 'org-1', deptIds: ['d-1'] },
  grantedAt: '2026-11-09T00:00:00.000Z',
  expiresAt: '2027-11-09T00:00:00.000Z',
  grantedBy: 'u1',
};

function decisionBody(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    requestId: 'REQ/01',
    status: 'approved',
    effectiveAt: '2026-11-09T00:00:00.000Z',
    auditEventId: 'evt-1',
    grant: LEGAL_GRANT,
    ...overrides,
  };
}

beforeEach(() => {
  calls = [];
  defaultBody = { ok: true };
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return jsonResponse(defaultBody);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('HttpAdminApi', () => {
  const api = new HttpAdminApi(BASE);

  it('getSession 请求 /me 并携带 Cookie 凭据', async () => {
    await api.getSession();
    expect(calls[0]?.url).toBe(`${BASE}/me`);
    expect(calls[0]?.init?.credentials).toBe('include');
    expect((calls[0]?.init?.headers as Record<string, string>)['Accept']).toBe('application/json');
  });

  it('列表接口按查询参数拼装查询串，空值不下发', async () => {
    calls.length = 0;
    await api.listMembers({ q: 'zhang', status: 'active', limit: 20, cursor: '' });
    expect(calls[0]?.url).toBe(`${BASE}/admin/members?q=zhang&status=active&limit=20`);
    calls.length = 0;
    await api.listEntitlementRequests();
    expect(calls[0]?.url).toBe(`${BASE}/admin/entitlements/requests`);
    calls.length = 0;
    await api.listPackages({ type: 'skill', q: 'pdf', category: '', limit: 10 });
    expect(calls[0]?.url).toContain('/market/packages?type=skill&q=pdf&limit=10');
    calls.length = 0;
    await api.listTemplates();
    expect(calls[0]?.url).toBe(`${BASE}/templates`);
    calls.length = 0;
    await api.listAudit({ from: '2026-01-01', result: 'deny', limit: 5 } as AuditQuery);
    expect(calls[0]?.url).toContain('/admin/audit?from=2026-01-01&result=deny&limit=5');
  });

  it('写接口使用 POST 并序列化 JSON，且自动附加 Content-Type', async () => {
    calls.length = 0;
    defaultBody = decisionBody({});
    await api.decideEntitlement({
      requestId: 'REQ/01',
      decision: 'allow',
      reason: '工作需要使用',
      actorId: 'u1',
      actorName: '张三',
    });
    expect(calls[0]?.url).toBe(`${BASE}/admin/entitlements/REQ%2F01/decision`);
    expect(calls[0]?.init?.method).toBe('POST');
    expect((calls[0]?.init?.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json',
    );
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      requestId: 'REQ/01',
      decision: 'allow',
      reason: '工作需要使用',
      actorId: 'u1',
      actorName: '张三',
    });
  });

  it('审批回执违约时明确失败，不把非法成功体当作已批准（ADR-033）', async () => {
    // 旧版占位体：过去会被 `as T` 直接当成成功，UI 随即展示「审批成功」
    defaultBody = { ok: true };
    await expect(api.decideEntitlement(DECISION_INPUT)).rejects.toMatchObject({
      code: 'INVALID_DECISION_RESPONSE',
    });

    const badBodies = [
      decisionBody({ grant: null }), // 批准却无生效对象
      decisionBody({ status: 'denied', grant: LEGAL_GRANT }), // 拒绝却发生效对象
      decisionBody({ grant: { ...LEGAL_GRANT, effect: 'deny' } }), // effect 违约
      decisionBody({ grant: { ...LEGAL_GRANT, scope: undefined } }), // 缺嵌套 scope
      decisionBody({ status: 'pending' }), // 审批操作回执不应该是待决
    ];
    for (const body of badBodies) {
      defaultBody = body;
      await expect(api.decideEntitlement(DECISION_INPUT)).rejects.toMatchObject({
        code: 'INVALID_DECISION_RESPONSE',
      });
    }

    // 合法正例仍放行，避免守卫退化成「一律拒绝」
    defaultBody = decisionBody({});
    await expect(api.decideEntitlement(DECISION_INPUT)).resolves.toMatchObject({
      status: 'approved',
    });
    defaultBody = decisionBody({ status: 'denied', grant: null });
    await expect(api.decideEntitlement(DECISION_INPUT)).resolves.toMatchObject({
      status: 'denied',
      grant: null,
    });
  });

  it('E6 写路径逐一对齐 admin-server 路由（POST + JSON 体）', async () => {
    calls.length = 0;
    await api.createMember({ userId: 'u-new', name: '新成员', deptId: 'dept-it' });
    expect(calls[0]?.url).toBe(`${BASE}/admin/members`);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({ userId: 'u-new' });

    calls.length = 0;
    await api.assignMemberRoles('u 01', { roles: ['ADM-AUD'], reason: '内控需要' });
    expect(calls[0]?.url).toBe(`${BASE}/admin/members/u%2001/roles`);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      roles: ['ADM-AUD'],
      reason: '内控需要',
    });

    calls.length = 0;
    await api.createPackage({
      packageId: 'pc.new',
      type: 'plugin',
      displayNameZh: '新插件',
      summaryZh: '摘要',
      latestVersion: '1.0.0',
      category: '安全',
    });
    expect(calls[0]?.url).toBe(`${BASE}/market/packages`);
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({ packageId: 'pc.new' });

    calls.length = 0;
    await api.disablePackage('pkg ocr');
    expect(calls[0]?.url).toBe(`${BASE}/market/packages/pkg%20ocr/disable`);
    expect(calls[0]?.init?.method).toBe('POST');

    calls.length = 0;
    await api.addAuditNote('Q4 复查批注内容');
    expect(calls[0]?.url).toBe(`${BASE}/admin/audit/notes`);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ note: 'Q4 复查批注内容' });
  });

  it('导出改为 GET + 查询参数（不携带请求体），未认证审计事件仍走 POST', async () => {
    calls.length = 0;
    await api.logAuthEvent({ route: '/audit' });
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      action: 'auth.guard',
      result: 'deny',
      route: '/audit',
    });
    calls.length = 0;
    await api.exportAudit({
      query: { result: 'deny' } as AuditQuery,
      purpose: '季度合规检查',
      actor: { userId: 'u1' } as never,
      role: 'ADM-AUD',
    });
    expect(calls[0]?.url).toBe(
      `${BASE}/admin/audit/export?purpose=${encodeURIComponent('季度合规检查')}&role=ADM-AUD&result=deny`,
    );
    expect(calls[0]?.init?.method).toBeUndefined();
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  it('4xx/5xx 抛出 HttpApiError 并保留错误码、traceId', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ code: 'RBAC_DENIED', message: '申请人不可自审', traceId: 'tr-9' }, 403),
    );
    const error = await api.listGrants().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(HttpApiError);
    expect(error).toMatchObject({
      code: 'RBAC_DENIED',
      httpStatus: 403,
      traceId: 'tr-9',
      message: '申请人不可自审',
    });
  });

  it('错误体不是 JSON 时回退到状态码与 x-trace-id 头', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<html>boom</html>', {
        status: 502,
        headers: { 'x-trace-id': 'tr-gateway' },
      }),
    );
    await expect(api.getDepartments()).rejects.toMatchObject({
      code: 'HTTP_502',
      httpStatus: 502,
      traceId: 'tr-gateway',
    });
  });

  it('网络异常原样上抛，交由页面错误态处理', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await expect(api.listEntitlementRequests()).rejects.toThrow('network down');
  });
});
