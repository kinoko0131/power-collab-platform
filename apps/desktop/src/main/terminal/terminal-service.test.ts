/**
 * 终端服务真机用例：真实 spawn、输出、取消（含 ps 取证）、超时、截断、白名单与工作区信任。
 * 不用假进程：所有断言都基于 child_process 的真实行为。
 *
 * 作者：Sam（@sam）
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { TerminalEvent, TerminalExitEvent, TerminalLineEvent } from '@aster/contracts';
import { TerminalService, type TerminalServiceDeps } from './terminal-service.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const ROOT = mkdtempSync(join(tmpdir(), 'aster-term-'));

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

interface Harness {
  readonly service: TerminalService;
  readonly events: TerminalEvent[];
  readonly exit: Promise<TerminalExitEvent>;
}

function createHarness(overrides: Partial<TerminalServiceDeps> = {}): Harness {
  const events: TerminalEvent[] = [];
  let resolveExit: (event: TerminalExitEvent) => void = () => undefined;
  const exit = new Promise<TerminalExitEvent>((resolve) => {
    resolveExit = resolve;
  });
  const service = new TerminalService({
    resolveProjectId: async () => 'project-1',
    workspaceForProject: () => ({ rootPath: ROOT, readOnly: false, trustState: 'trusted' }),
    emit: (event) => {
      events.push(event);
      if (event.type === 'terminal.exit') resolveExit(event);
    },
    ...overrides,
  });
  return { service, events, exit };
}

function lines(events: readonly TerminalEvent[]): TerminalLineEvent[] {
  return events.filter((event): event is TerminalLineEvent => event.type === 'terminal.lines');
}

/** 轮询 ps：进程退出后短暂可能仍是僵尸，最多等 600ms */
async function waitGone(pid: number): Promise<{ pidAlive: boolean; groupAlive: boolean }> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const pidCheck = spawnSync('ps', ['-p', String(pid)], { encoding: 'utf8' });
    const groupCheck = spawnSync('ps', ['-o', 'pid=', '-g', String(pid)], { encoding: 'utf8' });
    const pidAlive = pidCheck.status === 0;
    const groupAlive = groupCheck.stdout.trim().length > 0;
    if (!pidAlive && !groupAlive) return { pidAlive, groupAlive };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    pidAlive: spawnSync('ps', ['-p', String(pid)]).status === 0,
    groupAlive:
      spawnSync('ps', ['-o', 'pid=', '-g', String(pid)])
        .stdout.toString()
        .trim().length > 0,
  };
}

describe('TerminalService 真实执行', () => {
  it('node -e 输出 5 行并以退出码 0 结束', async () => {
    const harness = createHarness();
    await harness.service.run({
      traceId: TRACE_ID,
      sessionId: 'session-1',
      command: 'node',
      args: ['-e', 'for(let i=0;i<5;i++) console.log(i)'],
      timeoutMs: 10_000,
    });
    const exit = await harness.exit;

    expect(lines(harness.events).map((line) => line.text)).toEqual(['0', '1', '2', '3', '4']);
    expect(exit.code).toBe(0);
    expect(exit.cancelled).toBe(false);
    expect(exit.timedOut).toBe(false);
    expect(exit.truncated).toBe(false);
  });

  it('sleep 30 可取消，且进程与进程组真的消失（ps 取证）', async () => {
    let spawnedPid: number | null = null;
    let notifySpawn: (pid: number) => void = () => undefined;
    const spawnSeen = new Promise<number>((resolve) => {
      notifySpawn = resolve;
    });
    const harness = createHarness({
      onSpawn: (pid) => {
        spawnedPid = pid;
        notifySpawn(pid);
      },
    });

    const { terminalId } = await harness.service.run({
      traceId: TRACE_ID,
      sessionId: 'session-2',
      command: 'sleep',
      args: ['30'],
      timeoutMs: 60_000,
    });
    const pid = await spawnSeen;
    expect(spawnedPid).toBe(pid);

    // 取消前进程可被 ps 找到，证明它真的在跑
    const before = spawnSync('ps', ['-p', String(pid)], { encoding: 'utf8' });
    expect(before.status).toBe(0);

    expect(harness.service.cancel(terminalId)).toEqual({ cancelled: true });
    const exit = await harness.exit;
    expect(exit.cancelled).toBe(true);

    const gone = await waitGone(pid);
    expect(gone).toEqual({ pidAlive: false, groupAlive: false });
    // 幂等：已结束的终端再次取消返回 false
    expect(harness.service.cancel(terminalId)).toEqual({ cancelled: false });
  });

  it('超时按进程组终止并标记 timedOut', async () => {
    const harness = createHarness();
    await harness.service.run({
      traceId: TRACE_ID,
      sessionId: 'session-3',
      command: 'sleep',
      args: ['3'],
      timeoutMs: 1_000,
    });
    const exit = await harness.exit;
    expect(exit.timedOut).toBe(true);
    expect(exit.cancelled).toBe(false);
  });

  it('输出超过字节上限时截断并带标记', async () => {
    const harness = createHarness({ maxOutputBytes: 200 });
    await harness.service.run({
      traceId: TRACE_ID,
      sessionId: 'session-4',
      command: 'node',
      args: ['-e', 'for(let i=0;i<80;i++) console.log("y".repeat(20))'],
      timeoutMs: 10_000,
    });
    const exit = await harness.exit;

    const marker = lines(harness.events).find((line) => line.truncated);
    expect(marker?.text).toContain('输出已截断');
    expect(exit.truncated).toBe(true);
  });

  it('restricted / 只读工作区拒绝执行', async () => {
    const restricted = createHarness({
      workspaceForProject: () => ({ rootPath: ROOT, readOnly: false, trustState: 'restricted' }),
    });
    await expect(
      restricted.service.run({
        traceId: TRACE_ID,
        sessionId: 'session-5',
        command: 'pwd',
      }),
    ).rejects.toMatchObject({ code: 'ASTER-WORKSPACE-UNTRUSTED' });

    const readOnly = createHarness({
      workspaceForProject: () => ({ rootPath: ROOT, readOnly: true, trustState: 'trusted' }),
    });
    await expect(
      readOnly.service.run({
        traceId: TRACE_ID,
        sessionId: 'session-6',
        command: 'pwd',
      }),
    ).rejects.toMatchObject({ code: 'ASTER-WORKSPACE-UNTRUSTED' });
  });

  it('白名单外命令与带路径命令一律拒绝', async () => {
    const harness = createHarness();
    await expect(
      harness.service.run({
        traceId: TRACE_ID,
        sessionId: 'session-7',
        command: 'sh',
        args: ['-c', 'echo hi'],
      }),
    ).rejects.toMatchObject({ code: 'ASTER-TERM-BLOCKED' });

    await expect(
      harness.service.run({
        traceId: TRACE_ID,
        sessionId: 'session-8',
        command: '/bin/ls',
      }),
    ).rejects.toMatchObject({ code: 'ASTER-TERM-BLOCKED' });
  });

  it('会话不存在时拒绝执行', async () => {
    const harness = createHarness({ resolveProjectId: async () => null });
    await expect(
      harness.service.run({
        traceId: TRACE_ID,
        sessionId: 'session-missing',
        command: 'pwd',
      }),
    ).rejects.toMatchObject({ code: 'ASTER-SESSION-NOT-FOUND' });
  });
});
