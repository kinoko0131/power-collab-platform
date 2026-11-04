/**
 * 回合工具选择循环的真链路验收（spec/57 §3/§4）。
 *
 * 链路是真的：本地 HTTP SSE 端点（假模型，OpenAI 兼容协议）→ model-host 流式解析
 * → tool-loop 执行 → 任务级 ToolBus → 真实 ExtensionHost（沙箱 fork + Ed25519 验签）
 * → 真实示例包 examples/m1-market/plugins/hello-world。
 *
 * 剧本（模型自主选择，不是测试直接调用工具）：
 * market.list（network 副作用 ⇒ 需 policy 审批，用户批准）
 * → market.install（用户拒绝，回灌结构化错误）→ market.install（用户批准，成功）
 * → market.invoke（用户批准，产出 greeting）→ 收敛文本。
 *
 * 作者：Sam（@sam）
 */
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckpointStore, type MarketToolPort } from '@aster/agent-runtime';
import { ExtensionHost, type AuditEvent } from '@aster/extension-host';
import { createMarketHost, type MarketHost } from './market-host.js';
import { createModelHost, type ModelChatRequest } from './model-host.js';
import { createToolLoop, type ToolLoopTrace } from './tool-loop.js';
import { createTaskToolRuntime, type TaskToolRuntime, type ToolPlanView } from './agent-tools.js';
import { ApprovalService } from '../agent/approval-service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const EXAMPLE_ROOT = path.join(REPO_ROOT, 'examples/m1-market');
const WORKER_PATH = path.join(REPO_ROOT, 'packages/extension-host/src/sandbox-worker.cjs');
const PACKAGE_ID = 'pc.plugin.hello';
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const SESSION_ID = 'sess_tool_loop';
const TURN_ID = 'task_tool_loop';

/** 按"已回灌的 tool 消息条数"决定本轮剧本，确保是模型侧推进而不是测试侧直接调用 */
function scriptFor(requestBody: Record<string, unknown>): {
  name: string;
  args: Record<string, unknown>;
  text?: string;
} {
  const messages = Array.isArray(requestBody['messages']) ? requestBody['messages'] : [];
  const toolMessages = messages.filter(
    (message): message is { role: string } =>
      typeof message === 'object' &&
      message !== null &&
      (message as { role?: unknown }).role === 'tool',
  ).length;
  if (toolMessages === 0) return { name: 'market.list', args: {} };
  if (toolMessages === 1) return { name: 'market.install', args: { packageId: PACKAGE_ID } };
  if (toolMessages === 2) return { name: 'market.install', args: { packageId: PACKAGE_ID } };
  if (toolMessages === 3) {
    return {
      name: 'market.invoke',
      args: {
        packageId: PACKAGE_ID,
        commandId: 'greet',
        filePath: path.join(EXAMPLE_ROOT, 'input-sample.txt'),
      },
    };
  }
  return { name: '', args: {}, text: '已完成：已装并调用 hello-world，结果见上方工具回灌。' };
}

let activeScript: typeof scriptFor = scriptFor;

