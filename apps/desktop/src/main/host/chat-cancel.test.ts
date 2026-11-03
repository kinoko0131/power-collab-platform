/**
 * C-2：主对话中断的端到端取证（真实装配根 + 真实 JSON 落盘）。
 *
 * 链路：会话创建 → turns.send → 审批停点（挂起未完成工具）→ 真实模型流 → 用户中断
 * （turns.cancel）→ 终止上游流 → 落库 cancelled + cancelledAt → 半截消息保留并标 truncated。
 *
 * 断言口径：
 * 1. 事件序列以 text.delta 开头、以 error(ASTER-MODEL-CANCELLED) + turn.done(cancelled) 收尾；
 * 2. 中断后不再出现任何 text.delta（流真的停了，不是只改状态）；
 * 3. 持久化用 store.readTask 读盘校验，不依赖内存视图；
 * 4. 未完成的审批/步骤/活动不会残留为 running。
 *
 * 作者：Sam（@sam）
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_EVENTS_CHANNEL, type AgentPushEvent } from '@aster/contracts';
import { type Transport } from '@aster/model-provider';
import { ApprovalService } from '../agent/approval-service.js';
import { AgentEventHub, type IpcEventSender } from '../agent/event-hub.js';
import { createAgentStateStore, type AgentStateStore } from './agent-state-store.js';
import { createHostAdapters, type HostAdapters } from './index.js';
import type { ModelSettingsPort, ModelSettingsRecordView } from './model-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-test-0123456789abcdef';
const SIGNAL = new AbortController().signal;

function recordOf(): ModelSettingsRecordView {
  return {
    endpointId: 'deepseek',
    label: 'DeepSeek',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyRef: 'model.deepseek.api_key',
    contextWindowLimit: 64_000,
    maxOutputTokens: 512,
    enabled: true,
  };
}

function settingsStub(): ModelSettingsPort {
  return {
    list: () => [recordOf()],
    resolveSecret: async () => KEY,
    getPreferences: async () => ({ modelId: null }),
  };
}

function sse(content: string): Uint8Array {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
  );
}

/** 受测试门控的流：先吐第一段，等用户中断（abort）后拒绝；中断后不得再吐内容 */
function gatedTransport(gate: Promise<void>): Transport {
  return {
    async open(_request, signal) {
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* (): AsyncGenerator<Uint8Array> {
          yield sse('第一段');
          await Promise.race([
            gate,
            new Promise<never>((_, reject) => {
              signal.addEventListener(
                'abort',
                () => {
                  reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                },
                { once: true },
              );
            }),
          ]);
          // 只有未中断时才可能走到这里；用例会断言它从未发生
          yield sse('不应出现');
        })(),
        text: async () => '',
      };
    },
  };
}

