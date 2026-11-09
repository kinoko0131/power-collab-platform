/**
 * 市场对远端响应与写入上限的边界用例（安全审查 H-4）。
 *
 * 与被测方对齐两件事：
 * 1. 任何未过 schema 的目录响应，都不得驱动许可判定、UI 或下载；
 * 2. 落盘上限由宿主自己决定（64 MiB），服务端声明值只能压低、不能抬高。
 *
 * 作者：Sam（@sam）
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAppError } from '@aster/contracts';
import type { ExtensionHost } from '@aster/extension-host';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketHost } from '../host/market-host.js';
import { downloadArtifact } from '../host/market-download.js';
import { MARKET_ARTIFACT_MAX_BYTES } from './remote-catalog.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const PACKAGE_ID = 'pc.plugin.hello';

function hostStub(): ExtensionHost {
  return {
    list: async () => [],
    install: async () => {
      throw new Error('install 不应被调用');
    },
  } as unknown as ExtensionHost;
}

function marketWithCatalog(body: unknown, calls: string[]) {
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const target = String(url);
    calls.push(target);
    const isArtifact = target.endsWith('.astpack');
    return new Response(isArtifact ? 'not-reached' : JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return createMarketHost({
    gatewayBaseUrl: 'http://127.0.0.1:8792',
    tokenProvider: () => 'session-token',
    extensionHost: hostStub(),
    catalogSourceDir: '/tmp/not-used',
    downloadRoot: '/tmp/not-used-either',
  });
}

async function expectMarketReject(action: Promise<unknown>): Promise<void> {
  const error = await action.then(
    (value) => new Error(`恶意响应未被拒绝：${JSON.stringify(value)}`),
    (cause: unknown) => cause,
  );
  expect(isAppError(error)).toBe(true);
  if (!isAppError(error)) throw error;
  expect(error.code).toBe('ASTER-MKT-INSTALL-FAILED');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('市场目录响应必须过 schema', () => {
  it('条目带未知字段时 list 整体拒绝，不部分放行', async () => {
    const calls: string[] = [];
    const market = marketWithCatalog(
      {
        items: [
          { id: PACKAGE_ID, name: 'x', version: '1.0.0', summary: '', smuggledField: '注入 UI' },
        ],
      },
      calls,
    );
    await expectMarketReject(market.list({ traceId: TRACE_ID }, new AbortController().signal));
  });

  it('响应体不是约定 JSON（HTML/数组）时拒绝', async () => {
    for (const body of [{ items: 'html-snippet' }, [1, 2, 3], { result: [] }]) {
      const calls: string[] = [];
      const market = marketWithCatalog(body, calls);
      await expectMarketReject(market.list({ traceId: TRACE_ID }, new AbortController().signal));
    }
  });

  it('服务端声明 bytes=1e15 的条目被拒在目录层：下载请求一次都不发出', async () => {
    const calls: string[] = [];
    const market = marketWithCatalog(
      {
        items: [
          {
            id: PACKAGE_ID,
            name: 'Big',
            version: '1.0.0',
            summary: '',
            artifact: {
              url: '/packages/pkg.astpack',
              sha256: 'a'.repeat(64),
              bytes: 1e15,
            },
          },
        ],
      },
      calls,
    );
    await expectMarketReject(
      market.download({ traceId: TRACE_ID, packageId: PACKAGE_ID }, new AbortController().signal),
    );
    expect(calls.filter((call) => call.endsWith('.astpack'))).toEqual([]);
  });
});

describe('宿主下载天花板不依赖服务端声明', () => {
  /** 造一个「声明 200 MB、实际不产出字节」的响应：只看宿主是否在读体之前按天花板拦下 */
  function responseDeclaring(bytes: number): Response {
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(bytes) }),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      }),
    } as unknown as Response;
  }

  it('调用方传入 maxBytes=1e15 时仍在 64 MiB 处拒绝，且不留半截文件', async () => {
    vi.stubGlobal('fetch', async () =>
      responseDeclaring(MARKET_ARTIFACT_MAX_BYTES + 200 * 1024 * 1024),
    );
    const dir = await mkdtemp(join(tmpdir(), 'mkt-ceiling-'));
    const targetFile = join(dir, 'package.astpack');
    try {
      const error = await downloadArtifact({
        url: 'http://127.0.0.1:8792/packages/pkg.astpack',
        expectedSha256: createHash('sha256').update('').digest('hex'),
        targetFile,
        signal: new AbortController().signal,
        maxBytes: 1e15,
      }).then(
        () => null,
        (cause: unknown) => cause,
      );
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) throw new Error('expected AppError');
      // 拦在天花板（INSTALL-FAILED），而不是读完空包后的摘要不符（INTEGRITY-MISMATCH）
      expect(error.code).toBe('ASTER-MKT-INSTALL-FAILED');
      // 半截文件必须被清掉：拒绝即不留痕
      expect(existsSync(targetFile)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('低于天花板的小包照常下载成功', async () => {
    const payload = Buffer.from('{"schemaVersion":1,"files":{}}', 'utf8');
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) },
        }),
    );
    const dir = await mkdtemp(join(tmpdir(), 'mkt-small-'));
    const targetFile = join(dir, 'package.astpack');
    try {
      const result = await downloadArtifact({
        url: 'http://127.0.0.1:8792/packages/pkg.astpack',
        expectedSha256: createHash('sha256').update(payload).digest('hex'),
        targetFile,
        signal: new AbortController().signal,
        maxBytes: 1e15,
      });
      expect(result.bytes).toBe(payload.byteLength);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
