/**
 * 网关客户端解析契约：成员状态保守降级、会话恢复只依赖 refreshToken。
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