function collectEvents(): {
  readonly sender: IpcEventSender;
  readonly events: AgentPushEvent[];
} {
  const events: AgentPushEvent[] = [];
  return {
    sender: {
      send: (channel, payload) => {
        if (channel === AGENT_EVENTS_CHANNEL) events.push(payload as AgentPushEvent);
      },
      isDestroyed: () => false,
    },
    events,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

let root: string;
let store: AgentStateStore;
let host: HostAdapters;
let hub: AgentEventHub;
let recorder: ReturnType<typeof collectEvents>;
let approvals: ApprovalService;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'aster-chat-cancel-'));
  store = createAgentStateStore(join(root, 'agent-state'));
  hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
  recorder = collectEvents();
  hub.subscribe(recorder.sender);
  approvals = new ApprovalService({
    emit: (input) => hub.publish(input),
    emitRuntime: (name, input) => hub.publishRuntime(name, input),
    hasAnswerer: () => true,
    // 不启动真实 300s 定时器：中断用例只关心状态落盘
    schedule: () => 0,
    cancel: () => undefined,
  });

  let clock = 1_700_000_000_000;
  const now = (): number => {
    clock += 1;
    return clock;
  };
  // 门控永远不会自行放行：只有 abort 才能让流退出，确保中断确实发生在流中途
  const gate = new Promise<void>(() => undefined);

  host = createHostAdapters({
    recentStorePath: join(root, 'recent-projects.json'),
    agentStore: store,
    checkpointRoot: join(root, 'checkpoints'),
    events: hub,
    approvals,
    now,
    model: {
      settings: settingsStub(),
      transport: gatedTransport(gate),
      emit: (input) => hub.publish(input),
    },
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('C-2 用户中断主对话', () => {
  it('停流 → cancelled + cancelledAt → 半截消息 truncated → 未完成工具不残留 running', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const sent = await host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '帮我写一段介绍' },
      SIGNAL,
    );
    const turnId = sent.turnId;

    // 真实审批停点：制造“未完成的工具调用”与运行中步骤
    const recordBefore = await store.readTask(created.sessionId);
    if (recordBefore === null) throw new Error('任务未创建');
    await store.writeTask({
      ...recordBefore,
      view: {
        ...recordBefore.view,
        runtimeStatus: 'executing',
        plan: {
          planId: 'plan_1',
          taskId: created.sessionId,
          goal: '',
          riskSummary: '',
          steps: [
            {
              stepId: 's1',
              title: '读取文件',
              summary: '读取文件',
              target: 'a.txt',
              risk: 'R1',
              acceptance: '读取成功',
              status: 'running',
              gate: 'approval',
            },
          ],
          createdAt: 1,
        },
        activities: [
          {
            id: 'act_1',
            kind: 'tool',
            text: '调用 fs.read',
            at: 1,
            status: 'running',
          },
        ],
      },
    });
    await host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 's1' },
      SIGNAL,
    );

    const beforeChat = recorder.events.length;
    const chatFn = host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    const chat = chatFn(
      {
        traceId: TRACE_ID,
        sessionId: created.sessionId,
        turnId,
        messages: [{ role: 'user', content: [{ type: 'text', text: '帮我写一段介绍' }] }],
      },
      SIGNAL,
    ).then(
      (result) => ({ ok: true as const, result }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    // 等到第一段增量真正抵达订阅端，确保中断发生在流中途
    await waitFor(() =>
      recorder.events.slice(beforeChat).some((event) => event.type === 'text.delta'),
    );

    const cancelled = await host.turns.cancel(
      { traceId: TRACE_ID, sessionId: created.sessionId, turnId },
      SIGNAL,
    );
    expect(cancelled.cancelled).toBe(true);

    const chatOutcome = await chat;
    expect(chatOutcome.ok).toBe(false);
    if (!chatOutcome.ok) {
      expect((chatOutcome.error as { code?: string }).code).toBe('ASTER-MODEL-CANCELLED');
    }

    // 中断后不再出现新的 text.delta
    const deltaCountAtCancel = recorder.events
      .slice(beforeChat)
      .filter((event) => event.type === 'text.delta').length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      recorder.events.slice(beforeChat).filter((event) => event.type === 'text.delta').length,
    ).toBe(deltaCountAtCancel);

    const slice = recorder.events.slice(beforeChat);
    const types = slice.map((event) => event.type);
    expect(types[0]).toBe('text.delta');
    expect(types).toContain('error');
    expect(types.at(-1)).toBe('turn.done');
    expect(types.indexOf('error')).toBeLessThan(types.indexOf('turn.done'));
    const errorEvent = slice.find((event) => event.type === 'error');
    expect(errorEvent?.payload['code']).toBe('ASTER-MODEL-CANCELLED');
    const doneEvent = slice.at(-1);
    expect(doneEvent?.payload['finishReason']).toBe('cancelled');

    // 持久化读盘校验（不接受只看内存）
    const persisted = await store.readTask(created.sessionId);
    if (persisted === null) throw new Error('任务记录丢失');
    const view = persisted.view;
    expect(persisted.turnId).toBe(turnId);
    expect(view.runtimeStatus).toBe('cancelled');
    expect(typeof view.cancelledAt).toBe('number');
    expect(view.cancelledAt).toBe(view.updatedAt);
    expect(view.pendingApproval).toBeNull();
    expect(view.plan?.steps[0]?.status).toBe('skipped');
    expect(view.activities[0]?.status).toBe('not_executed');

    const assistant = view.messages.filter((message) => message.role === 'assistant');
    expect(assistant).toHaveLength(1);
    expect(assistant[0]?.text).toBe('第一段');
    expect(assistant[0]?.truncated).toBe(true);
    expect(assistant[0]?.streaming).toBe(false);
    expect(view.messages.filter((message) => message.role === 'user')).toHaveLength(1);

    // 取消同时释放审批 waiter：迟到的批准必须被判为重放，而不是继续执行
    const approvalId = recorder.events.find((event) => event.type === 'approval.requested')
      ?.payload['approvalId'];
    expect(typeof approvalId).toBe('string');
    expect(() =>
      approvals.decide(
        {
          traceId: TRACE_ID,
          approvalId: approvalId as string,
          decision: 'approved',
          scope: 'once',
        },
        TRACE_ID,
      ),
    ).toThrow();
  });

  it('重复中断幂等：第二次返回 cancelled=false 且不重复写消息', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const sent = await host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '再试一次' },
      SIGNAL,
    );

    const first = await host.turns.cancel(
      { traceId: TRACE_ID, sessionId: created.sessionId, turnId: sent.turnId },
      SIGNAL,
    );
    expect(first.cancelled).toBe(true);
    const persisted = await store.readTask(created.sessionId);
    const messageCount = persisted?.view.messages.length;
    const second = await host.turns.cancel(
      { traceId: TRACE_ID, sessionId: created.sessionId, turnId: sent.turnId },
      SIGNAL,
    );
    expect(second.cancelled).toBe(false);
    expect((await store.readTask(created.sessionId))?.view.messages.length).toBe(messageCount);
  });
});
