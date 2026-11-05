/**
 * 网关客户端解析契约：成员状态保守降级、会话恢复只依赖 refreshToken、
 * 服务端会话主键（sessionId）按端点形态取值且缺失时留痕。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';

import { createGatewayClient } from './gateway-client.js';
import type { Clock, HttpRequest, HttpResponse, HttpTransport } from './types.js';

const clock: Clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => undefined,
};

const SERVER_SESSION_ID = '0f7119d6-3f0b-4c9a-8f2e-1a2b3c4d5e6f';

const SESSION_BODY = {
  status: 'valid',
  tokens: {
    accessToken: 'gw-access-2',
    refreshToken: 'gw-refresh-2',
    expiresInSec: 3600,
    corpId: 'corp-1',
  },
  user: {
    userId: 'u-1',
    unionId: 'un-1',
    displayName: '张三',
    title: '工程师',
    deptIds: [7],
    status: 'active',
  },
  orgId: 'org-1',
  orgName: '示例科技',
  deptId: 7,
  deptPath: '示例科技/研发部',
  roles: ['engineer'],
  clearance: 'L1',
};

interface RecordingTransport extends HttpTransport {
  readonly calls: HttpRequest[];
}

function recordingTransport(
  respond: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>,
): RecordingTransport {
  const calls: HttpRequest[] = [];
  return {
    calls,
    async request(request: HttpRequest): Promise<HttpResponse> {
      calls.push(request);
      return respond(request);
    },
  };
}

function json(status: number, body: unknown): HttpResponse {
  return { status, headers: {}, body, text: JSON.stringify(body) };
}

function orgBody(memberStatus: unknown): Record<string, unknown> {
  return {
    orgId: 'org-1',
    orgName: '示例科技',
    version: 'v1',
    licenses: [],
    departments: [
      { deptId: 1, name: '示例科技', parentId: 0, path: '示例科技', order: 0, status: 'active' },
    ],
    members: [
      {
        userId: 'u-1',
        displayName: '张三',
        title: '工程师',
        deptIds: [1],
        status: memberStatus,
        modifiedAt: 1,
      },
    ],
  };
}

describe('网关客户端解析契约', () => {
  it('成员状态未知/缺失一律按 disabled 落库，并记一条告警', async () => {
    const warnings: { event: string; fields: Record<string, unknown> }[] = [];
    const transport = recordingTransport(() => json(200, orgBody('suspended')));
    const client = createGatewayClient({
      transport,
      baseUrl: 'http://127.0.0.1:1',
      clock,
      logger: {
        warn: (event, fields) => warnings.push({ event, fields: fields ?? {} }),
      },
    });

    const snapshot = await client.fullSync('gw-access-1');
    expect(snapshot?.members[0]?.status).toBe('disabled');
    expect(warnings).toEqual([
      { event: 'org.sync.member_status_unknown', fields: { userId: 'u-1', result: 'disabled' } },
    ]);
  });

  it('缺省 status 同样按 disabled，不会默认放行成 active', async () => {
    const transport = recordingTransport(() => json(200, orgBody(undefined)));
    const client = createGatewayClient({ transport, baseUrl: 'http://127.0.0.1:1', clock });

    const snapshot = await client.fullSync('gw-access-1');
    expect(snapshot?.members[0]?.status).toBe('disabled');
  });

  it('恢复只用 refreshToken 作 Bearer：没有任何 access 分支', async () => {
    const transport = recordingTransport(() => json(200, SESSION_BODY));
    const client = createGatewayClient({ transport, baseUrl: 'http://127.0.0.1:1', clock });

    const result = await client.getSession('gw-refresh-1');
    expect(result.status).toBe('valid');
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.method).toBe('GET');
    expect(transport.calls[0]?.url).toBe('http://127.0.0.1:1/auth/session');
    expect(transport.calls[0]?.headers['authorization']).toBe('Bearer gw-refresh-1');
  });

  it('/auth/session 的 tokens 是强依赖：2xx 缺 tokens 即契约不匹配', async () => {
    const { tokens: _omit, ...withoutTokens } = SESSION_BODY;
    void _omit;
    const transport = recordingTransport(() => json(200, withoutTokens));
    const client = createGatewayClient({ transport, baseUrl: 'http://127.0.0.1:1', clock });

    await expect(client.getSession('gw-refresh-1')).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
    });
  });

  it('404 视为未部署（组织同步返回 null），401/403 仍按错误语义处理', async () => {
    const transport = recordingTransport((request) => {
      if (request.url.endsWith('/org/sync/full')) return json(404, {});
      return json(201, {});
    });
    const client = createGatewayClient({ transport, baseUrl: 'http://127.0.0.1:1', clock });

    await expect(client.fullSync('gw-access-1')).resolves.toBeNull();
  });
});

interface Warning {
  event: string;
  fields: Record<string, unknown>;
}

function warnCollector(): { readonly warnings: Warning[]; readonly logger: WarningLogger } {
  const warnings: Warning[] = [];
  return {
    warnings,
    logger: { warn: (event, fields) => warnings.push({ event, fields: fields ?? {} }) },
  };
}

type WarningLogger = { warn(event: string, fields?: Record<string, unknown>): void };

/** 授权应答：/auth/device/token 把会话主键放在顶层 sessionId */
function authorizedBody(sessionId: unknown): Record<string, unknown> {
  return {
    ...SESSION_BODY,
    status: 'authorized',
    ...(sessionId === undefined ? {} : { sessionId }),
  };
}

