/**
 * diff 构造与 hunk 应用（任务路径与模型提议路径共用）。
 *
 * 单一事实源：
 * - 任务路径 buildProposal 与模型 registry 都由 baseline/after 算出同一份 hunk；
 * - 落盘只走 applyHunks，`rejected` 的 hunk 不参与输出，基线对应区间原样保留。
 *
 * 作者：Sam（@sam）
 */
import type { DiffProposal } from '@aster/contracts';
import { AgentRuntimeError } from '@aster/agent-runtime';

/** unified diff 的上下文行数（与 git 默认一致） */
const HUNK_CONTEXT_LINES = 3;
/** 中间段 LCS 的规模上限：超过即降级为整段替换，避免大文件占用 O(n×m) 内存 */
const LCS_CELL_LIMIT = 4_000_000;

type LineOp = {
  readonly kind: 'context' | 'add' | 'del';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
};

/** LCS 长度表：只服务最小行差异，行数乘积受 LCS_CELL_LIMIT 约束 */
function lcsTable(oldMid: readonly string[], newMid: readonly string[]): Uint32Array {
  const width = newMid.length + 1;
  const table = new Uint32Array((oldMid.length + 1) * width);
  for (let i = oldMid.length - 1; i >= 0; i -= 1) {
    for (let j = newMid.length - 1; j >= 0; j -= 1) {
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + j + 1] ?? 0;
      table[i * width + j] =
        oldMid[i] === newMid[j] ? (table[(i + 1) * width + j + 1] ?? 0) + 1 : Math.max(down, right);
    }
  }
  return table;
}

/**
 * 行级最小差异：先裁公共前后缀，再对中间段做 LCS。
 * 只改一行时输出 1 删 1 加，不再整文件全删全加。
 */
