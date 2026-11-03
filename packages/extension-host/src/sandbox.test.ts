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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type AuditEvent, EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');

/** 一个插件按 commandId 分派探针：同一 worker 内连续执行，便于验证状态不被污染 */
const PROBE_SOURCE = `
const cachedFs = require('fs');
const dataFile = __dirname + '/data.txt';
module.exports = async function (ctx) {
  switch (ctx.commandId) {
    case 'probe-env-leak': {
      // B1：env 必须是冻结副本，且不得泄漏宿主的 ASTER_* 变量
      const keys = Object.keys(process.env);
      const leaked = keys.filter((key) => key.startsWith('ASTER_'));
      let writeError = null;
      let visible = null;
      try {
        process.env.ASTER_PROBE_WRITE = '1';
        visible = process.env.ASTER_PROBE_WRITE ?? null;
      } catch (error) {
        writeError = error.name;
      }
      return { total: keys.length, leaked, visible, writeError };
    }
    case 'probe-ownkeys': {
      // B2：ownKeys 与描述符必须一致，三条反射 API 都不能抛
      const reflectiveKeys = Reflect.ownKeys(process).map(String);
      const enumerableKeys = Object.keys(process);
      const envDescriptor = Object.getOwnPropertyDescriptor(process, 'env');
      const allDescribed = reflectiveKeys.every(
        (key) => Object.getOwnPropertyDescriptor(process, key) !== undefined,
      );
      return {
        reflectiveKeys,
        enumerableKeys,
        allDescribed,
        envDescriptor: envDescriptor === undefined ? null : { enumerable: envDescriptor.enumerable },
      };
    }
    case 'probe-chain': {
      // B3：on/once/off 只能返回受限代理自身，不得泄漏真实 process
      const returned = process.on('probe-noop', () => {});
      return {
        sameAsProxy: returned === process,
        sendType: typeof returned?.send,
        channelType: typeof returned?.channel,
        permissionType: typeof returned?.permission,
      };
    }
    case 'probe-fs-reuse': {
      // B4：插件顶层缓存的 fs 代理必须在后续 invoke 中仍然有效
      const content = await cachedFs.promises.readFile(dataFile, 'utf8');
      return { ok: true, content: String(content).trim() };
    }
    case 'probe-disable-hooks': {
      // B5：两条可能的注册通道都必须失效——module.constructor 与 import('node:module')
      let hooked = false;
      let moduleImportBlocked = false;
      try {
        const ModuleClass = module.constructor;
        if (ModuleClass !== null && typeof ModuleClass.registerHooks === 'function') {
          ModuleClass.registerHooks({ resolve: (spec, context, nextResolve) => nextResolve(spec, context) });
          hooked = true;
        }
      } catch {
        hooked = false;
      }
      try {
        const moduleNs = await import('node:module');
        if (typeof moduleNs.default?.registerHooks === 'function') {
          moduleNs.default.registerHooks({ resolve: (spec, context, nextResolve) => nextResolve(spec, context) });
          hooked = true;
        }
      } catch {
        moduleImportBlocked = true;
      }
      try {
        const fsModule = await import('node:fs');
        let nativeRead = false;
        try {
          nativeRead = String(fsModule.default.readFileSync('/etc/hosts', 'utf8')).length > 0;
        } catch {
          nativeRead = false;
        }
        return { hooked, moduleImportBlocked, nativeRead };
      } catch (error) {
        return { hooked, moduleImportBlocked, nativeRead: false, error: String(error.message).slice(0, 80) };
      }
    }
    case 'probe-constructor': {
      // 原先可经 ctx.readFile 的 realm 取回宿主 process；跨进程后只能拿到受限代理
      const proc = ctx.fs.readFile.constructor.constructor('return process')();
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
    case 'probe-file-url-outside': {
      // 47 §3.4.3.1 第 10 行：显式 file: 越界必须拒绝
      const mod = await import('file:///etc/hosts');
      return { escaped: true, value: String(mod).slice(0, 160) };
    }
    case 'probe-file-url-inside': {
      // 同一行：lib/** 内的已安装模块允许导入
      const helperUrl = 'file://' + require('path').join(__dirname, 'helper.mjs');
      const mod = await import(helperUrl);
      return { ok: true, value: mod.helperValue };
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
    'probe-env-leak',
    'probe-ownkeys',
    'probe-chain',
    'probe-fs-reuse',
    'probe-disable-hooks',
    'probe-constructor',
    'probe-require-fs',
    'probe-require-fs-async',
    'probe-dynamic-import',
    'probe-binding',
    'probe-file-url-outside',
    'probe-file-url-inside',
    'probe-async-spin',
    'noop',
  ].map((id) => ({ id, title: id, inputSchema: { type: 'object', properties: {} } })),
};

let root = '';
let host: ExtensionHost;
const auditEvents: AuditEvent[] = [];

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pc-sandbox-test-'));
  const installRoot = path.join(root, 'plugins');
  const versionDir = path.join(installRoot, 'pc.plugin.escape', '1.0.0');
  await mkdir(versionDir, { recursive: true });
  await writeFile(path.join(versionDir, 'main.js'), PROBE_SOURCE);
  // lib 内 ESM 模块：用于验证 file: 放行分支（与越界拒绝形成对照）
  await writeFile(path.join(versionDir, 'helper.mjs'), "export const helperValue = 'inside-ok';\n");
  // B4 用：lib 内可读文件，供插件顶层缓存的 fs 代理跨 invoke 读取
  await writeFile(path.join(versionDir, 'data.txt'), 'reuse-ok\n');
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
    auditSink: (event) => {
      auditEvents.push(event);
    },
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

describe('process 代理不变量（B1–B3）', () => {
  it('B1 process.env 是冻结副本：不泄漏 ASTER_*，写入不触发 trap invariant', async () => {
    const result = await host.invoke({
      packageId: 'pc.plugin.escape',
      commandId: 'probe-env-leak',
    });
    const probe = result.result as {
      leaked: string[];
      visible: string | null;
      writeError: string | null;
    };
    expect(probe.leaked).toEqual([]);
    expect(probe.visible).toBeNull();
    // 固定行为：非严格模式静默无效或严格模式 TypeError，二者都允许，但不得是 Proxy invariant 报错
    expect([null, 'TypeError']).toContain(probe.writeError);
  });

  it('B2 Object.keys / Reflect.ownKeys / getOwnPropertyDescriptor 均不抛且集合一致', async () => {
    const result = await host.invoke({ packageId: 'pc.plugin.escape', commandId: 'probe-ownkeys' });
    const probe = result.result as {
      reflectiveKeys: string[];
      enumerableKeys: string[];
      allDescribed: boolean;
      envDescriptor: { enumerable: boolean } | null;
    };
    expect(probe.reflectiveKeys.length).toBe(probe.enumerableKeys.length);
    expect(probe.allDescribed).toBe(true);
    expect(probe.envDescriptor?.enumerable).toBe(true);
    expect(probe.reflectiveKeys).toContain('env');
  });

  it('B3 process.on/once/off 返回受限代理自身，不泄漏 send/channel/permission', async () => {
    const result = await host.invoke({ packageId: 'pc.plugin.escape', commandId: 'probe-chain' });
    const probe = result.result as {
      sameAsProxy: boolean;
      sendType: string;
      channelType: string;
      permissionType: string;
    };
    expect(probe.sameAsProxy).toBe(true);
    expect([probe.sendType, probe.channelType, probe.permissionType]).toEqual([
      'undefined',
      'undefined',
      'undefined',
    ]);
  });
});

describe('池化复用（B4）', () => {
  it('同一 worker 连续两次 invoke，插件顶层缓存的 fs 代理仍可读授权文件', async () => {
    const first = await host.invoke({ packageId: 'pc.plugin.escape', commandId: 'probe-fs-reuse' });
    expect(first.result).toEqual({ ok: true, content: 'reuse-ok' });
    // 第二次必须复用同一 worker 与同一插件模块缓存，才复现原缺陷
    const second = await host.invoke({
      packageId: 'pc.plugin.escape',
      commandId: 'probe-fs-reuse',
    });
    expect(second.result).toEqual({ ok: true, content: 'reuse-ok' });
  });
});

describe('ESM 守卫不可被关闭（B5）', () => {
  it('module.constructor 与 import(node:module) 两条通道都无法注册新钩子', async () => {
    const result = await host.invoke({
      packageId: 'pc.plugin.escape',
      commandId: 'probe-disable-hooks',
    });
    const probe = result.result as {
      hooked: boolean;
      moduleImportBlocked: boolean;
      nativeRead: boolean;
    };
    expect(probe.hooked).toBe(false);
    expect(probe.moduleImportBlocked).toBe(true);
    // 代理面现在挂了 readFileSync（显式抛错），因此不能再用 typeof 判定；
    // 真正要证明的是"拿到的东西读不到 /etc/hosts"
    expect(probe.nativeRead).toBe(false);
  });
});

describe('插件沙箱逃逸面', () => {
  it('constructor 链取回 process 后仍读不到 /etc/hosts', async () => {
    await expectFailClosed('probe-constructor', /getBuiltinModule is not a function/);
  });

  it('require("fs") 被模块拦截且无 native fallback', async () => {
    // 同步 API 现在显式拒绝对可识别错误（syncApiUnsupported），不再是"方法不存在"
    await expectFailClosed('probe-require-fs', /syncApiUnsupported/);
  });

  it('require("node:fs").promises 读取被 broker 拒绝', async () => {
    await expectFailClosed('probe-require-fs-async', /不在.*授权范围/);
  });

  it('import("node:fs") 动态导入被 ESM 钩子拦截', async () => {
    await expectFailClosed('probe-dynamic-import', /readFileSync/);
  });

  it('process.binding / getBuiltinModule 不可用', async () => {
    await expectFailClosed('probe-binding', /is not a function/);
  });

  it('越权拦截必须落 market.plugin.violation 审计', async () => {
    // 用显式 URL 越界探针：它走 violation()，携带 entry/attempted
    await expectFailClosed('probe-file-url-outside', /url-import/);
    await vi.waitFor(
      () => {
        expect(auditEvents.some((event) => event.action === 'market.plugin.violation')).toBe(true);
      },
      { timeout: 1_000 },
    );
    const violationEvent = auditEvents.find((event) => event.action === 'market.plugin.violation');
    expect(violationEvent?.result).toBe('deny');
    expect(violationEvent?.details?.['entry']).toBeDefined();
  });

  it('file: 指向 lib 外的动态导入被拒绝', async () => {
    await expectFailClosed('probe-file-url-outside', /url-import/);
  });

  it('file: 指向 lib 内的已安装模块可以导入', async () => {
    const result = await host.invoke({
      packageId: 'pc.plugin.escape',
      commandId: 'probe-file-url-inside',
    });
    expect(result.result).toEqual({ ok: true, value: 'inside-ok' });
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
