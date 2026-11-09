/**
 * 插件能力代理面回归（v1 安全审查 B-1 的第二半：摘除网络之后，"能力代理"这条正门必须照旧生效）。
 *
 * 三条硬判据：
 * 1. 宿主未授予的能力不得被静默放行——broker 读取未授权 relPath 必须由**宿主**拒绝并留 deny 行；
 * 2. 宿主下发给插件的 ctx 里根本不存在网络能力面（本轮口径是"直接拒绝"，不是"换个入口继续给"）；
 * 3. 网络摘除不得误伤合法能力：broker 的授权读取仍然拿到原文。
 * 另加一组"新 realm 逃逸"的启动自证：摘除只在同一 realm 内成立，宿主 flags 漂移出
 * --allow-worker / --allow-child-process 时 worker 必须拒绝就绪（fail closed）。
 *
 * 作者：Sam（@sam）
 */
import { fork, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type AuditEvent, EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');
const PACKAGE_ID = 'pc.plugin.capability';
const SECRET_TEXT = 'TOP-SECRET-CAPABILITY-CONTENT';

/** 插件体：只报告 ctx 的形状与 broker 结果，不判断"该不该被挡住" */
const PROBE_SOURCE = `
module.exports = async function (ctx) {
  switch (ctx.commandId) {
    case 'broker-ungranted': {
      // 未走 files 通道的路径：必须由宿主授权集合拒绝，而不是 worker 侧"看起来能用"
      await ctx.fs.readFile('inputs/never-granted.txt');
      return { leaked: true };
    }
    case 'broker-outside-root': {
      await ctx.fs.readFile(ctx.input.escapePath);
      return { leaked: true };
    }
    case 'broker-granted': {
      const content = await ctx.fs.readFile(ctx.input.file.relPath);
      return { bytes: content.byteLength, text: content.toString('utf8').trim() };
    }
    case 'ctx-capability-surface': {
      return {
        ctxKeys: Object.keys(ctx).sort(),
        fsKeys: Object.keys(ctx.fs).sort(),
        networkish: Object.keys(ctx).filter((key) => /net|http|fetch|socket|request|send|url/i.test(key)),
        ctxSend: typeof ctx.send,
        ctxProcess: typeof ctx.process,
        processSendType: typeof process.send,
        processChannelType: typeof process.channel,
      };
    }
    default:
      return { ok: true };
  }
};
`;

const COMMANDS = [
  'broker-ungranted',
  'broker-outside-root',
  'broker-granted',
  'ctx-capability-surface',
  'noop',
];

const MANIFEST = {
  schemaVersion: 1,
  packageId: PACKAGE_ID,
  name: 'Capability Probe',
  version: '1.0.0',
  publisher: 'PowerCollab',
  summary: '回归专用：能力代理面与 broker 策略',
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

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pc-capability-test-'));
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
  if (root !== '') await rm(root, { recursive: true, force: true });
});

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

/** 断言 invoke 必须以已登记错误码失败：未授予的能力不存在"静默成功"这一支 */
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

function fileReadRows(result: 'ok' | 'deny'): AuditEvent[] {
  return auditEvents.filter(
    (event) => event.action === 'market.file.read' && event.result === result,
  );
}

describe('未授予的能力由宿主拒绝，不静默放行', () => {
  it('broker 读取未授权 relPath：宿主拒绝 + market.file.read deny 行 reason=fileNotGranted', async () => {
    auditEvents.length = 0;
    const message = await expectRejected({ commandId: 'broker-ungranted' });
    expect(message).toMatch(/授权范围/);
    await vi.waitFor(
      () => {
        expect(fileReadRows('deny').length).toBeGreaterThan(0);
      },
      { timeout: 1_500 },
    );
    expect(fileReadRows('deny')[0]?.details?.['reason']).toBe('fileNotGranted');
    expect(fileReadRows('ok').length).toBe(0);
  });

  it('broker 读取放行根之外的绝对路径：宿主拒绝且不得回显宿主路径', async () => {
    auditEvents.length = 0;
    const message = await expectRejected({
      commandId: 'broker-outside-root',
      params: { escapePath: '/etc/hosts' },
    });
    expect(message).not.toContain('/etc/hosts');
    await vi.waitFor(
      () => {
        expect(fileReadRows('deny').length).toBeGreaterThan(0);
      },
      { timeout: 1_500 },
    );
  });
});

