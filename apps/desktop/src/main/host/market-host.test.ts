/**
 * M1 市场宿主许可判定用例（P0b-AC-14）。
 *
 * 覆盖：无许可组织（网关 `/market/plugins` 过滤后条目不可见）直接调用 `market.invoke`
 * 必须回 `ASTER-MKT-NOT-ENTITLED`，且不得进入插件宿主执行。
 *
 * 作者：Sam（@sam）
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAppError } from '@aster/contracts';
import type { ExtensionHost } from '@aster/extension-host';
import { createMarketHost } from './market-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

/** 最小插件宿主替身：记录调用次数，用于断言拒绝发生在宿主之前 */
function hostStub(): { host: ExtensionHost; invokeCalls: () => number } {
  let invokeCalls = 0;
  const host = {
    list: async () => [],
    install: async () => {
      throw new Error('install 不应被调用');
    },
    invoke: async () => {
      invokeCalls += 1;
      throw new Error('invoke 不应被调用');
    },
  } as unknown as ExtensionHost;
  return { host, invokeCalls: () => invokeCalls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('market.invoke 许可判定', () => {
  it('无许可时拒绝调用并返回 ASTER-MKT-NOT-ENTITLED', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const { host, invokeCalls } = hostStub();
    const market = createMarketHost({
      gatewayBaseUrl: 'http://127.0.0.1:8792',
      tokenProvider: () => 'session-token',
      extensionHost: host,
      catalogSourceDir: '/tmp/not-used',
    });

    const error = await market
      .invoke(
        { traceId: TRACE_ID, packageId: 'pc.plugin.hello', commandId: 'greet' },
        new AbortController().signal,
      )
      .then(
        () => null,
        (cause: unknown) => cause,
      );

    if (!isAppError(error)) {
      throw error;
    }
    expect(error.code).toBe('ASTER-MKT-NOT-ENTITLED');
    // 许可判定必须先于宿主执行：条目不可见时插件一次都不应被调用
    expect(invokeCalls()).toBe(0);
    expect(calls).toEqual(['http://127.0.0.1:8792/market/plugins']);
  });
});
