/**
 * `/admin/*` 契约单测：锁定 20 个接口（含 6 个更新通道管理端点与 1 个客户端清单端点）、
 * 错误码映射与关键响应形状。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  ADMIN_ENDPOINTS,
  ADMIN_ERROR_CODE_VALUES,
  ADMIN_ERROR_STATUS,
  AdminErrorSchema,
  AuditEventWriteSchema,
  AuditExportQuerySchema,
  AuditPageSchema,
  DingTalkSnapshotSchema,
  EntitlementDecisionRequestSchema,
  EntitlementDecisionResponseSchema,
  EntitlementGrantSchema,
  SessionSchema,
} from '../src/index.js';

const at = '2026-11-03T00:00:00.000Z';

/** 删除一个字段用于构造非法样本（避免 eslint 报未使用变量） */
function omitKey<T extends Record<string, unknown>, K extends keyof T>(
  value: T,
  key: K,
): Omit<T, K> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

describe('/admin/* 接口清单', () => {
  it('恰好 25 个接口：13 个治理/列表端点 + 5 个 E6 写端点 + 6 个更新通道管理端点 + 1 个客户端清单端点', () => {
    expect(ADMIN_ENDPOINTS).toHaveLength(25);
    const keys = ADMIN_ENDPOINTS.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    expect(new Set(keys).size).toBe(25);
  });

  it('E6 后台三页写端点已登记（新建成员/调整角色/上架/下架/审计批注）', () => {
    const paths = ADMIN_ENDPOINTS.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    expect(paths).toContain('POST /admin/members');
    expect(paths).toContain('POST /admin/members/{userId}/roles');
    expect(paths).toContain('POST /market/packages');
    expect(paths).toContain('POST /market/packages/{packageId}/disable');
    expect(paths).toContain('POST /admin/audit/notes');
  });

  it('每个接口都声明请求/响应 schema 与至少一个已登记错误码', () => {
    for (const endpoint of ADMIN_ENDPOINTS) {
      expect(endpoint.request).toBeDefined();
      expect(endpoint.response).toBeDefined();
      expect(endpoint.errorCodes.length).toBeGreaterThan(0);
      for (const code of endpoint.errorCodes) {
        expect(ADMIN_ERROR_CODE_VALUES).toContain(code);
      }
    }
  });

  it('包含 grants、audit/events 与桌面端市场审计上报三个接口', () => {
    const paths = ADMIN_ENDPOINTS.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    expect(paths).toContain('GET /admin/entitlements/grants');
    expect(paths).toContain('POST /admin/audit/events');
    expect(paths).toContain('POST /market/audit/events');
  });

  it('前端此前直连的 4 条外部路径已收敛进契约', () => {
    const paths = ADMIN_ENDPOINTS.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    expect(paths).toContain('GET /admin/departments');
    expect(paths).toContain('GET /admin/members');
    expect(paths).toContain('GET /market/packages');
    expect(paths).toContain('GET /templates');
  });

  it('更新通道端点完整：列表/创建/修改/发布/下架/历史 + 客户端清单', () => {
    const paths = ADMIN_ENDPOINTS.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    expect(paths).toContain('GET /admin/updates/channels');
    expect(paths).toContain('POST /admin/updates/channels');
    expect(paths).toContain('POST /admin/updates/channels/{channelId}');
    expect(paths).toContain('GET /admin/updates/releases');
    expect(paths).toContain('POST /admin/updates/releases');
    expect(paths).toContain('POST /admin/updates/releases/{releaseId}/yank');
    expect(paths).toContain('GET /updates/{platform}/{arch}/{channel}/manifest.json');
  });

  it('发布请求强制要求 sha256、keyId、签名与固定 sequence（服务端不代签）', () => {
    const publish = ADMIN_ENDPOINTS.find((endpoint) => endpoint.id === 'publishUpdateRelease');
    const base = {
      channelId: 'chan-1',
      version: '1.4.0',
      build: 140,
      sequence: 3,
      artifactUrl: 'https://download.example.com/Aster-1.4.0-arm64.zip',
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      keyId: 'key-2026',
      signature: Buffer.from('contract-signature-payload').toString('base64'),
      minimumVersion: '1.2.0',
    };
    expect(publish?.request.safeParse(base).success).toBe(true);
    expect(publish?.request.safeParse({ ...base, sha256: 'xyz' }).success).toBe(false);
    expect(publish?.request.safeParse({ ...base, signature: '' }).success).toBe(false);
    expect(publish?.request.safeParse({ ...base, sequence: 0 }).success).toBe(false);
  });

  it('导出为 GET（不携带请求体），actor 由服务端从会话取', () => {
    const exportEndpoint = ADMIN_ENDPOINTS.find((endpoint) => endpoint.id === 'auditExport');
    expect(exportEndpoint?.method).toBe('GET');
    const parsed = AuditExportQuerySchema.safeParse({
      purpose: '季度合规检查',
      role: 'ADM-AUD',
      result: 'deny',
    });
    expect(parsed.success).toBe(true);
    // 旧契约的 body 形状（含 actor 对象）已移除：actor 不再由客户端提交
    expect(Object.keys(AuditExportQuerySchema.shape)).not.toContain('actor');
    expect(Object.keys(AuditExportQuerySchema.shape)).toContain('purpose');
  });
});