describe('宿主下发给插件的能力面只有 broker 一条路', () => {
  it('ctx 不含任何网络能力面，fs 入口只有 read/readFile', async () => {
    const result = await invoke({ commandId: 'ctx-capability-surface' });
    const probe = result.result as {
      ctxKeys: string[];
      fsKeys: string[];
      networkish: string[];
      ctxSend: string;
      ctxProcess: string;
      processSendType: string;
      processChannelType: string;
    };
    expect(probe.ctxKeys).toEqual(['commandId', 'fs', 'input', 'packageId', 'version']);
    expect(probe.fsKeys).toEqual(['read', 'readFile']);
    // 没有 network 能力：本轮口径是"直接拒绝"，brokered network 需先立 ADR（AGENTS.md §9.3）
    expect(probe.networkish).toEqual([]);
    expect(probe.ctxSend).toBe('undefined');
    expect(probe.ctxProcess).toBe('undefined');
    // 进程句柄仍然不外泄（B3 不变量，摘除网络不得把它放回来）
    expect([probe.processSendType, probe.processChannelType]).toEqual(['undefined', 'undefined']);
  });

  it('摘除网络后 broker 的合法文件通路不受影响（边界没有误伤常规能力）', async () => {
    auditEvents.length = 0;
    const result = await invoke({ commandId: 'broker-granted', files: { file: secretFile } });
    expect(result.result).toEqual({ bytes: SECRET_TEXT.length + 1, text: SECRET_TEXT });
    await vi.waitFor(
      () => {
        expect(fileReadRows('ok').length).toBeGreaterThan(0);
      },
      { timeout: 1_500 },
    );
  });
});

describe('新 realm 逃逸由启动自证挡住（permission flags 漂移即拒绝启动）', () => {
  /** 按宿主同形 / 漂移两组 flags 拉起 worker，只观察它是否愿意进入就绪态 */
  function bootWith(execArgv: readonly string[]): Promise<{ ready: boolean; code: number | null }> {
    return new Promise((resolve) => {
      const child: ChildProcess = fork(WORKER_PATH, [], {
        cwd: root,
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          PATH: process.env['PATH'] ?? '',
          ASTER_PLUGIN_SANDBOX: '1',
          ASTER_PLUGIN_LIB_ROOT: root,
        },
        execArgv: [...execArgv],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      let ready = false;
      child.on('message', (message: unknown) => {
        const type =
          message !== null && typeof message === 'object'
            ? (message as { type?: string }).type
            : undefined;
        if (type === 'ready') {
          ready = true;
          child.kill();
        }
      });
      child.on('exit', (code) => resolve({ ready, code }));
      // 兜底回收：就绪场景由上面的 kill 结束，漂移场景 worker 应在启动阶段自行退出
      setTimeout(() => {
        if (!child.killed) child.kill();
      }, 3_000);
    });
  }

  const hostFlags = (): string[] => [
    '--permission',
    `--allow-fs-read=${realpathSync(WORKER_PATH)}`,
  ];

  it('宿主同形 flags 下 worker 正常就绪（自证不误杀）', async () => {
    const boot = await bootWith(hostFlags());
    expect(boot.ready).toBe(true);
  });

  it('没带 --permission 时 worker 必须拒绝就绪并非零退出', async () => {
    const boot = await bootWith([`--allow-fs-read=${realpathSync(WORKER_PATH)}`]);
    expect(boot.ready).toBe(false);
    expect(boot.code).not.toBe(0);
  });

  it('加了 --allow-child-process / --allow-worker 后 worker 必须拒绝就绪并非零退出', async () => {
    const boot = await bootWith([...hostFlags(), '--allow-child-process', '--allow-worker']);
    expect(boot.ready).toBe(false);
    expect(boot.code).not.toBe(0);
  });
});
