/**
 * M3 第二轮复验 · BI-2 自建反例：malformed_chunk / slow_first_byte / 控制面白名单。
 * 作者：Sam（@sam）
 */
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDeepSeekAdapter, createHttpTransport, classifyThrown } from '@aster/model-provider';
import { startModelMockServer } from '../../packages/model-provider/test/mock-server.js';
import { contextOf, endpointOf, requestOf } from '../../packages/model-provider/test/support.js';
import { MockIdentityService } from '../../services/identity/src/mock-service.js';
import { loadProfile } from '../../services/identity/src/profile.js';

const DEEPSEEK_DIR = fileURLToPath(new URL('../../fixtures/mock/model.deepseek-v1/', import.meta.url));
const PRIVATE_DIR = fileURLToPath(new URL('../../fixtures/mock/model.private-v1/', import.meta.url));

async function collect(iterable: AsyncIterable<unknown>): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for await (const event of iterable) out.push(event as Record<string, unknown>);
  return out;
}

async function inject(
  url: string,
  target: string,
  type: string,
  params: Record<string, unknown> = {},
): Promise<Response> {
  return fetch(`${url}/__mock/control/fault`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target, type, params }),
  });
}

describe('BI-2 malformed_chunk 按次消费', () => {
  it('第一回合抛 STREAM-MALFORMED，第二回合正常 stop', async () => {
    const server = await startModelMockServer(DEEPSEEK_DIR);
    try {
      const endpoint = endpointOf({ baseUrl: `${server.url}/v1` });
      const request = requestOf({ endpointId: 'dep.deepseek' });
      const adapter = createDeepSeekAdapter(createHttpTransport());

      const bad = await inject(server.url, 'model.deepseek', 'malformed_chunk', { afterFrames: 1 });
      expect(bad.status).toBe(200);

      const providerRequest = adapter.buildRequest(request, endpoint);
      const response = await createHttpTransport().open(providerRequest, new AbortController().signal);
      if (response.body === null) throw new Error('响应无 body');
      await expect(collect(adapter.parseStream(response.body, contextOf().ctx))).rejects.toMatchObject({
        code: 'ASTER-MODEL-STREAM-MALFORMED',
      });

      // 故障按次消费：队列已空
      const state = (await (await fetch(`${server.url}/__mock/state`)).json()) as { faults: unknown[] };
      expect(state.faults).toHaveLength(0);

      const providerRequest2 = adapter.buildRequest(request, endpoint);
      const response2 = await createHttpTransport().open(providerRequest2, new AbortController().signal);
      if (response2.body === null) throw new Error('响应无 body');
      const events = await collect(adapter.parseStream(response2.body, contextOf().ctx));
      expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
    } finally {
      await server.close();
    }
  });
});

describe('BI-2 slow_first_byte', () => {
  it('delayMs=500 + 200ms 超时：200ms 内无首字节，总耗时 <500ms', async () => {
    const server = await startModelMockServer(DEEPSEEK_DIR);
    try {
      const endpoint = endpointOf({ baseUrl: `${server.url}/v1` });
      const request = requestOf({ endpointId: 'dep.deepseek' });
      const adapter = createDeepSeekAdapter(createHttpTransport());
      await inject(server.url, 'model.deepseek', 'slow_first_byte', { delayMs: 500 });

      const started = Date.now();
      let caught: unknown;
      try {
        await createHttpTransport().open(
          adapter.buildRequest(request, endpoint),
          AbortSignal.timeout(200),
        );
      } catch (error) {
        caught = error;
      }
      const elapsed = Date.now() - started;
      expect(caught).toBeDefined();
      expect(classifyThrown(caught).code).toBe('ASTER-MODEL-TIMEOUT');
      expect(classifyThrown(caught).retryableHint).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(190);
      expect(elapsed).toBeLessThan(500);
    } finally {
      await server.close();
    }
  });

  it('不传 delayMs 时回读 timing.json 的 slowFirstByteMs', async () => {
    const server = await startModelMockServer(DEEPSEEK_DIR);
    try {
      const endpoint = endpointOf({ baseUrl: `${server.url}/v1` });
      const request = requestOf({ endpointId: 'dep.deepseek' });
      const adapter = createDeepSeekAdapter(createHttpTransport());
      await inject(server.url, 'model.deepseek', 'slow_first_byte');
      await expect(
        createHttpTransport().open(adapter.buildRequest(request, endpoint), AbortSignal.timeout(100)),
      ).rejects.toBeTruthy();
      const state = (await (await fetch(`${server.url}/__mock/state`)).json()) as {
        lastDelayMs: number;
      };
      const timing = JSON.parse(
        (await import('node:fs')).readFileSync(`${DEEPSEEK_DIR}/timing.json`, 'utf8'),
      ) as { slowFirstByteMs: number };
      expect(timing.slowFirstByteMs).toBe(30000);
      expect(state.lastDelayMs).toBe(timing.slowFirstByteMs);
    } finally {
      await server.close();
    }
  });
});

describe('BI-2 控制面 target 白名单', () => {
  it('两个模型端点侧向交叉 + 未知类型 + 身份流式故障均 400，且队列为空', async () => {
    const deepseek = await startModelMockServer(DEEPSEEK_DIR);
    const priv = await startModelMockServer(PRIVATE_DIR);
    try {
      const cases: Array<[string, string, string]> = [
        [deepseek.url, 'model.private', 'rate_limit'],
        [priv.url, 'model.deepseek', 'rate_limit'],
        [deepseek.url, 'model.deepseek', 'not_a_fault'],
        [deepseek.url, 'identity', 'malformed_chunk'],
      ];
      for (const [url, target, type] of cases) {
        const response = await fetch(`${url}/__mock/control/fault`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ target, type }),
        });
        expect(response.status).toBe(400);
        const state = (await (await fetch(`${url}/__mock/state`)).json()) as { faults: unknown[] };
        expect(state.faults).toHaveLength(0);
      }

      // 被拒后业务请求不受影响
      const endpoint = endpointOf({ baseUrl: `${deepseek.url}/v1` });
      const adapter = createDeepSeekAdapter(createHttpTransport());
      const response = await createHttpTransport().open(
        adapter.buildRequest(requestOf({ endpointId: 'dep.deepseek' }), endpoint),
        new AbortController().signal,
      );
      if (response.body === null) throw new Error('响应无 body');
      const events = await collect(adapter.parseStream(response.body, contextOf().ctx));
      expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });

      // 身份控制面：流式故障显式拒绝，且队列为空
      const profile = loadProfile();
      const identity = new MockIdentityService({ profile, clock: { now: () => Date.now() } });
      for (const type of ['malformed_chunk', 'slow_first_byte']) {
        const result = identity.handle({
          method: 'POST',
          path: '/__mock/control/fault',
          body: { target: profile.depId, type },
        });
        expect(result.status).toBe(400);
        expect((result.body as { code: string }).code).toBe('MOCK-CONTROL-FAULT-NOT-APPLICABLE');
      }
      expect(identity.state()['faults']).toEqual([]);
      // 业务请求不受影响
      const qr = identity.handle({
        method: 'POST',
        path: '/auth/dingtalk/qrcode',
        body: { deviceId: 'dev-1', state: 's', codeChallenge: 'c', redirectUri: 'http://x/cb' },
      });
      expect(qr.status).toBe(200);
    } finally {
      await Promise.all([deepseek.close(), priv.close()]);
    }
  });
});
