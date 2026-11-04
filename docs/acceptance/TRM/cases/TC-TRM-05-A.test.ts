/**
 * 验收用例 TC-TRM-05-A ｜ F-TRM-05 多会话、历史与环境变量（spec/34 §3.2，TRM 模块强制 1 条）
 * 判据：环境变量值入日志次数 0；多终端互不阻塞（并发断言）
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-TRM-05-A/TC-TRM-05-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1（判据「历史」子项属 UI 面，不在本用例覆盖，需另登记）
 * 归档来源：docs/acceptance/M2-AGT/2026-11-03-m2-r5/verdict.md（term.run 环境变量白名单复核）
 *
 * 覆盖说明（避免"半条判据冒充整条"）：
 * - 前半「环境变量值入日志 0」＝执行器只允许白名单键透传给 runner，非白名单键在进入 runner 前就被拒；
 * - 后半「多终端互不阻塞」＝调度器对 term.run 以 cwd 为屏障键，不同 cwd 的并发上限必须 >1。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RUN_COMMAND_DESCRIPTOR,
  groupConcurrency,
  planBatch,
  runCommandTool,
  type BatchEntry,
  type ToolContext,
  type ToolInvocation,
} from '@aster/agent-runtime';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

// 探针密钥：只要它出现在 runner 收到的任何载荷里，就说明环境变量被带进了执行/日志面
const PROBE_SECRET = 'sk-trm-probe-1a2b3c4d5e';
const runners: Record<string, unknown>[] = [];
let workspace = '';
let cleanup = true;

beforeAll(async () => {
  const created = await mkdtemp(path.join(tmpdir(), 'trm-'));
  // realpath 消解 macOS /var -> /private/var 符号链接，否则 assertRealPathInside 会把临时目录判成越界
  workspace = await realpath(created);
  await mkdir(path.join(workspace, 'p1'));
  await mkdir(path.join(workspace, 'p2'));
});

afterAll(async () => {
  if (!cleanup) return;
  const { rm } = await import('node:fs/promises');
  await rm(workspace, { recursive: true, force: true });
});

function context(): ToolContext {
  return {
    taskId: 'task_trm_05',
    stepId: 'step_01',
    workspaceRoot: workspace,
    commands: async (input) => {
      // 记录 runner 实际收到的载荷：这就是「会不会进入日志/审计面」的观测点
      runners.push({ ...input } as unknown as Record<string, unknown>);
      return {
        exitCode: 0,
        signal: null,
        stdout: 'ok\n',
        stderr: '',
        timedOut: false,
        durationMs: 2,
        truncated: false,
      };
    },
    todos: {
      read: () => ({ revision: 0, items: [] }),
      write: (taskId) => ({ revision: 1, taskId, items: [] }),
    },
    askUser: undefined,
    now: () => 1_700_000_000_000,
  };
}

function invoke(callId: string): ToolInvocation {
  return {
    callId,
    batchId: 'batch_trm_05',
    indexInBatch: 0,
    taskId: 'task_trm_05',
    sessionId: 'sess_trm_05',
    stepId: 'step_01',
    tool: 'term.run',
    args: {},
    argsHash: `hash_${callId}`,
    deadlineMs: 5_000,
    traceId: 'trace_trm_05',
    dryRun: false,
  };
}

function termCall(callId: string, cwd: string): BatchEntry {
  return {
    call: { ...invoke(callId), args: { command: 'ls', cwd } },
    descriptor: RUN_COMMAND_DESCRIPTOR,
  };
}

describe('TC-TRM-05-A 环境变量不出现在执行/日志面，多终端按 cwd 并行', () => {
  it('非白名单环境变量在执行器边界被拒；不同 cwd 的终端调用互不串行', async () => {
    const before = runners.length;

    // 1) 密钥类环境变量必须被拒（ASTER-TERM-ENV-NOT-ALLOWED），且不得到达 runner
    let rejectedCode = '';
    try {
      await runCommandTool.execute(
        context(),
        { command: 'ls', cwd: 'p1', env: { [PROBE_SECRET]: 'value' } },
        invoke('call_secret'),
      );
    } catch (error) {
      rejectedCode = String((error as { code?: string }).code ?? '');
    }
    expect(rejectedCode, '非白名单环境变量必须被拒').toBe('ASTER-TERM-ENV-NOT-ALLOWED');

    // 2) 白名单键可透传；载荷里除声明键外不得出现任何其他环境变量
    const ok = await runCommandTool.execute(
      context(),
      { command: 'ls', cwd: 'p2', env: { CI: 'true' } },
      invoke('call_ok'),
    );
    const reached = runners.slice(before);
    const payload = JSON.stringify(reached);
    const envKeys = new Set(
      reached.flatMap((entry) => Object.keys((entry['env'] as Record<string, string>) ?? {})),
    );

    // 3) 调度面：不同 cwd 必须能并行（并发上限 >1），同 cwd 必须串行（上限 =1）
    const distinctGroups = planBatch([termCall('c1', 'p1'), termCall('c2', 'p2')]);
    const sameGroups = planBatch([termCall('c3', 'p1'), termCall('c4', 'p1')]);
    // 缺组按并发 0 处理：断言随后会把它判成红，不允许静默通过
    const distinctGroup = distinctGroups[0] ?? { mode: 'sequential', calls: [] };
    const sameGroup = sameGroups[0] ?? { mode: 'sequential', calls: [] };
    const distinctConcurrency = groupConcurrency(distinctGroup);
    const sameConcurrency = groupConcurrency(sameGroup);

    const artifact = writeArtifact('TC-TRM-05-A', {
      rejectedCode,
      envKeys: [...envKeys],
      exitCode: (ok.result as Record<string, unknown>)['exitCode'],
      distinctConcurrency,
      sameConcurrency,
      barrierKeys: distinctGroup.calls.map((entry) => entry.barrierKey),
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-TRM-05-A.artifact.json');

    expect(reached, 'runner 必须被调用一次').toHaveLength(1);
    expect(payload, 'runner 载荷不得携带探针密钥').not.toContain(PROBE_SECRET);
    expect(envKeys).toEqual(new Set(['CI']));
    expect(
      distinctConcurrency,
      `不同 cwd 的多终端必须互不阻塞，实测并发上限 ${distinctConcurrency}`,
    ).toBeGreaterThanOrEqual(2);
    expect(sameConcurrency, '同一 cwd 的终端调用必须串行').toBe(1);
  });
});
