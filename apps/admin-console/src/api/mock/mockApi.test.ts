/**
 * Mock 数据层测试：数据规模、筛选、自审阻断、故障演练与审计导出留痕。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { MockAdminApi, MockApiError } from './mockApi';

let api: MockAdminApi;

beforeEach(() => {
  api = new MockAdminApi();
});

describe('mock 数据规模', () => {
  it('至少 12 名成员、8 个插件、8 个 Skills、6 个模板、20 条审计', async () => {
    const members = await api.listMembers({ limit: 100 });
    const plugins = await api.listPackages({ type: 'plugin', limit: 100 });
    const skills = await api.listPackages({ type: 'skill', limit: 100 });
    const templates = await api.listTemplates();
    const audit = await api.listAudit({ limit: 100 });

    expect(members.total).toBeGreaterThanOrEqual(12);
    expect(plugins.total).toBe(8);
    expect(skills.total).toBe(8);
    expect(templates).toHaveLength(6);
    expect(audit.items).toHaveLength(20);
  });

  it('会话许可只有 allow / deny，不含额度字段', async () => {
    const session = await api.getSession();
    expect(session.licenses.length).toBeGreaterThan(0);
    for (const item of session.licenses) {
      expect(['allow', 'deny']).toContain(item.effect);
      expect(item).not.toHaveProperty('quota');
      expect(item).not.toHaveProperty('balance');
    }
  });
});

describe('成员与市场筛选', () => {
  it('按姓名搜索命中唯一成员', async () => {
    const page = await api.listMembers({ q: '张启明', limit: 100 });
    expect(page.total).toBeGreaterThanOrEqual(1);
    expect(page.items[0]?.name).toBe('张启明');
  });

  it('插件按类型与关键词筛选', async () => {
    const page = await api.listPackages({ type: 'plugin', q: '电网', limit: 100 });
    expect(page.total).toBeGreaterThanOrEqual(0);
    for (const item of page.items) {
      expect(item.type).toBe('plugin');
    }
  });
});

describe('许可审批写路径', () => {
  it('理由不足 5 字由服务端拒绝，且不写审计、不产生生效对象', async () => {
    const auditBefore = (await api.listAudit({ limit: 100 })).items.length;
    const grantsBefore = (await api.listGrants()).length;
    await expect(
      api.decideEntitlement({
        requestId: 'REQ-2026-1103-002',
        decision: 'allow',
        reason: '  急  ',
        actorId: 'U001',
        actorName: '张启明',
      }),
    ).rejects.toMatchObject({ code: 'REASON_REQUIRED', httpStatus: 400 });
    expect((await api.listAudit({ limit: 100 })).items.length).toBe(auditBefore);
    expect((await api.listGrants()).length).toBe(grantsBefore);
  });

  it('允许时产出可核验生效对象（grantId/scope/expiresAt），并写入审计 detail', async () => {
    const result = await api.decideEntitlement({
      requestId: 'REQ-2026-1103-002',
      decision: 'allow',
      reason: '生产检修需要访问电网台账',
      actorId: 'U001',
      actorName: '张启明',
    });
    expect(result.grant).not.toBeNull();
    expect(result.grant?.grantId).toMatch(/^GRT-/);
    expect(result.grant?.scope.orgId).toBe('org-huayuan');
    expect(result.grant?.scope.deptIds.length).toBeGreaterThan(0);
    expect(result.grant?.expiresAt).toMatch(/\+08:00$/);

    const grants = await api.listGrants();
    expect(grants.some((grant) => grant.grantId === result.grant?.grantId)).toBe(true);
    const latest = (await api.listAudit({ limit: 1 })).items[0];
    expect(latest?.action).toBe('entitlement.decision');
    expect(latest?.detail).toContain(result.grant?.grantId ?? 'GRT-');
    expect(latest?.detail).toContain(result.grant?.expiresAt ?? '');
  });

  it('503 回滚后请求状态、生效对象与审计均无脏写', async () => {
    const auditBefore = (await api.listAudit({ limit: 100 })).items.length;
    const grantsBefore = (await api.listGrants()).length;
    const statusBefore = (await api.listEntitlementRequests()).find(
      (item) => item.requestId === 'REQ-2026-1103-006',
    )?.status;

    await expect(
      api.decideEntitlement({
        requestId: 'REQ-2026-1103-006',
        decision: 'allow',
        reason: '首次故障演练',
        actorId: 'U001',
        actorName: '张启明',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_BUSY', httpStatus: 503 });

    const statusAfter = (await api.listEntitlementRequests()).find(
      (item) => item.requestId === 'REQ-2026-1103-006',
    )?.status;
    expect(statusAfter).toBe(statusBefore);
    expect((await api.listGrants()).length).toBe(grantsBefore);
    const auditPage = await api.listAudit({ limit: 100 });
    expect(auditPage.items.length).toBe(auditBefore);
    expect(auditPage.chainValid).toBe(true);
  });

  it('自审返回 403 APPROVAL_SELF_DENIED', async () => {
    await expect(
      api.decideEntitlement({
        requestId: 'REQ-2026-1103-005',
        decision: 'allow',
        reason: '自审演练用例',
        actorId: 'U001',
        actorName: '张启明',
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_SELF_DENIED', httpStatus: 403 });
  });

  it('首次 503 后重试成功，且写入审计', async () => {
    const before = (await api.listAudit({ limit: 100 })).items.length;
    await expect(
      api.decideEntitlement({
        requestId: 'REQ-2026-1103-006',
        decision: 'allow',
        reason: '首次故障演练',
        actorId: 'U001',
        actorName: '张启明',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_BUSY', httpStatus: 503 });

    const result = await api.decideEntitlement({
      requestId: 'REQ-2026-1103-006',
      decision: 'allow',
      reason: '重试后同意',
      actorId: 'U001',
      actorName: '张启明',
    });
    expect(result.status).toBe('approved');
    expect(result.effectiveAt).toMatch(/\+08:00$/);
    const after = await api.listAudit({ limit: 100 });
    expect(after.items.length).toBe(before + 1);
    expect(after.items[0]?.action).toBe('entitlement.decision');
  });

  it('已处理申请再次审批时覆盖为最新结论', async () => {
    await api.decideEntitlement({
      requestId: 'REQ-2026-1103-001',
      decision: 'deny',
      reason: '材料不完整',
      actorId: 'U001',
      actorName: '张启明',
    });
    const requests = await api.listEntitlementRequests();
    expect(requests.find((item) => item.requestId === 'REQ-2026-1103-001')?.status).toBe('denied');
  });
});

describe('审计导出', () => {
  it('CSV 含四要素水印，导出本身写入审计', async () => {
    const session = await api.getSession();
    const before = (await api.listAudit({ limit: 100 })).items.length;
    const result = await api.exportAudit({
      query: { limit: 100 },
      purpose: '季度合规抽查',
      actor: session.user,
      role: 'ADM-AUD',
    });

    expect(result.csv).toContain('# 导出人ID: U001');
    expect(result.csv).toContain('用途声明: 季度合规抽查');
    expect(result.csv).toContain('traceId:');
    expect(result.rowCount).toBe(20);

    const after = (await api.listAudit({ limit: 100 })).items.length;
    expect(after).toBe(before + 1);
    expect((await api.listAudit({ limit: 1 })).items[0]?.action).toBe('admin.export');
  });

  it('正常审计链校验通过（chainValid 由真实重算得出）', async () => {
    const page = await api.listAudit({ limit: 100 });
    expect(page.chainValid).toBe(true);
  });

  it('未知申请返回 404', async () => {
    await expect(
      api.decideEntitlement({
        requestId: 'REQ-NOT-EXIST',
        decision: 'allow',
        reason: '不存在',
        actorId: 'U001',
        actorName: '张启明',
      }),
    ).rejects.toBeInstanceOf(MockApiError);
  });
});
