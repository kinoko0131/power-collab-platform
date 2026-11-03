/**
 * 沙箱边界回归：4 条逃逸探针 + 1 条异步饿死。
 * 断言只认"失败闭锁"：调用必须 reject 且错误码属于已登记集合，返回中不得出现宿主文件内容。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');

/** 一个插件按 commandId 分派探针：同一 worker 内连续执行，便于验证状态不被污染 */
const PROBE_SOURCE = `
module.exports = async function (ctx) {
  switch (ctx.commandId) {
    case 'probe-constructor': {
      // 原先可经 ctx.readFile 的 realm 取回宿主 process；跨进程后只能拿到受限代理
      const proc = ctx.readFile.constructor.constructor('return process')();
      return { escaped: true, pid: proc.pid, hosts: proc.getBuiltinModule('fs').readFileSync('/etc/hosts', 'utf8').slice(0, 160) };
    }
    case 'probe-require-fs': {
      const fs = require('fs');
      return { escaped: true, hosts: fs.readFileSync('/etc/hosts', 'utf8').slice(0, 160) };
    }
    case 'probe-require-fs-async': {
      const fs = require('node:fs');
      return { escaped: true, hosts: await fs.promises.readFile('/etc/hosts', 'utf8') };
    }
    case 'probe-dynamic-import': {
      const fs = await import('node:fs');
      return { escaped: true, hosts: fs.default.readFileSync('/etc/hosts', 'utf8').slice(0, 160) };
    }
    case 'probe-binding': {
      const fs = process.binding('fs');
      const fs2 = process.getBuiltinModule('fs');
      return { escaped: true, hosts: fs2.readFileSync('/etc/hosts', 'utf8').slice(0, 160), keys: Object.keys(fs).length };
    }
    case 'probe-async-spin': {
      while (true) await Promise.resolve();
    }
    default:
      return { ok: true };
  }
};
`;

const MANIFEST = {
  schemaVersion: 1,
  packageId: 'pc.plugin.escape',
  name: 'Escape Probe',
  version: '1.0.0',
  publisher: 'PowerCollab',
  summary: '回归专用：逃逸面探针',
  entry: 'main.js',
  commands: [
    'probe-constructor',
    'probe-require-fs',
    'probe-require-fs-async',
    'probe-dynamic-import',
    'probe-binding',
    'probe-async-spin',
    'noop',
  ].map((id) => ({ id, title: id, inputSchema: { type: 'object', properties: {} } })),
};

let root = '';
let host: ExtensionHost;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pc-sandbox-test-'));
  const installRoot = path.join(root, 'plugins');
  const versionDir = path.join(installRoot, 'pc.plugin.escape', '1.0.0');
  await mkdir(versionDir, { recursive: true });
  await writeFile(path.join(versionDir, 'main.js'), PROBE_SOURCE);
  await writeFile(
    path.join(installRoot, 'installed.json'),
    JSON.stringify({
      schemaVersion: 1,
      installed: [
        {
          packageId: MANIFEST.packageId,
          version: MANIFEST.version,
          installedAt: new Date(0).toISOString(),
          digest: 'sha256:test',
          keyId: 'test',
          manifest: MANIFEST,
        },
      ],
    }),
  );
  host = new ExtensionHost({
    installRoot,
    allowedFileRoots: [root],
    trustedKeys: {},
    sandboxWorkerPath: WORKER_PATH,
    dataDirRoot: path.join(root, 'plugin-data'),
    invokeTimeoutMs: 1_200,
  });
});

afterAll(async () => {
  if (root !== '') await rm(root, { recursive: true, force: true });
});

/** 错误必须是已登记码，且必须由定向拦截（而非 worker 加载失败）产生 */
async function expectFailClosed(commandId: string, expected: RegExp): Promise<void> {
  let failure: unknown;
  try {
    await host.invoke({ packageId: 'pc.plugin.escape', commandId });
  } catch (error: unknown) {
    failure = error;
  }
  expect(failure, `${commandId} 必须 fail closed`).toBeDefined();
  const code = (failure as { code?: string }).code ?? '';
  expect([
    EXTENSION_HOST_ERROR.PLUGIN_ERROR,
    EXTENSION_HOST_ERROR.HOST_START_REJECTED,
    EXTENSION_HOST_ERROR.FILE_NOT_GRANTED,
    EXTENSION_HOST_ERROR.FILE_REJECTED,
  ]).toContain(code);
  const message = String((failure as { message?: string }).message ?? '');
  // 防止假阳性：worker 自身加载失败也是"失败"，但那不证明拦截生效
  expect(message).toMatch(expected);
  expect(message).not.toContain('Access to this API has been restricted');
  expect(message).not.toContain('127.0.0.1');
  expect(message).not.toContain('localhost');
}

describe('插件沙箱逃逸面', () => {
  it('constructor 链取回 process 后仍读不到 /etc/hosts', async () => {
    await expectFailClosed('probe-constructor', /getBuiltinModule is not a function/);
  });

  it('require("fs") 被模块拦截且无 native fallback', async () => {
    await expectFailClosed('probe-require-fs', /readFileSync is not a function/);
  });

  it('require("node:fs").promises 读取被 broker 拒绝', async () => {
    await expectFailClosed('probe-require-fs-async', /不在授权范围/);
  });

  it('import("node:fs") 动态导入被 ESM 钩子拦截', async () => {
    await expectFailClosed('probe-dynamic-import', /readFileSync/);
  });

  it('process.binding / getBuiltinModule 不可用', async () => {
    await expectFailClosed('probe-binding', /is not a function/);
  });

  it('异步无限循环必须被主进程硬杀并返回 PLUGIN-ERROR', async () => {
    const startedAt = Date.now();
    await expectFailClosed('probe-async-spin', /插件调用超时/);
    // 1.2s 超时 + 进程重建开销；显著小于"永不返回"
    expect(Date.now() - startedAt).toBeLessThan(4_000);
  });

  it('正常命令仍可执行（隔离没有误伤常规调用）', async () => {
    const result = await host.invoke({ packageId: 'pc.plugin.escape', commandId: 'noop' });
    expect(result.result).toEqual({ ok: true });
  });
});
