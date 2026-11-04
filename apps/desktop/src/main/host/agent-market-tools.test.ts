/**
 * Agent 市场工具实测：一次任务级 ToolBus 会话内「列出 → 安装 → 调用」真实示例包。
 *
 * 真宿主：ExtensionHost（真实沙箱 fork + 真实 Ed25519 验签）；
 * 真示例包：examples/m1-market/plugins/hello-world；
 * 真审批：market.install / market.invoke 未带令牌必须 denied，带令牌才执行。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckpointStore, type MarketToolPort } from '@aster/agent-runtime';
import { ExtensionHost, type AuditEvent } from '../../../../../packages/extension-host/src/index.js';
import { createTaskToolRuntime, type ToolPlanView } from './agent-tools.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const EXAMPLE_ROOT = path.join(REPO_ROOT, 'examples/m1-market');
const WORKER_PATH = path.join(REPO_ROOT, 'packages/extension-host/src/sandbox-worker.cjs');
const PACKAGE_ID = 'pc.plugin.hello';
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const SIGNAL = new AbortController().signal;

const PLAN: ToolPlanView = {
  planId: 'plan_market',
  goal: '安装并调用 hello-world 插件',
  steps: [
    {
      stepId: 'step_market',
      title: '安装与调用',
      summary: 'market.install → market.invoke',
      target: '',
      risk: 'R2',
      acceptance: '产出 greeting 与文件预览',
      gate: 'approval',
    },
  ],
};

let root = '';
let host: ExtensionHost;
const auditEvents: AuditEvent[] = [];

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'aster-market-agent-')));
  const publicKey = await readFile(path.join(EXAMPLE_ROOT, 'keys/m1-test-key.pub'), 'utf8');
  host = new ExtensionHost({
    installRoot: path.join(root, 'plugins'),
    allowedFileRoots: [EXAMPLE_ROOT],
    trustedKeys: { 'm1-test-key': publicKey },
    sandboxWorkerPath: WORKER_PATH,
    dataDirRoot: path.join(root, 'plugin-data'),
    invokeTimeoutMs: 1_500,
    auditSink: (event) => {
      auditEvents.push(event);
    },
  });
});

afterAll(async () => {
  await host.dispose();
  await rm(root, { recursive: true, force: true });
});

/** 端口直接落到真实宿主；生产中由 market-host 包装（许可过滤 + 审计），约束不变 */
function makePort(): MarketToolPort {
  return {
    async list() {
      const installed = await host.list();
      return {
        items: installed.map((item) => ({
          packageId: item.packageId,
          name: item.manifest.name as string,
          version: item.version,
          installed: true,
          installedVersion: item.version,
        })),
      };
    },
    async install(packageId) {
      const result = await host.install(path.join(EXAMPLE_ROOT, 'plugins/hello-world'));
      if (result.packageId !== packageId) throw new Error('packageId 不一致');
      return {
        packageId: result.packageId,
        version: result.version,
        digest: result.digest,
        keyId: result.keyId,
      };
    },
    async invoke(input) {
      const called = await host.invoke({
        packageId: input.packageId,
        commandId: input.commandId,
        params: {},
        ...(input.files === undefined ? {} : { files: input.files }),
      });
      return {
        invokeId: called.invokeId,
        result: called.result,
        durationMs: called.durationMs,
      };
    },
  };
}

describe('Agent 回合内的市场工具', () => {
  it('未带审批令牌的安装被拒，批准后安装并调用 hello-world 产出真实结果', async () => {
    const workspaceDir = await realpath(root);
    const workspace = { rootPath: workspaceDir, realRootPath: workspaceDir };
    const now = () => 1_700_000_000_000;
    const runtime = createTaskToolRuntime({
      workspace,
      checkpoints: new CheckpointStore({
        workspaceRoot: workspaceDir,
        checkpointRoot: path.join(root, 'checkpoints'),
        now,
      }),
      taskId: 'task_market',
      sessionId: 'sess_market',
      now,
      market: makePort(),
    });

    // 未审批：ToolBus 必须拒绝，且不得落盘
    const denied = await runtime.call({
      tool: 'market.install',
      args: { packageId: PACKAGE_ID },
      plan: PLAN,
      stepId: 'step_market',
      traceId: TRACE_ID,
      signal: SIGNAL,
    });
    expect(denied.status).toBe('denied');
    await expect(host.list()).resolves.toEqual([]);

    const installed = await runtime.call({
      tool: 'market.install',
      args: { packageId: PACKAGE_ID },
      plan: PLAN,
      stepId: 'step_market',
      traceId: TRACE_ID,
      approved: true,
      signal: SIGNAL,
    });
    expect(installed.status).toBe('ok');
    expect(installed.output).toMatchObject({ packageId: PACKAGE_ID, version: '1.0.0' });

    const called = await runtime.call({
      tool: 'market.invoke',
      args: {
        packageId: PACKAGE_ID,
        commandId: 'greet',
        filePath: path.join(EXAMPLE_ROOT, 'input-sample.txt'),
      },
      plan: PLAN,
      stepId: 'step_market',
      traceId: TRACE_ID,
      approved: true,
      signal: SIGNAL,
    });
    expect(called.status).toBe('ok');
    const payload = called.output as {
      result: { greeting: string; bytes: number; preview: string };
    };
    expect(payload.result.greeting).toBe('hello from pc.plugin.hello');
    expect(payload.result.bytes).toBeGreaterThan(0);
    expect(payload.result.preview).toContain('M1 插件文件入参样例');
    // 真实审计链：invoke 落 allow，且安装也留痕
    expect(
      auditEvents.some((event) => event.action === 'market.invoke' && event.result === 'ok'),
    ).toBe(true);
    expect(auditEvents.some((event) => event.action === 'market.install' && event.result === 'allow')).toBe(
      true,
    );

    const listed = await runtime.call({
      tool: 'market.list',
      args: {},
      plan: PLAN,
      stepId: 'step_market',
      traceId: TRACE_ID,
      approved: true,
      signal: SIGNAL,
    });
    expect(listed.status).toBe('ok');
    expect(listed.output).toMatchObject({ items: [{ packageId: PACKAGE_ID }] });
  });
});