function minimalLineOps(baseline: readonly string[], content: readonly string[]): LineOp[] {
  let prefix = 0;
  while (
    prefix < baseline.length &&
    prefix < content.length &&
    baseline[prefix] === content[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < baseline.length - prefix &&
    suffix < content.length - prefix &&
    baseline[baseline.length - 1 - suffix] === content[content.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const ops: LineOp[] = [];
  for (let index = 0; index < prefix; index += 1) {
    ops.push({ kind: 'context', oldLine: index, newLine: index, text: baseline[index] ?? '' });
  }
  const oldMid = baseline.slice(prefix, baseline.length - suffix);
  const newMid = content.slice(prefix, content.length - suffix);
  const table = oldMid.length * newMid.length <= LCS_CELL_LIMIT ? lcsTable(oldMid, newMid) : null;
  if (table === null) {
    oldMid.forEach((text, index) =>
      ops.push({ kind: 'del', oldLine: prefix + index, newLine: null, text }),
    );
    newMid.forEach((text, index) =>
      ops.push({ kind: 'add', oldLine: null, newLine: prefix + index, text }),
    );
  } else {
    const width = newMid.length + 1;
    let i = 0;
    let j = 0;
    while (i < oldMid.length || j < newMid.length) {
      if (i < oldMid.length && j < newMid.length && oldMid[i] === newMid[j]) {
        ops.push({
          kind: 'context',
          oldLine: prefix + i,
          newLine: prefix + j,
          text: oldMid[i] ?? '',
        });
        i += 1;
        j += 1;
        continue;
      }
      // 平分时优先删除，保持 "- 在 + 前" 的常规 unified 顺序
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + j + 1] ?? 0;
      if (j >= newMid.length || (i < oldMid.length && down >= right)) {
        ops.push({ kind: 'del', oldLine: prefix + i, newLine: null, text: oldMid[i] ?? '' });
        i += 1;
      } else {
        ops.push({ kind: 'add', oldLine: null, newLine: prefix + j, text: newMid[j] ?? '' });
        j += 1;
      }
    }
  }
  for (let index = 0; index < suffix; index += 1) {
    const oldIndex = baseline.length - suffix + index;
    const newIndex = content.length - suffix + index;
    ops.push({
      kind: 'context',
      oldLine: oldIndex,
      newLine: newIndex,
      text: baseline[oldIndex] ?? '',
    });
  }
  return ops;
}

/**
 * 把行操作按 3 行上下文切成标准 unified hunk（改动块间距 ≤6 行时合并）。
 *
 * `fileIndex` 必须参与 hunkId：多文件提案共用同一个 diffId，若 id 只含文件内序号，
 * 不同文件的同序号 hunk 会撞成同一个 id，用户按文件接受/拒绝时会串写到别的文件。
 */
export function hunksOf(
  ops: readonly LineOp[],
  diffId: string,
  fileIndex = 0,
): DiffProposal['files'][number]['hunks'] {
  const changed = ops.flatMap((op, index) => (op.kind === 'context' ? [] : [index]));
  if (changed.length === 0) return [];
  const ranges: { start: number; end: number }[] = [];
  for (const index of changed) {
    const last = ranges.at(-1);
    if (last !== undefined && index - last.end - 1 <= HUNK_CONTEXT_LINES * 2) {
      last.end = index;
    } else {
      ranges.push({ start: index, end: index });
    }
  }
  return ranges.map((range, hunkIndex) => {
    const from = Math.max(0, range.start - HUNK_CONTEXT_LINES);
    const to = Math.min(ops.length - 1, range.end + HUNK_CONTEXT_LINES);
    const lines = ops.slice(from, to + 1);
    let oldCount = 0;
    let newCount = 0;
    for (const line of lines) {
      if (line.kind !== 'add') oldCount += 1;
      if (line.kind !== 'del') newCount += 1;
    }
    const oldBefore = ops.slice(0, from).filter((line) => line.kind !== 'add').length;
    const newBefore = ops.slice(0, from).filter((line) => line.kind !== 'del').length;
    return {
      // 形如 hunk_<diffId>_<文件序号>_<文件内序号>，跨文件全局唯一
      hunkId: `hunk_${diffId}_${fileIndex}_${hunkIndex + 1}`,
      // 计数为 0 时标准写法是 "起点=已消费行数"，不能加 1
      header: `@@ -${oldCount === 0 ? oldBefore : oldBefore + 1},${oldCount} +${
        newCount === 0 ? newBefore : newBefore + 1
      },${newCount} @@`,
      lines: [...lines],
      decision: 'pending' as const,
    };
  });
}

/** 由基线/新内容构造一份真实的最小 hunk diff（before/after 仍保留全文） */
export function buildProposal(input: {
  readonly diffId: string;
  readonly taskId: string;
  readonly checkpointId: string;
  readonly target: string;
  readonly baseline: string;
  readonly baselineSha256: string | null;
  readonly content: string;
  readonly at: number;
  /** 多文件提案里的文件序号：参与 hunkId，默认 0（单文件任务路径） */
  readonly fileIndex?: number;
}): DiffProposal {
  const oldLines = input.baseline === '' ? [] : input.baseline.split('\n');
  const newLines = input.content === '' ? [] : input.content.split('\n');
  const ops = minimalLineOps(oldLines, newLines);
  const additions = ops.filter((line) => line.kind === 'add').length;
  const deletions = ops.filter((line) => line.kind === 'del').length;
  return {
    diffId: input.diffId,
    taskId: input.taskId,
    checkpointId: input.checkpointId,
    createdAt: input.at,
    files: [
      {
        path: input.target,
        status: input.baselineSha256 === null ? 'added' : 'modified',
        additions,
        deletions,
        binary: false,
        hunks: hunksOf(ops, input.diffId, input.fileIndex ?? 0),
      },
    ],
  };
}

/**
 * 按决策筛选 hunk：只有 `rejected` 会被跳过，`pending` 视为「随整体应用一起接受」。
 * 显式接受/拒绝是用户审阅语义，未知 hunk 不在这里兜底，调用方负责合并。
 */
export function acceptedHunks(
  hunks: DiffProposal['files'][number]['hunks'],
): DiffProposal['files'][number]['hunks'] {
  return hunks.filter((hunk) => hunk.decision !== 'rejected');
}

/**
 * 应用 diff hunk 到基线文本。
 * hunk 行按 oldLine 坐标定位；context/del 必须与基线逐行一致，否则判冲突，
 * 不允许“尽力而为”地写出半对的内容。
 * 被拒绝的 hunk 直接跳过：基线对应区间会由后续 slice 原样带回，从而保证“只写已接受的 hunk”。
 */
export function applyHunks(
  baseline: string,
  hunks: DiffProposal['files'][number]['hunks'],
): string {
  const source = baseline === '' ? [] : baseline.split('\n');
  let cursor = 0;
  const output: string[] = [];
  for (const hunk of hunks) {
    if (hunk.decision === 'rejected') continue;
    const first = hunk.lines.find((line) => line.oldLine !== null);
    const start = first?.oldLine ?? cursor;
    if (start < cursor || start > source.length) {
      throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { reason: 'hunk_start' });
    }
    output.push(...source.slice(cursor, start));
    cursor = start;
    for (const line of hunk.lines) {
      if (line.kind === 'context') {
        if (source[cursor] !== line.text) {
          throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { reason: 'hunk_context' });
        }
        output.push(line.text);
        cursor += 1;
      } else if (line.kind === 'del') {
        if (source[cursor] !== line.text) {
          throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { reason: 'hunk_delete' });
        }
        cursor += 1;
      } else {
        output.push(line.text);
      }
    }
  }
  output.push(...source.slice(cursor));
  return output.join('\n');
}