describe('错误码与 HTTP 状态', () => {
  it('REASON_REQUIRED=400、SERVICE_BUSY=503、自审/越权=403、未认证=401', () => {
    expect(ADMIN_ERROR_STATUS.REASON_REQUIRED).toBe(400);
    expect(ADMIN_ERROR_STATUS.SERVICE_BUSY).toBe(503);
    expect(ADMIN_ERROR_STATUS.APPROVAL_SELF_DENIED).toBe(403);
    expect(ADMIN_ERROR_STATUS.ROLE_ESCALATION_DENIED).toBe(403);
    expect(ADMIN_ERROR_STATUS.SCOPE_DENIED).toBe(403);
    expect(ADMIN_ERROR_STATUS.UNAUTHENTICATED).toBe(401);
  });

  it('未登记的错误码被拒绝', () => {
    expect(AdminErrorSchema.safeParse({ code: 'SOMETHING_ELSE', message: 'x' }).success).toBe(
      false,
    );
  });
});

describe('关键响应形状', () => {
  it('会话按 Cookie/OIDC 形状解析', () => {
    const session = {
      user: {
        userId: 'u-1',
        personId: 'p-1',
        name: '张三',
        title: '管理员',
        primaryDeptId: 'd-1',
        primaryDeptName: '总部',
        deptIds: ['d-1'],
        roles: ['ADM-ORG'],
      },
      org: {
        orgId: 'org-1',
        name: '示例组织',
        status: 'active',
        includeChildren: true,
        syncedAt: at,
        syncDelaySeconds: 30,
      },
      licenses: [
        {
          resourceType: 'plugin',
          resourceId: 'r-1',
          label: '审计插件',
          effect: 'allow',
          reason: null,
        },
      ],
      loginAt: at,
    };
    expect(SessionSchema.safeParse(session).success).toBe(true);
    expect(SessionSchema.safeParse({ ...session, loginAt: 'not-a-date' }).success).toBe(false);
  });

  it('生效对象只允许 effect=allow 且必须带 scope/expiresAt', () => {
    const grant = {
      grantId: 'g-1',
      requestId: 'req-1',
      userId: 'u-1',
      userName: '张三',
      resourceType: 'plugin',
      resourceId: 'r-1',
      resourceLabel: '审计插件',
      effect: 'allow',
      scope: { orgId: 'org-1', deptIds: ['d-1'] },
      grantedAt: at,
      expiresAt: at,
      grantedBy: 'u-2',
    };
    expect(EntitlementGrantSchema.safeParse(grant).success).toBe(true);
    expect(EntitlementGrantSchema.safeParse({ ...grant, effect: 'deny' }).success).toBe(false);
    const withoutExpiry = omitKey(grant, 'expiresAt');
    expect(EntitlementGrantSchema.safeParse(withoutExpiry).success).toBe(false);
  });

  it('decision 请求理由 <5 字被契约层拦截（对应 400 REASON_REQUIRED）', () => {
    const input = {
      requestId: 'req-1',
      decision: 'allow',
      reason: '同意',
      actorId: 'u-1',
      actorName: '张三',
    };
    expect(EntitlementDecisionRequestSchema.safeParse(input).success).toBe(false);
    expect(
      EntitlementDecisionRequestSchema.safeParse({ ...input, reason: '同意授予权限' }).success,
    ).toBe(true);
  });

  it('decision 回执锁定 status 与 grant 的关联，违约组合判红', () => {
    const base = {
      requestId: 'req-1',
      effectiveAt: at,
      auditEventId: 'evt-1',
    };
    const grant = {
      grantId: 'g-1',
      requestId: 'req-1',
      userId: 'u-1',
      userName: '张三',
      resourceType: 'plugin',
      resourceId: 'r-1',
      resourceLabel: '审计插件',
      effect: 'allow',
      scope: { orgId: 'org-1', deptIds: [] as string[] },
      grantedAt: at,
      expiresAt: at,
      grantedBy: 'u-2',
    };
    // 合法正例：批准带生效对象、拒绝为 null
    expect(
      EntitlementDecisionResponseSchema.safeParse({ ...base, status: 'approved', grant }).success,
    ).toBe(true);
    expect(
      EntitlementDecisionResponseSchema.safeParse({ ...base, status: 'denied', grant: null })
        .success,
    ).toBe(true);
    // 反例（M4-T22 / ADR-033）：两个独立字段曾让这两种违约组合都通过校验
    expect(
      EntitlementDecisionResponseSchema.safeParse({ ...base, status: 'approved', grant: null })
        .success,
    ).toBe(false);
    expect(
      EntitlementDecisionResponseSchema.safeParse({ ...base, status: 'denied', grant }).success,
    ).toBe(false);
  });

  it('批准回执必须是 effect + 嵌套 scope 的契约形状，入库 DTO 不得直出', () => {
    const base = {
      requestId: 'req-1',
      status: 'approved',
      effectiveAt: at,
      auditEventId: 'evt-1',
    };
    // entitlement-repository 的 NewGrant 形状：顶层 orgId/deptIds，缺 effect/scope
    const newGrant = {
      grantId: 'g-1',
      requestId: 'req-1',
      userId: 'u-1',
      userName: '张三',
      resourceType: 'plugin',
      resourceId: 'r-1',
      resourceLabel: '审计插件',
      orgId: 'org-1',
      deptIds: ['d-1'],
      grantedAt: at,
      expiresAt: at,
      grantedBy: 'u-2',
    };
    expect(EntitlementDecisionResponseSchema.safeParse({ ...base, grant: newGrant }).success).toBe(
      false,
    );
    expect(
      EntitlementDecisionResponseSchema.safeParse({
        ...base,
        grant: {
          ...newGrant,
          effect: 'allow',
          scope: { orgId: newGrant.orgId, deptIds: newGrant.deptIds },
        },
      }).success,
    ).toBe(true);
  });

  it('审计分页要求链校验字段，chainBrokenAt 可空', () => {
    const page = {
      items: [],
      nextCursor: null,
      chainValid: false,
      chainBrokenAt: 'evt-9',
      snapshotAt: at,
    };
    expect(AuditPageSchema.safeParse(page).success).toBe(true);
    expect(AuditPageSchema.safeParse({ ...page, chainBrokenAt: null }).success).toBe(true);
    const withoutChain = omitKey(page, 'chainValid');
    expect(AuditPageSchema.safeParse(withoutChain).success).toBe(false);
  });

  it('未认证留痕固定 action=auth.guard / result=deny 且必须带 route', () => {
    expect(
      AuditEventWriteSchema.safeParse({
        action: 'auth.guard',
        result: 'deny',
        route: '/admin/audit',
      }).success,
    ).toBe(true);
    expect(
      AuditEventWriteSchema.safeParse({
        action: 'auth.guard',
        result: 'allow',
        route: '/admin/audit',
      }).success,
    ).toBe(false);
    expect(AuditEventWriteSchema.safeParse({ action: 'auth.guard', result: 'deny' }).success).toBe(
      false,
    );
  });

  it('钉钉快照支持递归部门树', () => {
    const snapshot = {
      org: {
        orgId: 'org-1',
        name: '示例组织',
        status: 'active',
        includeChildren: true,
        syncedAt: at,
        syncDelaySeconds: 10,
      },
      departments: [
        {
          deptId: 'd-1',
          name: '总部',
          parentId: null,
          path: ['总部'],
          order: 0,
          memberCount: 2,
          children: [
            {
              deptId: 'd-2',
              name: '研发',
              parentId: 'd-1',
              path: ['总部', '研发'],
              order: 0,
              memberCount: 1,
              children: [],
            },
          ],
        },
      ],
      members: [],
      syncedAt: at,
    };
    expect(DingTalkSnapshotSchema.safeParse(snapshot).success).toBe(true);
    const broken = { ...snapshot, departments: [{ ...snapshot.departments[0], children: 'oops' }] };
    expect(DingTalkSnapshotSchema.safeParse(broken).success).toBe(false);
  });
});