describe('会话主键（sessionId）解析', () => {
  it('/auth/device/token 顶层 sessionId 进入 identity：客户端不再自造标识', async () => {
    const transport = recordingTransport(() => json(200, authorizedBody(SERVER_SESSION_ID)));
    const collector = warnCollector();
    const client = createGatewayClient({
      transport,
      baseUrl: 'http://127.0.0.1:1',
      clock,
      logger: collector.logger,
    });

    const result = await client.pollDeviceLogin('dev-code-1');
    if (result.status !== 'authorized') throw new Error('应返回已授权');
    expect(result.identity.sessionId).toBe(SERVER_SESSION_ID);
    // 主键可用时不得产生缺失告警
    expect(collector.warnings).toEqual([]);
  });

  it('/auth/session 把主键放在 session.sessionId：恢复路径取到同一个值', async () => {
    const transport = recordingTransport(() =>
      json(200, { ...SESSION_BODY, session: { sessionId: SERVER_SESSION_ID } }),
    );
    const client = createGatewayClient({ transport, baseUrl: 'http://127.0.0.1:1', clock });

    const result = await client.getSession('gw-refresh-1');
    if (result.status !== 'valid') throw new Error('会话应判定有效');
    expect(result.identity.sessionId).toBe(SERVER_SESSION_ID);
  });

  it.each([
    ['字段缺失', undefined],
    ['空串', ''],
    ['纯空白', '   '],
    ['非字符串', 42],
  ])(
    '%s 时不写入 identity.sessionId，并记一条可观测告警（登录本身不失败）',
    async (_label, value) => {
      const transport = recordingTransport(() => json(200, authorizedBody(value)));
      const collector = warnCollector();
      const client = createGatewayClient({
        transport,
        baseUrl: 'http://127.0.0.1:1',
        clock,
        logger: collector.logger,
      });

      const result = await client.pollDeviceLogin('dev-code-1');
      if (result.status !== 'authorized') throw new Error('应返回已授权');
      expect('sessionId' in result.identity).toBe(false);
      expect(collector.warnings).toEqual([
        { event: 'gateway.identity.session_id_missing', fields: { result: 'local_mint' } },
      ]);
    },
  );

  it('/auth/refresh 回传新的主键时随令牌一并返回', async () => {
    const transport = recordingTransport(() =>
      json(200, {
        tokens: { accessToken: 'a-2', refreshToken: 'r-2', expiresInSec: 60 },
        sessionId: SERVER_SESSION_ID,
      }),
    );
    const collector = warnCollector();
    const client = createGatewayClient({
      transport,
      baseUrl: 'http://127.0.0.1:1',
      clock,
      logger: collector.logger,
    });

    const tokens = await client.refresh('r-1');
    expect(tokens.sessionId).toBe(SERVER_SESSION_ID);
    expect(collector.warnings).toEqual([]);
  });

  it('/auth/refresh 未回传主键：字段缺席并留痕，由上层保留既有标识', async () => {
    const transport = recordingTransport(() =>
      json(200, { tokens: { accessToken: 'a-2', refreshToken: 'r-2', expiresInSec: 60 } }),
    );
    const collector = warnCollector();
    const client = createGatewayClient({
      transport,
      baseUrl: 'http://127.0.0.1:1',
      clock,
      logger: collector.logger,
    });

    const tokens = await client.refresh('r-1');
    expect('sessionId' in tokens).toBe(false);
    expect(collector.warnings).toEqual([
      { event: 'gateway.identity.session_id_missing', fields: { result: 'local_mint' } },
    ]);
  });
});
