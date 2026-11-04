/**
 * 回合上下文流水线实测（spec/54 §10）。
 *
 * 覆盖：组装顺序（系统 → 历史 → 本轮目标）、压缩触发与压缩后预算、超硬上限失败。
 * 作者：Sam（@sam）
 */
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TaskView } from '@aster/contracts';
import { createTokenBudget } from '@aster/agent-runtime';
import {
  createAgentStateStore,
  type AgentStateStore,
  type SessionRecord,
} from './agent-state-store.js';
import { buildTurnContext, DEFAULT_WINDOW_TOKENS, SYSTEM_PROMPT } from './context-pipeline.js';
import { createModelProposePatch } from './index.js';
import type { ModelChatRequest, ModelHost } from './model-host.js';

let root: string;
let store: AgentStateStore;
const SESSION_ID = 'sess_ctx';
const TASK_ID = 'task_ctx';

function view(messages: { role: 'user' | 'assistant'; text: string }[]): TaskView {
  return {
    taskId: TASK_ID,
    title: '上下文测试',
    goal: '',
    createdAt: 1,
    updatedAt: 2,
    runtimeStatus: 'executing',
    plan: null,
    messages: messages.map((message, index) => ({
      id: `msg_${index}`,
      role: message.role,
      text: message.text,
      at: index,
    })),
    activities: [],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: null,
    pendingApproval: null,
  } as unknown as TaskView;
}

async function seed(messages: { role: 'user' | 'assistant'; text: string }[]): Promise<void> {
  await store.writeTask({ sessionId: SESSION_ID, turnId: 'turn_ctx', view: view(messages) });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aster-context-'));
  store = createAgentStateStore(root);
  const sessions: SessionRecord[] = [
    { id: SESSION_ID, name: '', createdAt: 1, updatedAt: 2, taskId: TASK_ID, projectId: null },
  ];
  await store.writeSessions(sessions);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('buildTurnContext', () => {
  it('组装顺序：系统提示在前，历史居中，本轮指令最后', async () => {
    await seed([
      { role: 'user', text: '先看 a.txt' },
      { role: 'assistant', text: '已查看 a.txt' },
      { role: 'user', text: '把 hello 改成 hello world' },
    ]);
    const context = await buildTurnContext({
      store,
      sessionId: SESSION_ID,
      instruction: '把 hello 改成 hello world',
      windowTokens: DEFAULT_WINDOW_TOKENS,
      target: 'a.txt',
    });
    expect(context.compacted).toBe(false);
    expect(context.messages).toHaveLength(2);
    expect(context.messages[0]?.role).toBe('system');
    expect(context.messages[0]?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('编码代理'),
    });
    const userText = (context.messages[1]?.content[0] as { text: string }).text;
    expect(userText.indexOf('先看 a.txt')).toBeLessThan(userText.indexOf('已查看 a.txt'));
    expect(userText.indexOf('已查看 a.txt')).toBeLessThan(userText.indexOf('instruction:'));
    expect(userText.endsWith('把 hello 改成 hello world')).toBe(true);
  });

  it('超触发阈值先压缩：超过窗口的历史仍能组装出满足预算的请求', async () => {
    // 600 条消息约 3.3 万 token，超过 32k 窗口的触发阈值（0.8 × 可用窗口）
    const history = Array.from({ length: 600 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `第 ${index} 轮：${'x'.repeat(200)}`,
    }));
    await seed(history);
    const windowTokens = DEFAULT_WINDOW_TOKENS;
    const context = await buildTurnContext({
      store,
      sessionId: SESSION_ID,
      instruction: '继续',
      windowTokens,
    });
    expect(context.compacted).toBe(true);
    expect(context.dropped).toBeGreaterThan(0);
    expect(context.estimatedTokens).toBeLessThanOrEqual(createTokenBudget(windowTokens).inputLimit);
    expect(context.messages).toHaveLength(2);
    expect((context.messages[1]?.content[0] as { text: string }).text).toContain('压缩摘要');
  });

  it('压缩后仍超硬上限：明确失败而不是静默截断', async () => {
    await seed([{ role: 'user', text: '短历史' }]);
    const instruction = 'x'.repeat(150_000);
    await expect(
      buildTurnContext({
        store,
        sessionId: SESSION_ID,
        instruction,
        windowTokens: DEFAULT_WINDOW_TOKENS,
      }),
    ).rejects.toMatchObject({
      code: 'ASTER-MODEL-CONTEXT',
      details: { reason: 'context_over_hard_limit' },
    });
  });
  it('超窗口历史仍发出模型请求：压缩发生在请求之前，不是直接抛错', async () => {
    const history = Array.from({ length: 600 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `第 ${index} 轮：${'x'.repeat(200)}`,
    }));
    await seed(history);
    const seen: ModelChatRequest[] = [];
    const modelHost = {
      chat: async (request: ModelChatRequest) => {
        seen.push(request);
        return { text: 'const hello = "hello world";\n' };
      },
      list: async () => ({ models: [] }),
      cancel: async () => ({ cancelled: true }),
      verify: async () => undefined,
      contextWindow: async () => DEFAULT_WINDOW_TOKENS,
    } as unknown as ModelHost;
    const propose = createModelProposePatch(modelHost, store);
    await propose({
      taskId: TASK_ID,
      stepId: 'step_01',
      target: 'a.txt',
      baseline: "const hello = 'hello';\n",
      baselineSha256: null,
      sessionId: SESSION_ID,
      instruction: '继续',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.messages.at(-1)?.role).toBe('user');
  });
});

describe('系统提示常量', () => {
  it('包含工作区信任边界约束', () => {
    expect(SYSTEM_PROMPT).toContain('工作区根');
  });
});
