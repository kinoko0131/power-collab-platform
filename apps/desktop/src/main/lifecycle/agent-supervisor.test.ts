/**
 * AgentSupervisor 单测（M0-T04）。
 * 全部使用假时钟 + 假进程 + 假日志，验证重启熔断、心跳巡检、请求超时/取消与优雅停止。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { WorkerRequestSchema, type AgentPingResult, type WorkerRequest } from '@aster/contracts';
import {
  AgentSupervisor,
  type AgentProcessHandle,
  type AgentSnapshot,
  type Scheduler,
} from './agent-supervisor.js';
import type { LogFields, LogLevel, Logger } from './logger.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

interface TimerRecord {
  readonly id: number;
  due: number;
  readonly callback: () => void;
  readonly intervalMs: number | null;
}

class FakeScheduler implements Scheduler {
  private current: number;
  private nextId = 1;
  private timers: TimerRecord[] = [];

  constructor(startAt = 1_000) {
    this.current = startAt;
  }

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.push({ id, due: this.current + ms, callback, intervalMs: null });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  }

  setInterval(callback: () => void, ms: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.push({ id, due: this.current + ms, callback, intervalMs: ms });
    return id;
  }

  clearInterval(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  }

  /** 推进假时钟并顺序执行到期定时器（含周期任务） */
  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      const due = this.timers
        .filter((timer) => timer.due <= target)
        .sort((left, right) => left.due - right.due || left.id - right.id)[0];
      if (due === undefined) {
        break;
      }
      this.current = due.due;
      if (due.intervalMs === null) {
        this.timers = this.timers.filter((timer) => timer.id !== due.id);
        due.callback();
        continue;
      }
      due.due = this.current + due.intervalMs;
      due.callback();
    }
    this.current = target;
  }
}

class FakeProcess implements AgentProcessHandle {
  readonly pid: number;
  readonly posted: unknown[] = [];
  killed = false;
  private readonly messageCallbacks: ((message: unknown) => void)[] = [];
  private readonly exitCallbacks: ((code: number | null) => void)[] = [];

  constructor(pid: number) {
    this.pid = pid;
  }

  postMessage(message: unknown): void {
    if (this.failNextPost) {
      this.failNextPost = false;
      throw new Error('post failed');
    }
    this.posted.push(message);
  }

  /** 模拟下一次投递抛错（进程已退出但未触发 onExit 的情形） */
  failNextPost = false;

  onMessage(callback: (message: unknown) => void): void {
    this.messageCallbacks.push(callback);
  }

  onExit(callback: (code: number | null) => void): void {
    this.exitCallbacks.push(callback);
  }

  kill(): void {
    this.killed = true;
  }

  emitMessage(message: unknown): void {
    for (const callback of [...this.messageCallbacks]) {
      callback(message);
    }
  }

  emitExit(code: number | null = 0): void {
    for (const callback of [...this.exitCallbacks]) {
      callback(code);
    }
  }
}

interface LogEntry {
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: LogFields | undefined;
  readonly traceId: string | undefined;
}

class FakeLogger implements Logger {
  readonly entries: LogEntry[] = [];

  debug(event: string, fields?: LogFields, traceId?: string): void {
    this.entries.push({ level: 'debug', event, fields, traceId });
  }

  info(event: string, fields?: LogFields, traceId?: string): void {
    this.entries.push({ level: 'info', event, fields, traceId });
  }

  warn(event: string, fields?: LogFields, traceId?: string): void {
    this.entries.push({ level: 'warn', event, fields, traceId });
  }

  error(event: string, fields?: LogFields, traceId?: string): void {
    this.entries.push({ level: 'error', event, fields, traceId });
  }
}

interface Harness {
  readonly scheduler: FakeScheduler;
  readonly logger: FakeLogger;
  readonly processes: FakeProcess[];
  readonly supervisor: AgentSupervisor;
}

