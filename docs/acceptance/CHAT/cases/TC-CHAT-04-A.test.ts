/**
 * 验收用例 TC-CHAT-04-A ｜ F-CHAT-04 代码块操作（spec/34 §2.3，CHAT 模块强制 1 条候选中数据完整性最高的一条）
 * 判据：应用前展示 diff 且回退点已存在；回退点缺失时 apply 被拒绝
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-CHAT-04-A/TC-CHAT-04-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 *
 * 覆盖说明：spec/34 的自动化位置写在 `test/e2e/chat-diff`（G3，真实渲染层点击）。
 * 渲染层「一键应用」按钮只是 fs.apply_patch 的转发面，本用例把判据落在其唯一可机器判定的
 * 内核链路上：提案必须产出 diff 与 checkpoint（回退点先于应用存在）；缺失/伪造 checkpointId
 * 时 apply 必须拒绝且磁盘哈希不变。按钮文案与点击路径属 GUI 判据，不在本用例覆盖内，
 * 如需完整闭环由验收方另行登记欠账，不允许此处写成人眼可验的假绿断言。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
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
const ORIGINAL = 'export const chatAnswer = "v1";\n';
const EDITS = [{ find: 'chatAnswer = "v1"', replace: 'chatAnswer = "v2"', all: false }];

beforeAll(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'wks-chat-'));
  checkpointRoot = await mkdtemp(path.join(tmpdir(), 'ckpt-chat-'));
  roots.push(workspace, checkpointRoot);
  await writeFile(path.join(workspace, 'answer.ts'), ORIGINAL, 'utf8');
});

afterAll(async () => {
  if (!cleanup) return;
  for (const dir of roots) await rm(dir, { recursive: true, force: true });
});

function contextOf(): ToolContext {
  return {
    taskId: 'task_chat_04',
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

const invoke = (callId: string): ToolInvocation => ({
  callId,
  batchId: 'batch_chat_04',
  indexInBatch: 0,
  taskId: 'task_chat_04',
  sessionId: 'sess_chat_04',
  stepId: 'step_01',
  tool: 'fs.apply_patch',
  args: {},
  argsHash: `hash_${callId}`,
  deadlineMs: 5_000,
  traceId: 'trace_chat_04',
  dryRun: false,
});

describe('TC-CHAT-04-A 应用前置回退点与缺失拒绝', () => {
  it('回退点缺失或伪造时 apply 拒绝且磁盘不变；合法链路按提案哈希落盘', async () => {
    const context = contextOf();
    const baseline = await readTextFile(path.join(workspace, 'answer.ts'));
    const baselineSha = sha256Text(baseline.text);

    // 判据前半：提案（应用前展示面）必须同时产出 diff 与回退点，且此刻磁盘仍是基线
    const proposed = await proposePatchTool.execute(
      context,
      { path: 'answer.ts', edits: EDITS },
      invoke('call_propose'),
    );
    const proposal = proposed.result as Record<string, unknown>;

    // 反例 1：完全省略 checkpointId —— 「永不直落盘」红线的直接违反路径，必须被拒
    let missingCode = '';
    try {
      await applyPatchTool.execute(context, { path: 'answer.ts', edits: EDITS }, invoke('call_no_ckpt'));
    } catch (error) {
      missingCode = String((error as { code?: string }).code ?? '');
    }
    // 反例 2：伪造 checkpointId —— 回退点必须真实存在且覆盖本任务
    let forgedCode = '';
    try {
      await applyPatchTool.execute(
        context,
        { path: 'answer.ts', edits: EDITS, checkpointId: 'ckpt-not-exist' },
        invoke('call_forged'),
      );
    } catch (error) {
      forgedCode = String((error as { code?: string }).code ?? '');
    }
    const afterRejects = await readTextFile(path.join(workspace, 'answer.ts'));

    // 正例：携带提案返回的合法回退点，apply 才允许落盘，且内容等于提案声明的 afterSha256
    const applied = await applyPatchTool.execute(
      context,
      { path: 'answer.ts', edits: EDITS, checkpointId: String(proposal['checkpointId']) },
      invoke('call_apply'),
    );
    const finalFile = await readTextFile(path.join(workspace, 'answer.ts'));

    const artifact = writeArtifact('TC-CHAT-04-A', {
      baselineSha,
      missingCode,
      forgedCode,
      rejectedDiskSha: sha256Text(afterRejects.text),
      appliedFlag: (applied.result as Record<string, unknown>)['applied'],
      finalDiskSha: sha256Text(finalFile.text),
      proposalAfterSha: proposal['afterSha256'],
      checkpointId: proposal['checkpointId'],
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-CHAT-04-A.artifact.json');

    expect(String(proposal['diff']), '应用前必须展示 diff').toContain('chatAnswer = "v2"');
    expect(String(proposal['checkpointId']), '回退点必须先于应用存在').not.toBe('undefined');
    expect(missingCode, '省略 checkpointId 的 apply 必须被拒').toBe('ASTER-CKPT-NOT-FOUND');
    expect(forgedCode, '伪造 checkpointId 的 apply 必须被拒').not.toBe('');
    expect(sha256Text(afterRejects.text), '两次拒绝后磁盘必须仍是基线（写操作永不直落盘）').toBe(baselineSha);
    expect(applied.result).toMatchObject({ applied: true });
    expect(sha256Text(finalFile.text), '落盘哈希必须等于提案 afterSha256').toBe(
      String(proposal['afterSha256']),
    );
  });
});
