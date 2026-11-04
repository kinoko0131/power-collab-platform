/**
 * 验收用例 TC-PRV-03-A ｜ F-PRV-03 设备尺寸、刷新与控制台（spec/34 §3.2，PRV 模块强制 1 条）
 * 判据：控制台错误可一键引用；预览故障不影响主编辑器
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-PRV-03-A/TC-PRV-03-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1（判据的「一键引用」按钮属渲染层，不在本用例覆盖；本用例断言其数据契约与 fail-loud 语义）
 * 归档来源：docs/acceptance/M6-PRV/2026-11-04-m6-r2/verdict.md（browser.* 端口与缓冲上限复核）
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CheckpointStore,
  consoleTool,
  type PreviewToolPort,
  type ToolContext,
  type ToolInvocation,
} from '@aster/agent-runtime';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

let workspace = '';
let cleanup = true;

beforeAll(async () => {
  workspace = await realpath(await mkdtemp(path.join(tmpdir(), 'prv-')));
});

afterAll(async () => {
  if (!cleanup) return;
  const { rm } = await import('node:fs/promises');
  await rm(workspace, { recursive: true, force: true });
});

/** 伪造的宿主预览端口：只负责回放缓冲内容，判定对象是被测工具而不是它 */
function previewOf(entries: readonly { seq: number; level: string; text: string }[]): PreviewToolPort {
  return {
    async navigate(input) {
      return { url: input.url };
    },
    async screenshot() {
      return { artifactId: 'art_1', sha256: 'x'.repeat(64), bytes: 1, width: 1, height: 1, at: 1 };
    },
    async readConsole(input) {
      const limit = input.limit ?? 100;
      const sliced = entries.slice(0, limit);
      return {
        entries: sliced,
        truncated: sliced.length < entries.length,
        dropped: entries.length - sliced.length,
      };
    },
  };
}

function contextOf(port?: PreviewToolPort): ToolContext {
  return {
    taskId: 'task_prv_03',
    stepId: 'step_01',
    workspaceRoot: workspace,
    checkpoints: new CheckpointStore({ workspaceRoot: workspace, checkpointRoot: workspace }),
    commands: async () => ({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: 1,
      truncated: false,
    }),
    todos: {
      read: () => ({ revision: 0, items: [] }),
      write: (taskId) => ({ revision: 1, taskId, items: [] }),
    },
    askUser: undefined,
    ...(port === undefined ? {} : { preview: port }),
    now: () => 1_700_000_000_000,
  };
}

function invoke(): ToolInvocation {
  return {
    callId: 'call_console',
    batchId: 'batch_prv_03',
    indexInBatch: 0,
    taskId: 'task_prv_03',
    sessionId: 'sess_prv_03',
    stepId: 'step_01',
    tool: 'browser.console',
    args: {},
    argsHash: 'hash_console',
    deadlineMs: 5_000,
    traceId: 'trace_prv_03',
    dryRun: false,
  };
}

const BUFFER = [
  { seq: 1, level: 'info', text: 'boot', at: 1 },
  { seq: 2, level: 'error', text: 'TypeError: undefined is not a function', at: 2 },
  { seq: 3, level: 'error', text: 'Failed to fetch /api/wages 500', at: 3 },
];

describe('TC-PRV-03-A 控制台错误可引用与预览端口缺失的 fail-loud', () => {
  it('错误条目带可引用 seq；预览端口缺失时显式失败而不是返回空缓冲', async () => {
    const read = await consoleTool.execute(contextOf(previewOf(BUFFER)), { limit: 3 }, invoke());
    const payload = read.result as Record<string, unknown>;
    const entries = payload['entries'] as { seq: number; level: string; text: string }[];
    const seqs = entries.map((entry) => entry.seq);
    const errorSeqs = entries.filter((entry) => entry.level === 'error').map((entry) => entry.seq);

    // 端口未装配（预览进程崩溃/未启动）：必须抛出显式错误码，禁止"静默成功"
    let missingCode = '';
    try {
      await consoleTool.execute(contextOf(), { limit: 3 }, invoke());
    } catch (error) {
      missingCode = String((error as { code?: string }).code ?? '');
    }

    const artifact = writeArtifact('TC-PRV-03-A', {
      seqs,
      errorSeqs,
      truncated: payload['truncated'],
      dropped: payload['dropped'],
      missingCode,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-PRV-03-A.artifact.json');

    // 判据前半：每条错误都要有稳定、唯一、递增的引用锚点，否则"一键引用"无对象可指
    expect(seqs, '控制台缓冲必须完整回传').toEqual([1, 2, 3]);
    expect(new Set(seqs).size, 'seq 重复会让引用指向错误条目').toBe(seqs.length);
    expect(errorSeqs, '错误级别不得被压平成 info').toEqual([2, 3]);
    expect(
      missingCode,
      '预览端口缺失必须显式失败（返回空缓冲会被上层当成"页面没有错误"）',
    ).toMatch(/^ASTER-/u);
  });

  it('限流取用不得丢条目标记：截断与丢弃数必须同时可见', async () => {
    const read = await consoleTool.execute(contextOf(previewOf(BUFFER)), { limit: 1 }, invoke());
    const payload = read.result as Record<string, unknown>;
    const entries = payload['entries'] as { seq: number }[];
    writeArtifact('TC-PRV-03-A-limit', {
      count: entries.length,
      truncated: payload['truncated'],
      dropped: payload['dropped'],
    });
    expect(entries, 'limit 必须被宿主侧收敛').toHaveLength(1);
    expect(payload['truncated'], '被截断时必须显式标记').toBe(true);
    expect(payload['dropped'], '丢弃条数必须可见，便于引用时提示"仅显示前 N 条"').toBe(2);
  });
});
