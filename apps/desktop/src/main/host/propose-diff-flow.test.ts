/**
 * 模型循环 propose_patch → diff 卡片事件 → 用户 apply/revert 的真链路验收（spec/57 §2）。
 *
 * 链路是真的：本地 SSE 假模型（OpenAI 兼容）→ model-host 流式解析 → tool-loop
 * → 任务级 ToolBus（fs.propose_patch）→ publishModelDiffProposal 推送 tool.result
 * → 真实 AgentEventHub 订阅端 → 真实 createAgentTurnHost 的 applyDiff/revertDiff。
 *
 * 断言重点：
 * - 事件里带真实 diffId/checkpointId 与含 `-`/`+` 行的 unified（渲染层可直接画卡片）；
 * - 提议后未点应用时磁盘 sha256 始终不变；
 * - 用户 apply 后磁盘确实变化，revert 后逐字节还原。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentPushEvent } from '@aster/contracts';
import { CheckpointStore } from '@aster/agent-runtime';
import { AgentEventHub } from '../agent/event-hub.js';
import { createAgentStateStore } from './agent-state-store.js';
import { createAgentTurnHost, type WritePatchInput } from './agent-turn-host.js';
import { createTaskToolRuntime } from './agent-tools.js';
import { createModelDiffRegistry, publishModelDiffProposal } from './model-diff-registry.js';
import { createModelHost } from './model-host.js';
import { createToolLoop } from './tool-loop.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ2';
const SESSION_ID = 'sess_propose_diff';
const TURN_ID = 'task_propose_diff';

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sse(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

function countToolMessages(body: Record<string, unknown>): number {
  const messages = Array.isArray(body['messages']) ? body['messages'] : [];
  return messages.filter(
    (message): message is { role: string } =>
      typeof message === 'object' &&
      message !== null &&
      (message as { role?: unknown }).role === 'tool',
  ).length;
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

let root = '';
let server: Server;
let baseUrl = '';

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'aster-propose-diff-')));
  server = createServer((request, response) => {
    if (request.method !== 'POST' || (request.url ?? '') !== '/chat/completions') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    let raw = '';
    request.on('data', (chunk) => {
      raw += String(chunk);
    });
    request.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = {};
      }
      // 模型自主选择：首轮提出补丁，看到回灌后收敛；测试不直接调用工具
      const frames: string[] =
        countToolMessages(body) === 0
          ? [
              sse({
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_propose',
                          type: 'function',
                          function: {
                            name: 'fs.propose_patch',
                            arguments: JSON.stringify({
                              path: 'guarded.ts',
                              edits: [{ find: 'answer = 41', replace: 'answer = 42' }],
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              }),
              sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
            ]
          : [
              sse({
                choices: [
                  {
                    index: 0,
                    delta: { content: '已提出补丁，等待你确认应用。' },
                    finish_reason: null,
                  },
                ],
              }),
              sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
            ];
      frames.push('data: [DONE]\n\n');
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.end(frames.join(''));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

/** 走真实链路产出一次提案，返回事件与提案登记表；此时磁盘必须还是基线。 */
async function proposeViaModel(baseline: string, now: () => number) {
  const workspaceDir = await realpath(root);
  await writeFile(path.join(workspaceDir, 'guarded.ts'), baseline, 'utf8');

  const events: AgentPushEvent[] = [];
  const hub = new AgentEventHub({ now });
  hub.subscribe({
    send: (_channel, payload) => {
      events.push(payload as AgentPushEvent);
    },
    isDestroyed: () => false,
  });
  const registry = createModelDiffRegistry();
  const runtime = createTaskToolRuntime({
    workspace: { rootPath: workspaceDir, realRootPath: workspaceDir },
    checkpoints: new CheckpointStore({
      workspaceRoot: workspaceDir,
      checkpointRoot: path.join(root, 'checkpoints'),
      now,
    }),
    taskId: TURN_ID,
    sessionId: SESSION_ID,
    now,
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
  const loop = createToolLoop({
    chat: (request, signal) => modelHost.chat(request, signal),
    runtime,
    now,
    onDiffProposed: (proposal) => {
      publishModelDiffProposal({ ...proposal, now: now() }, { registry, events: hub });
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
  await flush();

  const diffEvents = events.filter(
    (event) => event.type === 'tool.result' && event.payload['toolName'] === 'fs.propose_patch',
  );
  expect(diffEvents).toHaveLength(1);
  const payload = diffEvents[0]?.payload ?? {};
  return { outcome, registry, payload, workspaceDir };
}

describe('模型循环 propose_patch 接进 diff 卡片', () => {
  it('提议事件带真实 +/- 行；用户 apply 后磁盘变化，revert 后逐字节还原', async () => {
    const now = () => 1_700_000_000_000;
    const baseline = 'export const answer = 41;\n';
    const { payload, registry, workspaceDir } = await proposeViaModel(baseline, now);
    const target = path.join(workspaceDir, 'guarded.ts');

    const diffId = String(payload['diffId'] ?? '');
    const checkpointId = String(payload['checkpointId'] ?? '');
    expect(diffId).toMatch(/^diff_/);
    expect(checkpointId).not.toBe('');
    const files = payload['files'] as
      | { path: string; status: string; additions: number; deletions: number; unified?: string }[]
      | undefined;
    expect(files).toHaveLength(1);
    expect(files?.[0]?.path).toBe('guarded.ts');
    expect(files?.[0]?.status).toBe('modified');
    // 渲染层 diff-card 原样渲染 unified：必须含真实增删行
    expect(files?.[0]?.unified).toContain('- answer = 41');
    expect(files?.[0]?.unified).toContain('+ answer = 42');
    expect(files?.[0]?.additions).toBeGreaterThan(0);
    expect(files?.[0]?.deletions).toBeGreaterThan(0);
    // before/after 摘要：真实基线哈希与提案哈希
    expect(payload['beforeSha256']).toBe(sha256Of(baseline));

    // 模型提议后未点应用：磁盘始终不变
    expect(await readFile(target, 'utf8')).toBe(baseline);
    expect(sha256Of(await readFile(target, 'utf8'))).toBe(sha256Of(baseline));

    const turns = createAgentTurnHost({
      store: createAgentStateStore(path.join(root, 'agent-state')),
      workspace: () => ({
        root: { rootPath: workspaceDir, realRootPath: workspaceDir },
        readOnly: false,
        trustState: 'trusted',
      }),
      checkpointRoot: path.join(root, 'checkpoints'),
      modelDiffs: registry,
      writePatch: writePatchWith(now),
      now,
    });
    const signal = new AbortController().signal;

    // 用户点「应用」→ 磁盘哈希变化
    await turns.applyDiff({ taskId: SESSION_ID, diffId, checkpointId, traceId: TRACE_ID }, signal);
    const applied = await readFile(target, 'utf8');
    expect(applied).toBe('export const answer = 42;\n');
    expect(sha256Of(applied)).not.toBe(sha256Of(baseline));

    // 用户点「回滚」→ 逐字节还原
    await turns.revertDiff(
      { taskId: SESSION_ID, diffId, checkpointId, traceId: TRACE_ID },
      signal,
    );
    const reverted = await readFile(target, 'utf8');
    expect(reverted).toBe(baseline);
    expect(sha256Of(reverted)).toBe(sha256Of(baseline));
    expect(registry.find(SESSION_ID, diffId)).toBeUndefined();
  });

  it('只提议不应用：磁盘始终不变', async () => {
    const now = () => 1_700_000_000_000;
    const baseline = 'export const answer = 41;\n';
    const { payload, workspaceDir, outcome } = await proposeViaModel(baseline, now);
    const target = path.join(workspaceDir, 'guarded.ts');
    expect(String(payload['diffId'] ?? '')).toMatch(/^diff_/);
    expect(outcome.result.finishReason).toBe('stop');
    expect(await readFile(target, 'utf8')).toBe(baseline);
    expect(sha256Of(await readFile(target, 'utf8'))).toBe(sha256Of(baseline));
  });
});

/** 生产 writePatch 的同构实现：每次 apply 现建任务级 ToolBus（fs.write_file 原子写） */
function writePatchWith(now: () => number): (input: WritePatchInput) => Promise<void> {
  return async (input) => {
    const runtime = createTaskToolRuntime({
      workspace: input.workspace.root,
      checkpoints: new CheckpointStore({
        workspaceRoot: input.workspace.root.realRootPath,
        checkpointRoot: input.checkpointRoot,
        now,
      }),
      taskId: input.taskId,
      sessionId: input.sessionId,
      now,
    });
    const result = await runtime.writeFile({
      path: input.path,
      content: input.content,
      baselineSha256: input.baselineSha256,
      checkpointId: input.checkpointId,
      plan: input.plan,
      stepId: input.stepId,
      traceId: input.traceId,
      signal: input.signal,
    });
    if (result.status !== 'ok') throw new Error(`write_failed:${result.error?.code ?? ''}`);
  };
}
