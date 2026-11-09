/**
 * 验收方独立验证：endpoint 白名单 fail-closed（拒绝时 transport.calls===0）+ 密钥不泄漏。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { streamChat } from '../apps/desktop/src/main/services/model-gateway/gateway.js';
import {
  assertRedirectAllowed,
  checkEndpointEgress,
} from '../apps/desktop/src/main/services/model-gateway/endpoint-guard.js';
import { countPlaintextSecrets, createDiagnosticsBundle } from '../apps/desktop/src/main/services/model-gateway/diagnostics.js';
import { redactSecrets } from '../apps/desktop/src/main/services/model-gateway/redaction.js';
import { endpointOf, harnessOf, SECRET } from '../apps/desktop/src/main/services/model-gateway/test-support.js';
import { createDeepSeekAdapter } from '../packages/model-provider/src/adapter/deepseek.js';
import { createGatewayError, sanitizeErrorMessage } from '../packages/model-provider/src/errors.js';

const policy = { allowedHosts: ['api.deepseek.com'] };

const requestOf = (o: Record<string, unknown> = {}) =>
  ({
    requestId: 'req-1',
    endpointId: 'dep.deepseek',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
    maxOutputTokens: 256,
    metadata: { traceId: 'trace-1', sessionId: 'sess-1', purpose: 'chat' },
    ...o,
  }) as never;

async function drain(gen: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

describe('endpoint 白名单 / 协议 / 凭证内嵌', () => {
  it('合法端点放行', () => {
    expect(checkEndpointEgress(endpointOf(), policy)).toBeNull();
  });

  it('白名单矩阵：一律 fail-closed', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['白名单外 host', { baseUrl: 'https://evil.example.com/v1' }],
      ['同前缀伪造', { baseUrl: 'https://api.deepseek.com.evil.com/v1' }],
      ['尾点变体', { baseUrl: 'https://api.deepseek.com./v1' }],
      ['userinfo 混淆', { baseUrl: 'https://api.deepseek.com@evil.com/v1' }],
      ['明文 http 非回环', { baseUrl: 'http://api.deepseek.com/v1' }],
      ['file:// 协议', { baseUrl: 'file:///etc/passwd' }],
      ['id 直接是 URL', { id: 'https://evil.example.com/v1' }],
      ['id 带协议前缀', { id: '//evil.example.com/v1' }],
      ['baseUrl 为空串', { baseUrl: '' }],
    ];
    for (const [name, override] of cases) {
      const r = checkEndpointEgress(endpointOf(override as never), policy);
      expect(`${name}=>${r === null ? 'ALLOW' : r.code}`).toBe(`${name}=>ASTER-MODEL-EGRESS-DENIED`);
    }
  });

  it('host 大小写：URL 解析会把 host 归一为小写，白名单小写可放行', () => {
    expect(checkEndpointEgress(endpointOf({ baseUrl: 'https://API.DEEPSEEK.COM/v1' }), policy)).toBeNull();
  });

  it('回环 HTTP 需显式列入白名单；未列入仍拒绝', () => {
    const ep = endpointOf({ baseUrl: 'http://127.0.0.1:8080/v1' });
    expect(checkEndpointEgress(ep, policy)?.code).toBe('ASTER-MODEL-EGRESS-DENIED');
    expect(checkEndpointEgress(ep, { allowedHosts: ['127.0.0.1'] })).toBeNull();
  });

  it('重定向：白名单外 / 协议降级 / 非法地址均抛错', () => {
    expect(() => assertRedirectAllowed('https://api.deepseek.com/v2', policy)).not.toThrow();
    expect(() => assertRedirectAllowed('https://evil.example.com/v2', policy)).toThrow(/白名单/);
    expect(() => assertRedirectAllowed('http://api.deepseek.com/v2', policy)).toThrow(/协议/);
    expect(() => assertRedirectAllowed('javascript:alert(1)', policy)).toThrow(/ASTER|协议|非法/);
    expect(() =>
      assertRedirectAllowed('javascript:alert(1)', policy),
    ).toThrowError(/重定向降低协议安全性|重定向地址非法/);
  });
});

describe('网关层：拒绝发生在 open() 之前（transport.calls === 0）', () => {
  it('未注册端点', async () => {
    const h = harnessOf({});
    await expect(drain(streamChat(h.deps, requestOf({ endpointId: 'dep.not-registered' }), new AbortController().signal))).rejects.toMatchObject({
      code: 'ASTER-MODEL-ENDPOINT-UNKNOWN',
    });
    expect(h.transport.calls.length).toBe(0);
    expect(h.usage.length).toBe(0);
  });

  it('endpointId 直接传 URL（未注册）→ 拒绝且零出网', async () => {
    const h = harnessOf({});
    await expect(drain(streamChat(h.deps, requestOf({ endpointId: 'https://evil.example.com/v1' }), new AbortController().signal))).rejects.toMatchObject({
      code: 'ASTER-MODEL-ENDPOINT-UNKNOWN',
    });
    expect(h.transport.calls.length).toBe(0);
  });

  it('注册表内 id 是 URL → 出网守卫拒绝且零出网', async () => {
    const ep = endpointOf({ id: 'https://evil.example.com/v1' });
    const h = harnessOf({ endpoint: ep });
    await expect(drain(streamChat(h.deps, requestOf({ endpointId: ep.id }), new AbortController().signal))).rejects.toMatchObject({
      code: 'ASTER-MODEL-EGRESS-DENIED',
    });
    expect(h.transport.calls.length).toBe(0);
  });

  it('白名单外 host → 拒绝且零出网', async () => {
    const ep = endpointOf({ baseUrl: 'https://evil.example.com/v1' });
    const h = harnessOf({ endpoint: ep });
    await expect(drain(streamChat(h.deps, requestOf({ endpointId: ep.id }), new AbortController().signal))).rejects.toMatchObject({
      code: 'ASTER-MODEL-EGRESS-DENIED',
    });
    expect(h.transport.calls.length).toBe(0);
  });

  it('端点禁用 → 拒绝且零出网', async () => {
    const ep = endpointOf({ enabled: false });
    const h = harnessOf({ endpoint: ep });
    await expect(drain(streamChat(h.deps, requestOf({ endpointId: ep.id }), new AbortController().signal))).rejects.toMatchObject({
      code: 'ASTER-MODEL-ENDPOINT-UNKNOWN',
    });
    expect(h.transport.calls.length).toBe(0);
  });
});

describe('密钥不落日志 / 诊断包 / 异常对象（走真实适配器链路）', () => {
  it('上游把 sk- 密钥回显在传输异常消息中：异常与日志均无明文', async () => {
    const h = harnessOf({ secret: SECRET, transport: { fail: new Error(`invalid key ${SECRET} for endpoint`) } });
    // 用真实适配器替换假适配器，让 classifyThrown + sanitizeErrorMessage 真正生效
    const deps = { ...h.deps, adapters: { create: () => createDeepSeekAdapter(h.deps.transport) as never } };
    let caught: any = null;
    try {
      await drain(streamChat(deps as never, requestOf(), new AbortController().signal));
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBeNull();
    expect(String(caught.message)).not.toContain(SECRET);
    expect(JSON.stringify({ ...caught })).not.toContain(SECRET);
    const serializedLogs = JSON.stringify(h.logs);
    expect(serializedLogs).not.toContain(SECRET);
    // 日志仍保留可诊断的分类信息
    expect(serializedLogs).toContain('ASTER-MODEL-UNKNOWN');
  });

  it('上游 401 响应体回显密钥：分类正确且消息已脱敏', async () => {
    const h = harnessOf({
      secret: SECRET,
      transport: {
        status: 401,
        bodyText: JSON.stringify({ error: { message: `Incorrect API key provided: ${SECRET}` } }),
      },
    });
    const deps = { ...h.deps, adapters: { create: () => createDeepSeekAdapter(h.deps.transport) as never } };
    let caught: any = null;
    try {
      await drain(streamChat(deps as never, requestOf(), new AbortController().signal));
    } catch (e) {
      caught = e;
    }
    expect(caught?.code).toBe('ASTER-MODEL-AUTH');
    expect(caught?.retryableHint).toBe(false);
    expect(String(caught.message)).not.toContain(SECRET);
    expect(JSON.stringify(h.logs)).not.toContain(SECRET);
  });

  it('诊断包扫描：0 明文才可外发', async () => {
    const h = harnessOf({ secret: SECRET });
    const bundle = createDiagnosticsBundle({
      generatedAt: 0,
      endpoints: [{ id: 'dep.deepseek', provider: 'deepseek', model: 'deepseek-chat', host: 'api.deepseek.com', enabled: true }],
      usage: [],
      logs: h.logs as never,
      secretStorageMode: 'keychain',
    });
    expect(countPlaintextSecrets(bundle, [SECRET])).toBe(0);
    expect(JSON.stringify(bundle)).not.toContain(SECRET);
  });

  it('【边界事实】非 sk- 前缀的自有密钥被上游回显时，pattern 脱敏覆盖不到', () => {
    const plain = 'PLAINSECRETabcdefg';
    const err = createGatewayError({ code: 'ASTER-MODEL-AUTH', message: `invalid token ${plain}` });
    // 记录事实：sanitizeErrorMessage 只按 pattern 处理，value-based redactSecrets 未接入错误路径
    expect(err.message.includes(plain)).toBe(true);
    expect(sanitizeErrorMessage(`invalid token ${plain}`)).toContain(plain);
    // 但 value-based 工具函数本身可用（说明是「未接线」而非「无能力」）
    expect(JSON.stringify(redactSecrets({ m: `x ${plain}` }, [plain]))).not.toContain(plain);
  });

  it('【边界事实】Bearer 值即使不是 sk- 前缀也会被脱敏', () => {
    expect(sanitizeErrorMessage('Authorization: Bearer PLAINSECRETabcdefg')).not.toContain('PLAINSECRETabcdefg');
  });
});
