/**
 * Agent 运行时骨架单测（M0-T04）。
 * 覆盖 seq 严格 +1（INV-10）、ping 结果、非法消息容错、优雅退出与心跳 uptime。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentPingResultSchema, type WorkerToMainMessage } from '@aster/contracts';
import { createAgentWorker, type AgentWorkerDeps } from './agent-worker.js';

/** 26 位 ULID，满足 TraceIdSchema */
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

function makeRequest(
  overrides: Partial<{ seq: number; taskId: string; id: string }> = {},
): unknown {
  return {
    kind: 'request',
    v: 1,
    id: overrides.id ?? 'req-1',
    seq: overrides.seq ?? 1,
    traceId: TRACE_ID,
    taskId: overrides.taskId ?? 'task-1',
    method: 'ping',
    payload: {},
  };
}

function setup(options: { now?: () => number; onInvalidMessage?: (reason: string) => void } = {}): {
  worker: ReturnType<typeof createAgentWorker>;
  posted: WorkerToMainMessage[];
} {
  const posted: WorkerToMainMessage[] = [];
  const deps: AgentWorkerDeps = {
    pid: 4_321,
    now: options.now ?? (() => 1_000),
    post: (message) => {
      posted.push(message);
    },
    ...(options.onInvalidMessage !== undefined
      ? { onInvalidMessage: options.onInvalidMessage }
      : {}),
  };
  return { worker: createAgentWorker(deps), posted };
}

function firstResponse(
  posted: WorkerToMainMessage[],
): Extract<WorkerToMainMessage, { kind: 'response' }> {
  const message = posted[0];
  if (message?.kind !== 'response') {
    throw new Error('expected a response message');
  }
  return message;
}

function parsePingResult(response: Extract<WorkerToMainMessage, { kind: 'response' }>): unknown {
  const parsed = AgentPingResultSchema.safeParse(response.result);
  if (!parsed.success) {
    throw new Error('ping result does not match AgentPingResultSchema');
  }
  return parsed.data;
}

describe('agent-worker', () => {
  it('正常 ping 返回 seq=1 / pong / pid / echo', () => {
    const { worker, posted } = setup();
    worker.handleMessage(makeRequest({ seq: 1 }));

    expect(posted).toHaveLength(1);
    const response = firstResponse(posted);
    expect(response.ok).toBe(true);
    expect(response.id).toBe('req-1');
    expect(response.seq).toBe(1);
    expect(response.traceId).toBe(TRACE_ID);
    expect(response.taskId).toBe('task-1');
    expect(parsePingResult(response)).toEqual({
      pong: true,
      seq: 1,
      agentPid: 4_321,
      echo: 'task-1',
    });
    expect(worker.lastSeq('task-1')).toBe(1);
  });

  it('同一任务第二次请求 seq 严格递增为 2', () => {
    const { worker, posted } = setup();
    worker.handleMessage(makeRequest({ seq: 1, id: 'req-1' }));
    worker.handleMessage(makeRequest({ seq: 2, id: 'req-2' }));

    expect(posted).toHaveLength(2);
    const second = posted[1];
    if (second?.kind !== 'response') {
      throw new Error('expected second response');
    }
    expect(second.seq).toBe(2);
    expect(second.id).toBe('req-2');
    expect(parsePingResult(second)).toMatchObject({ seq: 2 });
    expect(worker.lastSeq('task-1')).toBe(2);
  });

  it('跳号返回 ASTER-AGENT-SEQ-INVALID 且不推进 lastSeq', () => {
    const { worker, posted } = setup();
    worker.handleMessage(makeRequest({ seq: 3, id: 'req-jump' }));

    expect(posted).toHaveLength(1);
    const response = firstResponse(posted);
    expect(response.ok).toBe(false);
    expect(response.error?.code).toBe('ASTER-AGENT-SEQ-INVALID');
    expect(response.error?.details).toEqual({
      taskId: 'task-1',
      expected: 1,
      received: 3,
    });
    expect(worker.lastSeq('task-1')).toBeUndefined();

    // 跳号被拒后，合法的 seq=1 仍应被接受，证明序号未被推进
    worker.handleMessage(makeRequest({ seq: 1, id: 'req-ok' }));
    expect(worker.lastSeq('task-1')).toBe(1);
  });

  it('未知 kind 与非法消息不抛异常且不产生响应', () => {
    const invalidReasons: string[] = [];
    const { worker, posted } = setup({
      onInvalidMessage: (reason) => {
        invalidReasons.push(reason);
      },
    });

    expect(() => {
      worker.handleMessage({ kind: 'unknown' });
      worker.handleMessage(null);
      worker.handleMessage('not-a-message');
      worker.handleMessage({ kind: 'request' });
      worker.handleMessage({ kind: 'request', v: 2, id: 'x', seq: 1, traceId: TRACE_ID });
    }).not.toThrow();

    expect(posted).toHaveLength(0);
    expect(invalidReasons.length).toBeGreaterThan(0);
  });

  it('shutdown 先回 bye，之后忽略一切请求', () => {
    const { worker, posted } = setup();
    worker.handleMessage({ kind: 'shutdown', v: 1, reason: 'manual' });

    expect(posted).toHaveLength(1);
    expect(posted[0]?.kind).toBe('bye');
    expect(worker.isStopped()).toBe(true);

    worker.handleMessage(makeRequest({ seq: 1 }));
    worker.shutdown('restart');
    worker.heartbeat();
    expect(posted).toHaveLength(1);
  });

  it('心跳上报正确的 at 与 uptimeMs', () => {
    let clock = 1_000;
    const { worker, posted } = setup({ now: () => clock });
    worker.announceReady();
    clock = 1_500;
    worker.heartbeat();

    const ready = posted[0];
    if (ready?.kind !== 'ready') {
      throw new Error('expected ready message');
    }
    expect(ready.pid).toBe(4_321);
    expect(ready.startedAt).toBe(1_000);

    const heartbeat = posted[1];
    if (heartbeat?.kind !== 'heartbeat') {
      throw new Error('expected heartbeat message');
    }
    expect(heartbeat.pid).toBe(4_321);
    expect(heartbeat.at).toBe(1_500);
    expect(heartbeat.uptimeMs).toBe(500);
  });
});