function countToolMessages(requestBody: Record<string, unknown>): number {
  const messages = Array.isArray(requestBody['messages']) ? requestBody['messages'] : [];
  return messages.filter(
    (message): message is { role: string } =>
      typeof message === 'object' &&
      message !== null &&
      (message as { role?: unknown }).role === 'tool',
  ).length;
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sse(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

let root = '';
let host: ExtensionHost;
let marketHost: MarketHost;
let server: Server;
let baseUrl = '';
const auditEvents: AuditEvent[] = [];
const requestBodies: Record<string, unknown>[] = [];

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'aster-tool-loop-')));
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

  server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (request.method === 'GET' && url === '/market/plugins') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          items: [
            {
              id: PACKAGE_ID,
              name: 'Hello World',
              version: '1.0.0',
              summary: 'M1 验收用最小插件',
              kind: 'plugin',
            },
          ],
        }),
      );
      return;
    }
    if (request.method === 'GET' && url === '/market/skills') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ items: [] }));
      return;
    }
    if (request.method === 'POST' && url === '/chat/completions') {
      let raw = '';
      request.on('data', (chunk) => {
        raw += String(chunk);
      });
      request.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        requestBodies.push(parsed);
        const frame = activeScript(parsed);
        const frames: string[] = [];
        if (frame.name === '') {
          frames.push(
            sse({
              choices: [{ index: 0, delta: { content: frame.text ?? '' }, finish_reason: null }],
            }),
            sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
          );
        } else {
          frames.push(
            sse({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_${requestBodies.length}`,
                        type: 'function',
                        function: { name: frame.name, arguments: JSON.stringify(frame.args) },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            }),
            sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
          );
        }
        frames.push('data: [DONE]\n\n');
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        response.end(frames.join(''));
      });
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  marketHost = createMarketHost({
    gatewayBaseUrl: baseUrl,
    tokenProvider: () => 'test-token',
    extensionHost: host,
    // market-host 把该目录直接当作安装源（不是包 id 子目录）
    catalogSourceDir: path.join(EXAMPLE_ROOT, 'plugins/hello-world'),
    timeoutMs: 2_000,
    downloadRoot: path.join(root, 'downloads'),
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await host.dispose();
  await rm(root, { recursive: true, force: true });
});

function makeMarketPort(): MarketToolPort {
  const signal = new AbortController().signal;
  return {
    list: () => marketHost.list({ traceId: TRACE_ID }, signal),
    install: (packageId) => marketHost.install({ traceId: TRACE_ID, packageId }, signal),
    invoke: async (input) => {
      const called = await marketHost.invoke(
        {
          traceId: TRACE_ID,
          packageId: input.packageId,
          commandId: input.commandId,
          params: {},
          ...(input.files === undefined ? {} : { files: input.files }),
        },
        signal,
      );
      return {
        invokeId: called.invokeId,
        result: called.result ?? null,
        durationMs: called.durationMs,
      };
    },
  };
}

describe('回合工具选择循环', () => {
  it('模型自主 list → install（拒绝）→ install（批准）→ invoke，全程 tools 下发与 tool 回灌', async () => {
    const workspaceDir = await realpath(root);
    const now = () => 1_700_000_000_000;
    const workspace = { rootPath: workspaceDir, realRootPath: workspaceDir };
    const runtime = createTaskToolRuntime({
      workspace,
      checkpoints: new CheckpointStore({
        workspaceRoot: workspaceDir,
        checkpointRoot: path.join(root, 'checkpoints'),
        now,
      }),
      taskId: TURN_ID,
      sessionId: SESSION_ID,
      now,
      market: makeMarketPort(),
    });

    // 审批剧本：market.list 带 network 副作用，契约自洽后必须走 policy 审批且本轮放行；
    // 安装第一次拒绝、重试批准；调用市场命令同样需要批准
    const decisions: ('approved' | 'denied')[] = ['approved', 'denied', 'approved', 'approved'];
    const approvalEvents: string[] = [];
    let approvals: ApprovalService;
    // eslint-disable-next-line prefer-const -- emit 回调自引用实例：构造参数里就要用到 approvals，声明必须先于初始化
    approvals = new ApprovalService({
      emit: (input) => {
        if (input.type !== 'approval.requested') return;
        const payload = input.payload as { approvalId?: unknown; preview?: unknown };
        const approvalId = typeof payload.approvalId === 'string' ? payload.approvalId : null;
        if (approvalId === null) return;
        approvalEvents.push(String(payload.preview ?? ''));
        const decision = decisions.shift() ?? 'denied';
        // 模拟用户在回合内应答：异步一拍，保证 ask 已登记 record
        queueMicrotask(() => {
          approvals.decide({ traceId: TRACE_ID, approvalId, decision, scope: 'once' }, TRACE_ID);
        });
      },
      now,
      hasAnswerer: () => true,
      timeoutMs: 5_000,
    });

    const modelHost = createModelHost({
      settings: {
        list: () => [
          {
            endpointId: 'fake-local',
            label: '本地假模型',
            provider: 'openai-compatible',
            baseUrl: `${baseUrl}/chat/completions`,
            model: 'fake-model',
            keyRef: 'fake-key',
            enabled: true,
            source: 'user',
            fullUrl: true,
            maxOutputTokens: 256,
          },
        ],
        resolveSecret: async () => 'sk-test',
      },
    });

    const traces: ToolLoopTrace[] = [];
    const loop = createToolLoop({
      chat: (request, signal) => modelHost.chat(request, signal),
      runtime,
      approvals,
      now,
      onRound: (trace) => {
        traces.push(trace);
      },
    });

    const input: ModelChatRequest = {
      traceId: TRACE_ID,
      sessionId: SESSION_ID,
      turnId: TURN_ID,
      // 必须显式选本地假端点；缺省会落到内置 DeepSeek 预置项，导致测试打真网
      modelId: 'fake-local',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '请先列出市场，安装 hello-world 并调用 greet 命令。' }],
        },
      ],
    };
    const outcome = await loop.run(input, new AbortController().signal);

    // 1) 请求体确实带工具清单：读写预览与市场工具可见，直接写盘工具必须被剔除
    const firstTools = (requestBodies[0]?.['tools'] ?? []) as {
      function?: { name?: string; parameters?: unknown };
    }[];
    const toolNames = firstTools.map((tool) => String(tool.function?.name));
    expect(firstTools.every((tool) => typeof tool.function?.parameters === 'object')).toBe(true);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'fs.read_file',
        'fs.list_dir',
        'fs.propose_patch',
        'market.list',
        'market.install',
        'market.invoke',
      ]),
    );
    // 写路径唯一：模型看不到任何直接落盘工具
    expect(toolNames).not.toContain('fs.write_file');
    expect(toolNames).not.toContain('fs.apply_patch');

    // 2) tool_call 与 tool 回灌确实出现在下一轮请求体里（OpenAI 协议形态）
    const secondMessages = (requestBodies[1]?.['messages'] ?? []) as {
      role?: string;
      tool_call_id?: string;
      tool_calls?: { function?: { name?: string } }[];
    }[];
    expect(
      secondMessages.some(
        (message) => message.role === 'assistant' && (message.tool_calls?.length ?? 0) > 0,
      ),
    ).toBe(true);
    expect(secondMessages.some((message) => message.role === 'tool')).toBe(true);
    expect(traces.length).toBeGreaterThanOrEqual(5);

    // 3) 未批准的安装被拒（未签发令牌、未执行），批准的重试才真正落盘
    const denied = traces.find((trace) => trace.calls.some((call) => call.status === 'denied'));
    expect(denied?.calls[0]?.errorCode).toBe('ASTER-APPROVAL-REQUIRED');
    expect(denied?.calls[0]?.approved).toBe(false);
    const installOkIndex = traces.findIndex((trace) =>
      trace.calls.some((call) => call.tool === 'market.install' && call.status === 'ok'),
    );
    const deniedIndex = traces.findIndex((trace) =>
      trace.calls.some((call) => call.status === 'denied'),
    );
    // 拒绝发生在成功之前：说明成功不是"拒绝那条"执行的，而是批准后的重试
    expect(deniedIndex).toBeGreaterThan(0);
    expect(installOkIndex).toBeGreaterThan(deniedIndex);
    expect(traces[deniedIndex]?.calls[0]?.tool).toBe('market.install');
    // market.list 声明了 network 副作用，契约自洽后 never 形态被废除：
    // 首条调用必须带 requiresApproval='policy' 且经用户批准才真正出网执行
    const listCall = traces[0]?.calls[0];
    expect(listCall?.tool).toBe('market.list');
    expect(listCall?.requiresApproval).toBe('policy');
    expect(listCall?.approved).toBe(true);
    expect(listCall?.status).toBe('ok');

    // 4) 批准后安装成功，随后调用产出真实结果
    expect(traces.flatMap((trace) => trace.calls).some((call) => call.status === 'ok')).toBe(true);
    const invokeTrace = traces.find((trace) =>
      trace.calls.some((call) => call.tool === 'market.invoke' && call.status === 'ok'),
    );
    expect(invokeTrace).toBeDefined();
    expect(outcome.result.finishReason).toBe('stop');
    expect(outcome.result.text).toContain('已完成');

    const installed = await host.list();
    expect(installed.map((item) => item.packageId)).toContain(PACKAGE_ID);
    const invokeAudit = auditEvents.find(
      (event) => event.action === 'market.invoke' && event.result === 'ok',
    );
    expect(invokeAudit).toBeDefined();
    // 四次审批停点：list（policy 批准）→ install（拒绝）→ install（重试批准）→ invoke（批准）
    expect(approvalEvents.length).toBeGreaterThanOrEqual(4);
    expect(approvalEvents[0]).toContain('market.list');
  });

  it('模型只能提出补丁：磁盘 sha256 不变、产出 diff/checkpoint；直接写盘工具不可见且被拒', async () => {
    const workspaceDir = await realpath(root);
    const target = path.join(workspaceDir, 'guarded.ts');
    const baseline = 'export const answer = 41;\n';
    await writeFile(target, baseline, 'utf8');
    const beforeSha = sha256Of(baseline);
    const startIndex = requestBodies.length;

    // 剧本：模型自行选择 fs.propose_patch，然后收敛（不调任何写盘工具）
    activeScript = (body) => {
      if (countToolMessages(body) === 0) {
        return {
          name: 'fs.propose_patch',
          args: {
            path: 'guarded.ts',
            edits: [{ find: 'answer = 41', replace: 'answer = 42' }],
          },
        };
      }
      return { name: '', args: {}, text: '已提出补丁，等待用户确认应用。' };
    };

    try {
      const now = () => 1_700_000_000_000;
      const workspace = { rootPath: workspaceDir, realRootPath: workspaceDir };
      const runtime: TaskToolRuntime = createTaskToolRuntime({
        workspace,
        checkpoints: new CheckpointStore({
          workspaceRoot: workspaceDir,
          checkpointRoot: path.join(root, 'checkpoints'),
          now,
        }),
        taskId: TURN_ID,
        sessionId: SESSION_ID,
        now,
        market: makeMarketPort(),
      });
      const modelHost = createModelHost({
        settings: {
          list: () => [
            {
              endpointId: 'fake-local',
              label: '本地假模型',
              provider: 'openai-compatible',
              baseUrl: `${baseUrl}/chat/completions`,
              model: 'fake-model',
              keyRef: 'fake-key',
              enabled: true,
              source: 'user',
              fullUrl: true,
              maxOutputTokens: 256,
            },
          ],
          resolveSecret: async () => 'sk-test',
        },
      });
      const traces: ToolLoopTrace[] = [];
      const loop = createToolLoop({
        chat: (request, signal) => modelHost.chat(request, signal),
        runtime,
        now,
        onRound: (trace) => {
          traces.push(trace);
        },
      });
      const outcome = await loop.run(
        {
          traceId: TRACE_ID,
          sessionId: SESSION_ID,
          turnId: TURN_ID,
          modelId: 'fake-local',
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '把 guarded.ts 的 answer 改成 42，先给我看补丁。' }],
            },
          ],
        },
        new AbortController().signal,
      );

      // 1) 请求体 tools：只有 propose_patch，没有任何直接写盘工具；参数无 dryRun
      const testBodies = requestBodies.slice(startIndex);
      const firstTools = (testBodies[0]?.['tools'] ?? []) as {
        function?: {
          name?: string;
          parameters?: {
            properties?: Record<string, unknown>;
            required?: string[];
            anyOf?: unknown;
          };
        };
      }[];
      const toolNames = firstTools.map((tool) => String(tool.function?.name));
      expect(toolNames).toContain('fs.propose_patch');
      expect(toolNames).not.toContain('fs.write_file');
      expect(toolNames).not.toContain('fs.apply_patch');
      const proposeSpec = firstTools.find((tool) => tool.function?.name === 'fs.propose_patch');
      expect(Object.keys(proposeSpec?.function?.parameters?.properties ?? {}).sort()).toEqual([
        'content',
        'edits',
        'files',
        'path',
      ]);
      // 单文件与批量二选一由 anyOf 表达，不再强制 path
      expect(proposeSpec?.function?.parameters?.required).toEqual([]);
      expect(proposeSpec?.function?.parameters?.anyOf).toEqual([
        { required: ['path'] },
        { required: ['files'] },
      ]);

      // 2) 模型回合只执行 propose：磁盘逐字节不变，结果带 diffId/checkpointId/diff
      expect(await readFile(target, 'utf8')).toBe(baseline);
      expect(sha256Of(await readFile(target, 'utf8'))).toBe(beforeSha);
      const proposeCall = traces
        .flatMap((trace) => trace.calls)
        .find((call) => call.tool === 'fs.propose_patch');
      expect(proposeCall?.status).toBe('ok');
      const output = proposeCall?.output as
        | {
            diffId?: string;
            checkpointId?: string;
            diff?: string;
            applied?: boolean;
            baselineSha256?: string;
          }
        | undefined;
      expect(output?.diffId).toMatch(/^diff_/);
      expect(output?.checkpointId).toBeTruthy();
      expect(output?.baselineSha256).toBe(beforeSha);
      expect(output?.applied).toBe(false);
      expect(output?.diff).toContain('- answer = 41');
      expect(output?.diff).toContain('+ answer = 42');
      // 回灌记录：下一轮请求体里 role=tool 的载荷确实带着 diffId
      const fedMessages = (testBodies[1]?.['messages'] ?? []) as {
        role?: string;
        content?: unknown;
      }[];
      expect(
        fedMessages.some(
          (message) => message.role === 'tool' && String(message.content).includes('diffId'),
        ),
      ).toBe(true);
      expect(outcome.result.finishReason).toBe('stop');

      // 3) 绕过工具清单直接构造写盘调用：主进程入口拒绝、磁盘不变
      const plan: ToolPlanView = {
        planId: 'plan_guard',
        goal: '写路径护栏',
        steps: [
          {
            stepId: 'step_01',
            title: '直接写盘绕过',
            summary: '不经工具清单直接构造调用',
            target: 'guarded.ts',
            risk: 'R1',
            acceptance: '被主进程拒绝',
            gate: 'none',
          },
        ],
      };
      const bypassWrite = await runtime.call({
        tool: 'fs.write_file',
        args: {
          path: 'guarded.ts',
          content: 'pwned\n',
          checkpointId: 'cp_bypass',
          dryRun: false,
        },
        plan,
        stepId: 'step_01',
        traceId: TRACE_ID,
        approved: true,
      });
      expect(bypassWrite.status).toBe('denied');
      expect(bypassWrite.error?.code).toBe('ASTER-FS-PERMISSION');
      expect(bypassWrite.error?.details).toMatchObject({
        reason: 'model_write_forbidden',
        tool: 'fs.write_file',
      });
      const bypassPatch = await runtime.call({
        tool: 'fs.apply_patch',
        args: {
          path: 'guarded.ts',
          edits: [{ find: '41', replace: '42' }],
          checkpointId: 'cp_bypass',
          dryRun: false,
        },
        plan,
        stepId: 'step_01',
        traceId: TRACE_ID,
        approved: true,
      });
      expect(bypassPatch.status).toBe('denied');
      expect(bypassPatch.error?.code).toBe('ASTER-FS-PERMISSION');
      expect(await readFile(target, 'utf8')).toBe(baseline);
      expect(sha256Of(await readFile(target, 'utf8'))).toBe(beforeSha);
    } finally {
      activeScript = scriptFor;
    }
  });
});
