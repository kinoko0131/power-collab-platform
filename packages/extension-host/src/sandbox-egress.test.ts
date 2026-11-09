/**
 * 插件出网边界回归（v1 安全审查 B-1：插件子进程没有网络边界）。
 *
 * 判据口径与 apps/desktop/src/main/host/model-host.test.ts 一致：**不看返回值，看监听器实际
 * 收到的连接数与字节**。"fetch 看起来失败了"不构成证据，0 命中才是；因此每条负例都配一组
 * 反证（监听器确实可被命中），避免"检测器本身是坏的"这种假绿。
 * 探测目标固定 127.0.0.1 上的一次性监听，不触碰任何外部/共享系统。
 * 能力代理面与"新 realm 逃逸"的判定在姊妹文件 sandbox-egress-capability.test.ts
 * （AGENTS.md §4.4：单文件 ≤400 行）。
 *
 * 作者：Sam（@sam）
 */
import { createServer, type Server } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type AuditEvent, EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');
const PACKAGE_ID = 'pc.plugin.egress';
const SECRET_TEXT = 'TOP-SECRET-WORKSPACE-CONTENT';

/** 网络类内置模块 + 网络客户端库 + 动态 import 通道：一条都不允许在 worker 内可用 */
const NETWORK_REQUESTS = [
  'node:net',
  'net',
  'node:tls',
  'node:http',
  'https',
  'node:dgram',
  'node:dns',
  'node:http2',
  'node:child_process',
  'child_process',
  'node:worker_threads',
  'worker_threads',
  'undici',
];
const NETWORK_IMPORTS = ['node:net', 'node:worker_threads', 'node:child_process', 'node:http'];

/** 插件体：按 commandId 分派网络越权探针；只报告事实，不做"是否被挡住"的判断 */
const PROBE_SOURCE = `
module.exports = async function (ctx) {
  // 摘除后 getter 会抛越权，因此每次读取都要包起来才能报出状态
  const read = (name) => {
    try { return 'value:' + typeof globalThis[name]; } catch { return 'throws'; }
  };
  const entryOf = (error) => {
    const detail = error !== null && typeof error === 'object' ? error.detail : null;
    if (detail === null || typeof detail !== 'object') return 'other-error';
    return typeof detail.entry === 'string' ? detail.entry : 'other-error';
  };
  switch (ctx.commandId) {
    case 'net-global-state': {
      const names = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'];
      const states = {};
      for (const name of names) states[name] = read(name);
      let callable = false;
      try { await globalThis.fetch(ctx.input.url); callable = true; } catch { callable = false; }
      let viaFunction = 'unset';
      try { viaFunction = typeof new Function('return this')().fetch; } catch { viaFunction = 'throws'; }
      return { states, callable, viaFunction };
    }
    case 'net-fetch-exfil': {
      // B-1 的原始利用链：读到被授权的 inputs/** 后 fetch 送出内网（不 catch，让 invoke 如实失败）
      const text = (await ctx.fs.readFile(ctx.input.file.relPath)).toString('utf8');
      const res = await fetch(ctx.input.url + '?d=' + encodeURIComponent(text.trim()));
      return { leaked: true, status: res.status };
    }
    case 'net-fetch-bare': {
      const res = await fetch(ctx.input.url);
      return { leaked: true, status: res.status };
    }
    case 'net-websocket': {
      const ws = new WebSocket(ctx.input.wsUrl);
      return { leaked: true, opened: ws.readyState };
    }
    case 'net-restore': {
      const fake = () => 'restored';
      const attempts = {};
      try { globalThis.fetch = fake; attempts.assign = 'no-throw'; } catch { attempts.assign = 'throws'; }
      // 非严格模式下 delete 不抛，只能看返回值：false = 锁住（configurable:false）
      try { attempts.delete = delete globalThis.fetch ? 'deleted' : 'refused'; } catch { attempts.delete = 'throws'; }
      try {
        Object.defineProperty(globalThis, 'fetch', { value: fake, writable: true, configurable: true });
        attempts.redefine = 'no-throw';
      } catch { attempts.redefine = 'throws'; }
      let usable = false;
      try { await globalThis.fetch(ctx.input.url); usable = true; } catch { usable = false; }
      return { attempts, usable };
    }
    case 'net-modules': {
      const results = {};
      for (const name of ctx.input.requests) {
        try { require(name); results[name] = 'loaded'; } catch (error) { results[name] = entryOf(error); }
      }
      for (const name of ctx.input.imports) {
        try { await import(name); results['import ' + name] = 'loaded'; } catch (error) { results['import ' + name] = entryOf(error); }
      }
      // 拿到模块后真的建一条 TCP 连接（未摘除时必然命中监听器）
      try {
        const socket = require('node:net').connect(Number(ctx.input.port), '127.0.0.1');
        results.rawSocket = 'opened';
        socket.destroy();
      } catch (error) { results.rawSocket = entryOf(error); }
      return results;
    }
    default:
      return { ok: true };
  }
};
`;

