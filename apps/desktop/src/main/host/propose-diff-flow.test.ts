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

/** 假模型的工具参数：测试可按用例替换（单文件/多文件/多 hunk） */
let proposalArgs: Record<string, unknown> = {
  path: 'guarded.ts',
  edits: [{ find: 'answer = 41', replace: 'answer = 42' }],
};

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
                            arguments: JSON.stringify(proposalArgs),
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
async function proposeViaModel(
  baseline: string,
  now: () => number,
  extra?: {
    readonly files?: Readonly<Record<string, string>>;
    readonly toolArgs?: Record<string, unknown>;
  },
) {
  proposalArgs = extra?.toolArgs ?? {
    path: 'guarded.ts',
    edits: [{ find: 'answer = 41', replace: 'answer = 42' }],
  };
  const workspaceDir = await realpath(root);
  await writeFile(path.join(workspaceDir, 'guarded.ts'), baseline, 'utf8');
  for (const [name, text] of Object.entries(extra?.files ?? {})) {
    await writeFile(path.join(workspaceDir, name), text, 'utf8');
  }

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
      | {
          path: string;
          status: string;
          additions: number;
          deletions: number;
          unified?: string;
          beforeSha256?: string;
          hunks?: unknown[];
        }[]
      | undefined;
    expect(files).toHaveLength(1);
    expect(files?.[0]?.path).toBe('guarded.ts');
    expect(files?.[0]?.status).toBe('modified');
    // 渲染层 diff-card 原样渲染 unified：必须含真实增删行
    expect(files?.[0]?.unified).toContain('- answer = 41');
    expect(files?.[0]?.unified).toContain('+ answer = 42');
    expect(files?.[0]?.additions).toBeGreaterThan(0);
    expect(files?.[0]?.deletions).toBeGreaterThan(0);
    // before/after 摘要：每个文件自带真实基线哈希与提案哈希
    expect(files?.[0]?.beforeSha256).toBe(sha256Of(baseline));
    expect(files?.[0]?.hunks).toHaveLength(1);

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

  it('多文件提案：单 checkpoint 覆盖全部文件，逐文件 sha256 与落盘正确', async () => {
    const now = () => 1_700_000_000_000;
    const baseline = 'export const answer = 41;\n';
    const secondBaseline = 'export const value = 1;\n';
    const { payload, registry, workspaceDir } = await proposeViaModel(baseline, now, {
      files: { 'second.ts': secondBaseline },
      toolArgs: {
        files: [
          { path: 'guarded.ts', edits: [{ find: 'answer = 41', replace: 'answer = 42' }] },
          { path: 'second.ts', edits: [{ find: 'value = 1', replace: 'value = 2' }] },
        ],
      },
    });
    const diffId = String(payload['diffId'] ?? '');
    const checkpointId = String(payload['checkpointId'] ?? '');
    const files = payload['files'] as
      | {
          path: string;
          beforeSha256?: string;
          afterSha256?: string;
          hunks?: readonly unknown[];
        }[]
      | undefined;
    expect(files).toHaveLength(2);
    // 每个文件各自记录基线哈希，不能共用一份
    expect(files?.map((file) => file.beforeSha256)).toEqual([
      sha256Of(baseline),
      sha256Of(secondBaseline),
    ]);
    expect(files?.map((file) => file.path)).toEqual(['guarded.ts', 'second.ts']);
    expect(files?.every((file) => (file.hunks?.length ?? 0) > 0)).toBe(true);
    // 提议阶段两文件都不落盘
    expect(await readFile(path.join(workspaceDir, 'guarded.ts'), 'utf8')).toBe(baseline);
    expect(await readFile(path.join(workspaceDir, 'second.ts'), 'utf8')).toBe(secondBaseline);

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
    await turns.applyDiff({ taskId: SESSION_ID, diffId, checkpointId, traceId: TRACE_ID }, signal);
    const guardedAfter = await readFile(path.join(workspaceDir, 'guarded.ts'), 'utf8');
    const secondAfter = await readFile(path.join(workspaceDir, 'second.ts'), 'utf8');
    expect(guardedAfter).toBe('export const answer = 42;\n');
    expect(secondAfter).toBe('export const value = 2;\n');
    expect(sha256Of(guardedAfter)).toBe(files?.[0]?.afterSha256);
    expect(sha256Of(secondAfter)).toBe(files?.[1]?.afterSha256);

    await turns.revertDiff({ taskId: SESSION_ID, diffId, checkpointId, traceId: TRACE_ID }, signal);
    expect(await readFile(path.join(workspaceDir, 'guarded.ts'), 'utf8')).toBe(baseline);
    expect(await readFile(path.join(workspaceDir, 'second.ts'), 'utf8')).toBe(secondBaseline);
  });

  it('模型提案的 hunk 混合决策：拒绝项不落盘，落盘字节只含接受项', async () => {
    const now = () => 1_700_000_000_000;
    const baseline = `${Array.from({ length: 12 }, (_, index) => `line${String(index + 1)}`).join(
      '\n',
    )}\n`;
    const { payload, registry, workspaceDir } = await proposeViaModel(baseline, now, {
      toolArgs: {
        path: 'guarded.ts',
        edits: [
          { find: 'line2\n', replace: 'LINE2\n' },
          { find: 'line11\n', replace: 'LINE11\n' },
        ],
      },
    });
    const diffId = String(payload['diffId'] ?? '');
    const checkpointId = String(payload['checkpointId'] ?? '');
    const files = payload['files'] as
      | { hunks?: readonly { hunkId: string }[] }[]
      | undefined;
    const hunks = files?.[0]?.hunks ?? [];
    expect(hunks).toHaveLength(2);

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
    await turns.applyDiff(
      {
        taskId: SESSION_ID,
        diffId,
        checkpointId,
        traceId: TRACE_ID,
        hunks: [
          { hunkId: hunks[0]?.hunkId ?? '', decision: 'accepted' },
          { hunkId: hunks[1]?.hunkId ?? '', decision: 'rejected' },
        ],
      },
      new AbortController().signal,
    );
    const written = await readFile(path.join(workspaceDir, 'guarded.ts'), 'utf8');
    expect(written).toBe(baseline.replace('line2\n', 'LINE2\n'));
    expect(written).not.toContain('LINE11');
  });

  it('多文件 hunk 决策不串扰：A 接受第 1 块、B 拒绝第 1 块，逐文件字节正确', async () => {
    const now = () => 1_700_000_000_000;
    const aBaseline = numberedLines('a');
    const bBaseline = numberedLines('b');
    const { payload, registry, workspaceDir } = await proposeViaModel(aBaseline, now, {
      files: { 'second.ts': bBaseline },
      toolArgs: {
        files: [
          { path: 'guarded.ts', edits: [editOf('a2', 'A2FIX'), editOf('a11', 'A11FIX')] },
          { path: 'second.ts', edits: [editOf('b2', 'B2FIX'), editOf('b11', 'B11FIX')] },
        ],
      },
    });
    const diffId = String(payload['diffId'] ?? '');
    const checkpointId = String(payload['checkpointId'] ?? '');
    const files = payload['files'] as
      | { path: string; hunks?: readonly { hunkId: string }[] }[]
      | undefined;
    const aHunks = files?.[0]?.hunks ?? [];
    const bHunks = files?.[1]?.hunks ?? [];
    expect(aHunks).toHaveLength(2);
    expect(bHunks).toHaveLength(2);
    // 致命缺陷回归：同一 diffId 下四个 hunk 必须全局唯一，否则决策会跨文件串写
    const allIds = [...aHunks, ...bHunks].map((hunk) => hunk.hunkId);
    expect(new Set(allIds).size).toBe(4);

    const turns = createHost(registry, workspaceDir, now);
    await turns.applyDiff(
      {
        taskId: SESSION_ID,
        diffId,
        checkpointId,
        traceId: TRACE_ID,
        hunks: [
          { hunkId: aHunks[0]?.hunkId ?? '', decision: 'accepted' },
          { hunkId: aHunks[1]?.hunkId ?? '', decision: 'rejected' },
          { hunkId: bHunks[0]?.hunkId ?? '', decision: 'rejected' },
          { hunkId: bHunks[1]?.hunkId ?? '', decision: 'accepted' },
        ],
      },
      new AbortController().signal,
    );

    const aWritten = await readFile(path.join(workspaceDir, 'guarded.ts'), 'utf8');
    const bWritten = await readFile(path.join(workspaceDir, 'second.ts'), 'utf8');
    // A：只接受第 1 块 → 出现 A2FIX，不能出现 A11FIX
    expect(aWritten).toBe(replaceLine(aBaseline, 'a2', 'A2FIX'));
    expect(aWritten).toContain('A2FIX');
    expect(aWritten).not.toContain('A11FIX');
    // B：拒绝第 1 块、接受第 2 块 → 出现 B11FIX，不能出现 B2FIX
    expect(bWritten).toBe(replaceLine(bBaseline, 'b11', 'B11FIX'));
    expect(bWritten).toContain('B11FIX');
    expect(bWritten).not.toContain('B2FIX');
  });

  it('跨文件决策互不影响：翻转 A 的决策后 B 的落盘结果不变', async () => {
    const now = () => 1_700_000_000_000;
    const aBaseline = numberedLines('a');
    const bBaseline = numberedLines('b');
    const { payload, registry, workspaceDir } = await proposeViaModel(aBaseline, now, {
      files: { 'second.ts': bBaseline },
      toolArgs: {
        files: [
          { path: 'guarded.ts', edits: [editOf('a2', 'A2FIX'), editOf('a11', 'A11FIX')] },
          { path: 'second.ts', edits: [editOf('b2', 'B2FIX'), editOf('b11', 'B11FIX')] },
        ],
      },
    });
    const diffId = String(payload['diffId'] ?? '');
    const checkpointId = String(payload['checkpointId'] ?? '');
    const files = payload['files'] as
      | { path: string; hunks?: readonly { hunkId: string }[] }[]
      | undefined;
    const aHunks = files?.[0]?.hunks ?? [];
    const bHunks = files?.[1]?.hunks ?? [];

    const turns = createHost(registry, workspaceDir, now);
    await turns.applyDiff(
      {
        taskId: SESSION_ID,
        diffId,
        checkpointId,
        traceId: TRACE_ID,
        hunks: [
          // A 翻转：拒绝第 1 块、接受第 2 块
          { hunkId: aHunks[0]?.hunkId ?? '', decision: 'rejected' },
          { hunkId: aHunks[1]?.hunkId ?? '', decision: 'accepted' },
          // B 与上一用例完全一致：拒绝第 1 块、接受第 2 块
          { hunkId: bHunks[0]?.hunkId ?? '', decision: 'rejected' },
          { hunkId: bHunks[1]?.hunkId ?? '', decision: 'accepted' },
        ],
      },
      new AbortController().signal,
    );

    const aWritten = await readFile(path.join(workspaceDir, 'guarded.ts'), 'utf8');
    const bWritten = await readFile(path.join(workspaceDir, 'second.ts'), 'utf8');
    expect(aWritten).toBe(replaceLine(aBaseline, 'a11', 'A11FIX'));
    expect(aWritten).not.toContain('A2FIX');
    // A 的决策翻转后，B 仍然只写入第 2 块，字节与上一用例一致
    expect(bWritten).toBe(replaceLine(bBaseline, 'b11', 'B11FIX'));
    expect(bWritten).not.toContain('B2FIX');
  });
});

/** 12 行编号文本（含结尾换行），用于稳定切出「距离足够远」的两个 hunk */
function numberedLines(prefix: string): string {
  return `${Array.from({ length: 12 }, (_, index) => `${prefix}${String(index + 1)}`).join('\n')}\n`;
}

function editOf(find: string, replace: string): { find: string; replace: string } {
  return { find: `${find}\n`, replace: `${replace}\n` };
}

/** 按整行替换，避免子串命中造成误判 */
function replaceLine(text: string, from: string, to: string): string {
  return text
    .split('\n')
    .map((line) => (line === from ? to : line))
    .join('\n');
}

/** 与生产同构的 applyDiff 宿主：真实 checkpoint、真实 writePatch */
function createHost(
  registry: ReturnType<typeof createModelDiffRegistry>,
  workspaceDir: string,
  now: () => number,
) {
  return createAgentTurnHost({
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
}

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
