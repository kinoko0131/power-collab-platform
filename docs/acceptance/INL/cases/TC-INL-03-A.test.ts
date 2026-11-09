/**
 * 验收用例 TC-INL-03-A ｜ F-INL-03 多行与跨文件编辑（spec/34 §3.2，INL 模块强制 1 条）
 * 判据：跨文件统一进 diff；任一文件失败不影响已接受文件（哈希核对）
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-INL-03-A/TC-INL-03-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 * 归档来源：docs/acceptance/M1-WKS/2026-11-03-m1-r5/verdict.md、M2-AGT 第五轮（checkpoint 与原子写复核）
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APPLY_PATCH_DESCRIPTOR,
  CheckpointStore,
  applyPatchTool,
  proposePatchTool,
  readTextFile,
  sha256Text,
  type ToolContext,
  type ToolInvocation,
} from '@aster/agent-runtime';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

let workspace = '';
let checkpointRoot = '';
let cleanup = true;
const roots: string[] = [];

beforeAll(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'wks-inl-'));
  checkpointRoot = await mkdtemp(path.join(tmpdir(), 'ckpt-inl-'));
  roots.push(workspace, checkpointRoot);
  await writeFile(path.join(workspace, 'a.ts'), 'export const a = 1;\n', 'utf8');
  await writeFile(path.join(workspace, 'b.ts'), 'export const b = 1;\n', 'utf8');
});

afterAll(async () => {
  if (!cleanup) return;
  for (const dir of roots) await rm(dir, { recursive: true, force: true });
});

function contextOf(): ToolContext {
  return {
    taskId: 'task_inl_03',
    stepId: 'step_01',
    workspaceRoot: workspace,
    checkpoints: new CheckpointStore({ workspaceRoot: workspace, checkpointRoot }),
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
    now: () => 1_700_000_000_000,
  };
}

const EDIT_A = [{ find: 'a = 1', replace: 'a = 2', all: false }];
const EDIT_B = [{ find: 'b = 1', replace: 'b = 2', all: false }];

describe('TC-INL-03-A 跨文件 diff 与单文件失败隔离', () => {
  it('两个文件同批进 diff；b.ts 基线漂移时 a.ts 仍按提案哈希落盘', async () => {
    const context = contextOf();
    // 显式构造完整 ToolInvocation：apply 的落盘判定依赖 invocation.dryRun === false
    const invoke = (callId: string): ToolInvocation => ({
      callId,
      batchId: 'batch_inl_03',
      indexInBatch: 0,
      taskId: 'task_inl_03',
      sessionId: 'sess_inl_03',
      stepId: 'step_01',
      tool: 'fs.apply_patch',
      args: {},
      argsHash: `hash_${callId}`,
      deadlineMs: 5_000,
      traceId: 'trace_inl_03',
      dryRun: false,
    });

    // 1) 两个文件各自 propose：都必须产出 diff 与 checkpoint，进入同一审阅面
    const proposeA = await proposePatchTool.execute(
      context,
      { path: 'a.ts', edits: EDIT_A },
      invoke('call_a'),
    );
    const proposeB = await proposePatchTool.execute(
      context,
      { path: 'b.ts', edits: EDIT_B },
      invoke('call_b'),
    );
    const resultA = proposeA.result as Record<string, unknown>;
    const resultB = proposeB.result as Record<string, unknown>;
    const checkpointA = String(resultA['checkpointId']);
    const checkpointB = String(resultB['checkpointId']);
    const afterShaA = String(resultA['afterSha256']);

    // 2) 外部改动 b.ts（模拟用户/其他工具并发写入）→ b 的 apply 必须被拒
    await writeFile(path.join(workspace, 'b.ts'), 'export const b = 99;\n', 'utf8');

    const appliedA = await applyPatchTool.execute(
      context,
      { path: 'a.ts', edits: EDIT_A, checkpointId: checkpointA },
      invoke('call_apply_a'),
    );
    let bErrorCode = '';
    try {
      await applyPatchTool.execute(
        context,
        {
          path: 'b.ts',
          edits: EDIT_B,
          checkpointId: checkpointB,
          expectedSha256: String(resultB['baselineSha256']),
        },
        invoke('call_apply_b'),
      );
    } catch (error) {
      bErrorCode = String((error as { code?: string }).code ?? '');
    }
    // 第二道闸门：省略 expectedSha256 时，checkpoint 覆盖面必须独立拒绝基线漂移
    let bCheckpointCode = '';
    try {
      await applyPatchTool.execute(
        context,
        { path: 'b.ts', edits: EDIT_B, checkpointId: checkpointB },
        invoke('call_apply_b2'),
      );
    } catch (error) {
      bCheckpointCode = String((error as { code?: string }).code ?? '');
    }

    const diskA = await readTextFile(path.join(workspace, 'a.ts'));
    const diskB = await readTextFile(path.join(workspace, 'b.ts'));
    const artifact = writeArtifact('TC-INL-03-A', {
      diffIdA: resultA['diffId'],
      diffIdB: resultB['diffId'],
      afterShaA,
      diskShaA: sha256Text(diskA.text),
      diskShaB: sha256Text(diskB.text),
      bErrorCode,
      bCheckpointCode,
      checkpointA,
      checkpointB,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-INL-03-A.artifact.json');

    // 跨文件统一进 diff：两次提案都必须产出可审阅的 diff 与独立 diffId
    expect(String(resultA['diff']), 'a.ts 未产出 diff').toContain('a = 2');
    expect(String(resultB['diff']), 'b.ts 未产出 diff').toContain('b = 2');
    expect(resultA['diffId']).not.toBe(resultB['diffId']);
    // 默认必须是预览：未显式 dryRun=false 不允许落盘
    expect(APPLY_PATCH_DESCRIPTOR.concurrency, 'apply 必须全局串行').toBe('exclusive');
    expect(appliedA.result).toMatchObject({ applied: true });
    // 哈希核对：a.ts 落盘内容哈希必须等于提案时的 afterSha256
    expect(sha256Text(diskA.text), 'a.ts 落盘哈希与提案不一致').toBe(afterShaA);
    // 失败隔离：b.ts 被拒且磁盘内容仍是外部改动后的版本（未被覆盖）
    expect(bErrorCode, 'b.ts 基线漂移必须被拒').toBe('ASTER-FS-CHANGED');
    // checkpoint 覆盖面自身必须独立拒绝（不能只依赖调用方传 expectedSha256）
    expect(bCheckpointCode, '省略 expectedSha256 时 checkpoint 覆盖必须仍拒绝').not.toBe('');
    expect(diskB.text, 'b.ts 失败不得改写用户新内容').toBe('export const b = 99;\n');
  });
});