function createHarness(): Harness {
  const scheduler = new FakeScheduler();
  const logger = new FakeLogger();
  const processes: FakeProcess[] = [];
  let nextPid = 5_000;
  const supervisor = new AgentSupervisor({
    spawn: () => {
      const process = new FakeProcess(nextPid);
      nextPid += 1;
      processes.push(process);
      return process;
    },
    logger,
    scheduler,
  });
  return { scheduler, logger, processes, supervisor };
}

function currentProcess(harness: Harness): FakeProcess {
  const process = harness.processes[harness.processes.length - 1];
  if (process === undefined) {
    throw new Error('no process spawned');
  }
  return process;
}

function makeReady(pid: number): unknown {
  return { kind: 'ready', v: 1, pid, startedAt: 0 };
}

function lastRequest(process: FakeProcess): WorkerRequest {
  const raw = process.posted[process.posted.length - 1];
  const parsed = WorkerRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('expected a request message');
  }
  return parsed.data;
}

function makeResponse(request: WorkerRequest, pid: number): unknown {
  const result: AgentPingResult = {
    pong: true,
    seq: request.seq,
    agentPid: pid,
    echo: request.taskId,
  };
  return {
    kind: 'response',
    v: 1,
    id: request.id,
    seq: request.seq,
    traceId: request.traceId,
    taskId: request.taskId,
    ok: true,
    result,
  };
}

function snapshot(harness: Harness): AgentSnapshot {
  return harness.supervisor.snapshot();
}