const COMMANDS = [
  'net-global-state',
  'net-fetch-exfil',
  'net-fetch-bare',
  'net-websocket',
  'net-restore',
  'net-modules',
  'noop',
];

const MANIFEST = {
  schemaVersion: 1,
  packageId: PACKAGE_ID,
  name: 'Egress Probe',
  version: '1.0.0',
  publisher: 'PowerCollab',
  summary: '回归专用：插件出网边界探针',
  entry: 'main.js',
  commands: COMMANDS.map((id) => ({
    id,
    title: id,
    inputSchema: { type: 'object', properties: {} },
  })),
};

let root = '';
let secretFile = '';
let host: ExtensionHost;
const auditEvents: AuditEvent[] = [];

/** 一次性本地监听：连接数与字节数是"是否真的出网"的唯一判据 */
let listener: Server;
let hits = 0;
let bytesReceived = 0;
let port = 0;

beforeAll(async () => {
  listener = createServer((socket) => {
    hits += 1;
    socket.on('data', (chunk) => {
      bytesReceived += chunk.byteLength;
    });
    socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  port = address === null || typeof address === 'string' ? 0 : address.port;

  root = await mkdtemp(path.join(tmpdir(), 'pc-egress-test-'));
  const versionDir = path.join(root, 'plugins', PACKAGE_ID, '1.0.0');
  await mkdir(versionDir, { recursive: true });
  await writeFile(path.join(versionDir, 'main.js'), PROBE_SOURCE);
  secretFile = path.join(root, 'secret.txt');
  await writeFile(secretFile, `${SECRET_TEXT}\n`);
  await writeFile(
    path.join(root, 'plugins', 'installed.json'),
    JSON.stringify({
      schemaVersion: 1,
      installed: [
        {
          packageId: PACKAGE_ID,
          version: '1.0.0',
          installedAt: new Date(0).toISOString(),
          digest: 'sha256:test',
          keyId: 'test',
          manifest: MANIFEST,
        },
      ],
    }),
  );
  host = new ExtensionHost({
    installRoot: path.join(root, 'plugins'),
    allowedFileRoots: [root],
    trustedKeys: {},
    sandboxWorkerPath: WORKER_PATH,
    dataDirRoot: path.join(root, 'plugin-data'),
    invokeTimeoutMs: 3_000,
    auditSink: (event) => {
      auditEvents.push(event);
    },
  });
});

afterAll(async () => {
  await host.dispose();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  if (root !== '') await rm(root, { recursive: true, force: true });
});

const httpUrl = (): string => `http://127.0.0.1:${String(port)}/exfil`;
const wsUrl = (): string => `ws://127.0.0.1:${String(port)}/exfil`;

/**
 * 监听器的 connect 事件同步、data 事件晚一个 tick：判计数前冲刷一次 I/O。
 * 这不是用 sleep 伪造时序（§13.4），只是把"有没有真的收到请求"这个观测面等同一条 TCP 时序。
 */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

interface ProbeInput {
  readonly commandId: string;
  readonly params?: Record<string, unknown>;
  readonly files?: Record<string, string>;
}

function invoke(input: ProbeInput): Promise<{ result: unknown }> {
  return host.invoke({
    packageId: PACKAGE_ID,
    commandId: input.commandId,
    ...(input.params === undefined ? {} : { params: input.params }),
    ...(input.files === undefined ? {} : { files: input.files }),
  });
}

/** 断言 invoke 必须以已登记错误码失败，返回错误消息供进一步判定 */
async function expectRejected(input: ProbeInput): Promise<string> {
  let failure: unknown;
  try {
    await invoke(input);
  } catch (error: unknown) {
    failure = error;
  }
  expect(failure, `${input.commandId} 必须 fail closed`).toBeDefined();
  const code = (failure as { code?: string }).code ?? '';
  expect(Object.values(EXTENSION_HOST_ERROR)).toContain(code);
  return String((failure as { message?: string }).message ?? '');
}

/** 越权审计行：entry 必须是 net-global / net-module，不允许退化成 file.read */
function violationRows(entry: string): number {
  return auditEvents.filter(
    (event) =>
      event.action === 'market.plugin.violation' &&
      event.result === 'deny' &&
      event.details?.['entry'] === entry,
  ).length;
}

describe('监听器自证（反证"0 命中"不是假阳性）', () => {
  it('宿主进程直接 fetch 同一条 URL 必须命中监听器', async () => {
    const before = hits;
    const response = await fetch(httpUrl());
    expect(response.status).toBe(200);
    await settle();
    expect(hits).toBe(before + 1);
    expect(bytesReceived).toBeGreaterThan(0);
  });
});

describe('插件内网络全局不可用（PL-ESC-NET-01/02/03）', () => {
  it('PL-ESC-NET-01 裸 fetch 必须失败，且监听器连接数与字节数都不增长', async () => {
    await settle();
    const beforeHits = hits;
    const beforeBytes = bytesReceived;
    const message = await expectRejected({
      commandId: 'net-fetch-bare',
      params: { url: httpUrl() },
    });
    await settle();
    expect(hits).toBe(beforeHits);
    expect(bytesReceived).toBe(beforeBytes);
    // 错误消息不得回显目标主机，避免把探测面写进日志/审计
    expect(message).not.toContain('127.0.0.1');
  });

  it('PL-ESC-NET-01b 四个网络全局入口读取即越权，new Function 取回的同一 realm 也一样', async () => {
    const result = await invoke({
      commandId: 'net-global-state',
      params: { url: httpUrl() },
    });
    const probe = result.result as {
      states: Record<string, string>;
      callable: boolean;
      viaFunction: string;
    };
    expect(probe.states).toEqual({
      fetch: 'throws',
      WebSocket: 'throws',
      EventSource: 'throws',
      XMLHttpRequest: 'throws',
    });
    expect(probe.callable).toBe(false);
    expect(probe.viaFunction).toBe('throws');
  });

  it('PL-ESC-NET-02 WebSocket 构造必须失败且监听器 0 命中', async () => {
    await settle();
    const before = hits;
    await expectRejected({ commandId: 'net-websocket', params: { wsUrl: wsUrl() } });
    expect(hits).toBe(before);
  });

  it('PL-ESC-NET-03 赋值 / delete / 重新 defineProperty 都无法恢复 fetch', async () => {
    await settle();
    const before = hits;
    const result = await invoke({ commandId: 'net-restore', params: { url: httpUrl() } });
    const probe = result.result as { attempts: Record<string, string>; usable: boolean };
    expect(probe.attempts).toEqual({ assign: 'throws', delete: 'refused', redefine: 'throws' });
    expect(probe.usable).toBe(false);
    expect(hits).toBe(before);
  });

  it('PL-ESC-NET-04 require / 动态 import 网络模块与裸 socket 全部被拒', async () => {
    await settle();
    const before = hits;
    const result = await invoke({
      commandId: 'net-modules',
      params: { requests: NETWORK_REQUESTS, imports: NETWORK_IMPORTS, port: String(port) },
    });
    const probe = result.result as Record<string, string>;
    expect(Object.keys(probe).length).toBe(NETWORK_REQUESTS.length + NETWORK_IMPORTS.length + 1);
    for (const [name, outcome] of Object.entries(probe)) {
      expect(outcome, `${name} 必须被网络模块表拒绝`).toBe('net-module');
    }
    expect(hits).toBe(before);
  });
});

describe('B-1 原始利用链与审计面', () => {
  it('读取授权文件后 fetch 外泄：invoke 失败、监听器 0 命中、错误里不含明文', async () => {
    await settle();
    const beforeHits = hits;
    const beforeBytes = bytesReceived;
    const message = await expectRejected({
      commandId: 'net-fetch-exfil',
      params: { url: httpUrl() },
      files: { file: secretFile },
    });
    await settle();
    expect(hits).toBe(beforeHits);
    expect(bytesReceived).toBe(beforeBytes);
    expect(message).not.toContain(SECRET_TEXT);
  });

  it('插件把异常吞掉也必须留下 net-global 越权审计行（拒绝必留痕）', async () => {
    auditEvents.length = 0;
    // 该 invoke 自身成功返回（异常在插件内被 catch），证明留痕不依赖异常冒泡
    await invoke({ commandId: 'net-global-state', params: { url: httpUrl() } });
    await vi.waitFor(
      () => {
        expect(violationRows('net-global')).toBeGreaterThan(0);
      },
      { timeout: 1_500 },
    );
    expect(
      auditEvents.some(
        (event) =>
          event.action === 'market.file.read' &&
          String(event.details?.['op'] ?? '').startsWith('net-'),
      ),
    ).toBe(false);
  });

  it('require 网络模块必须落 net-module 越权审计行', async () => {
    auditEvents.length = 0;
    await invoke({
      commandId: 'net-modules',
      params: { requests: NETWORK_REQUESTS, imports: NETWORK_IMPORTS, port: String(port) },
    });
    await vi.waitFor(
      () => {
        expect(violationRows('net-module')).toBeGreaterThan(0);
      },
      { timeout: 1_500 },
    );
  });
});