describe('AgentSupervisor', () => {
  it('ready 后 ping 成功且 seq 单调递增', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const process = currentProcess(harness);
    process.emitMessage(makeReady(process.pid));

    const first = harness.supervisor.request('ping', { traceId: TRACE_ID, taskId: 'task-1' });
    const firstRequest = lastRequest(process);
    expect(firstRequest.seq).toBe(1);
    expect(firstRequest.traceId).toBe(TRACE_ID);
    process.emitMessage(makeResponse(firstRequest, process.pid));
    await expect(first).resolves.toEqual({
      pong: true,
      seq: 1,
      agentPid: process.pid,
      echo: 'task-1',
    });

    const second = harness.supervisor.request('ping', { traceId: TRACE_ID, taskId: 'task-1' });
    const secondRequest = lastRequest(process);
    expect(secondRequest.seq).toBe(2);
    process.emitMessage(makeResponse(secondRequest, process.pid));
    await expect(second).resolves.toMatchObject({ seq: 2 });
  });

  it('投递失败不占用 seq：同一任务重试仍从 1 开始', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const process = currentProcess(harness);
    process.emitMessage(makeReady(process.pid));

    process.failNextPost = true;
    await expect(
      harness.supervisor.request('ping', { traceId: TRACE_ID, taskId: 'task-1' }),
    ).rejects.toMatchObject({ code: 'ASTER-AGENT-UNAVAILABLE' });

    const retry = harness.supervisor.request('ping', { traceId: TRACE_ID, taskId: 'task-1' });
    const retryRequest = lastRequest(process);
    expect(retryRequest.seq).toBe(1);
    process.emitMessage(makeResponse(retryRequest, process.pid));
    await expect(retry).resolves.toMatchObject({ seq: 1 });
  });

  it('未 ready 时请求返回 ASTER-AGENT-UNAVAILABLE', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const assertion = expect(
      harness.supervisor.request('ping', { traceId: TRACE_ID, taskId: 'task-1' }),
    ).rejects.toMatchObject({ code: 'ASTER-AGENT-UNAVAILABLE' });
    await assertion;
    expect(snapshot(harness).state).toBe('starting');
  });

  it('请求超时返回 ASTER-TIMEOUT 并清理挂起', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const process = currentProcess(harness);
    process.emitMessage(makeReady(process.pid));

    const request = harness.supervisor.request('ping', { traceId: TRACE_ID, taskId: 'task-1' });
    const assertion = expect(request).rejects.toMatchObject({ code: 'ASTER-TIMEOUT' });
    harness.scheduler.advance(3_000);
    await assertion;

    // 超时后迟到的响应不得再影响任何状态
    const requestMessage = lastRequest(process);
    process.emitMessage(makeResponse(requestMessage, process.pid));
    expect(snapshot(harness).state).toBe('ready');
  });

  it('worker 异常退出触发重启且 restarts 递增', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const first = currentProcess(harness);
    first.emitMessage(makeReady(first.pid));
    expect(snapshot(harness).state).toBe('ready');

    first.emitExit(1);
    expect(snapshot(harness)).toMatchObject({ state: 'restarting', restarts: 1, pid: null });

    harness.scheduler.advance(200);
    expect(harness.processes).toHaveLength(2);
    const second = currentProcess(harness);
    second.emitMessage(makeReady(second.pid));
    expect(snapshot(harness)).toMatchObject({ state: 'ready', restarts: 1, pid: second.pid });
  });

  it('窗口内超过 5 次重启进入 failed 且不再 spawn', () => {
    const harness = createHarness();
    harness.supervisor.start();

    for (let index = 0; index < 5; index += 1) {
      const process = currentProcess(harness);
      process.emitExit(1);
      expect(snapshot(harness).state).toBe('restarting');
      harness.scheduler.advance(200);
    }
    expect(snapshot(harness).restarts).toBe(5);
    expect(harness.processes).toHaveLength(6);

    const lastProcess = currentProcess(harness);
    lastProcess.emitExit(1);
    expect(snapshot(harness)).toMatchObject({ state: 'failed', restarts: 5, pid: null });

    harness.scheduler.advance(1_000);
    expect(harness.processes).toHaveLength(6);
    expect(harness.logger.entries.some((entry) => entry.event === 'agent.restart_limit')).toBe(
      true,
    );
  });

  it('心跳超时触发 kill 并进入重启流程', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const process = currentProcess(harness);
    process.emitMessage(makeReady(process.pid));

    // 默认巡检 5s、超时 15s；推进 20s 必然越过阈值
    harness.scheduler.advance(20_000);
    expect(process.killed).toBe(true);
    expect(harness.logger.entries.some((entry) => entry.event === 'agent.heartbeat_timeout')).toBe(
      true,
    );

    process.emitExit(null);
    expect(snapshot(harness).state).toBe('restarting');
    harness.scheduler.advance(200);
    expect(harness.processes).toHaveLength(2);
  });

  it('stop() 发送 shutdown、到点 kill、Promise 结束且不再重启', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const process = currentProcess(harness);
    process.emitMessage(makeReady(process.pid));

    const stopPromise = harness.supervisor.stop();
    const shutdown = process.posted[process.posted.length - 1];
    expect(shutdown).toMatchObject({ kind: 'shutdown', v: 1, reason: 'app-quit' });

    harness.scheduler.advance(500);
    expect(process.killed).toBe(true);
    await expect(stopPromise).resolves.toBeUndefined();

    process.emitExit(0);
    expect(snapshot(harness).state).toBe('stopped');
    harness.scheduler.advance(1_000);
    expect(harness.processes).toHaveLength(1);

    // 重复调用安全且返回同一个已完成 Promise
    await expect(harness.supervisor.stop()).resolves.toBeUndefined();
  });

  it('abort signal 返回 ASTER-CANCELLED 并清理计时器', async () => {
    const harness = createHarness();
    harness.supervisor.start();
    const process = currentProcess(harness);
    process.emitMessage(makeReady(process.pid));

    const controller = new AbortController();
    const request = harness.supervisor.request('ping', {
      traceId: TRACE_ID,
      taskId: 'task-1',
      signal: controller.signal,
    });
    const assertion = expect(request).rejects.toMatchObject({ code: 'ASTER-CANCELLED' });
    controller.abort();
    await assertion;

    // 已取消请求的超时计时器必须被清理，推进时钟不应再产生副作用
    harness.scheduler.advance(3_000);
    expect(snapshot(harness).state).toBe('ready');
  });
});
