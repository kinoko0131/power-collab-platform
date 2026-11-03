/**
 * 文本编辑引擎：propose_patch 与 apply_patch 共用同一套确定性编辑规则。
 * 规则：find 必须命中；默认要求唯一命中（避免误改），all=true 时全量替换。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { AgentRuntimeError } from '../errors.js';
import { readOptionalBoolean, readString } from '../fs/paths.js';

export interface Edit {
  readonly find: string;
  readonly replace: string;
  readonly all: boolean;
}

export interface EditOutcome {
  readonly after: string;
  readonly diff: string;
  readonly changedLines: number;
}

export function parseEdits(value: unknown): readonly Edit[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'edits_invalid' });
  }
  return value.map((raw, index) => {
    if (raw === null || typeof raw !== 'object') {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'edit_invalid', index });
    }
    const record = raw as Record<string, unknown>;
    const find = readString(record, 'find');
    const replace = record['replace'];
    if (typeof replace !== 'string') {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'replace_invalid', index });
    }
    return { find, replace, all: readOptionalBoolean(record, 'all') === true };
  });
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) {
    return 0;
  }
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** 纯函数编辑：失败抛 ASTER-FS-PATCH-CONFLICT，绝不静默跳过 */
export function applyEdits(baseline: string, edits: readonly Edit[]): EditOutcome {
  let after = baseline;
  const hunks: string[] = [];
  let changedLines = 0;
  edits.forEach((edit, index) => {
    const occurrences = countOccurrences(after, edit.find);
    if (occurrences === 0) {
      throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', {
        reason: 'find_not_found',
        edit: index,
      });
    }
    if (occurrences > 1 && !edit.all) {
      throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', {
        reason: 'find_not_unique',
        edit: index,
        occurrences,
      });
    }
    after = edit.all
      ? after.split(edit.find).join(edit.replace)
      : after.replace(edit.find, edit.replace);
    changedLines += edit.find.split('\n').length + edit.replace.split('\n').length;
    hunks.push(
      `@@ edit ${index + 1} @@\n- ${edit.find.split('\n').join('\n- ')}\n+ ${edit.replace
        .split('\n')
        .join('\n+ ')}`,
    );
  });
  return { after, diff: hunks.join('\n'), changedLines };
}

export function diffRefOf(path: string, baselineSha256: string, afterSha256: string): string {
  return `diff:${createHash('sha256').update(`${path}\u0000${baselineSha256}\u0000${afterSha256}`).digest('hex').slice(0, 24)}`;
}

/** 以行展示差异（仅用于 UI 预览，不做 apply 的判据） */
export function lineSummary(baseline: string, after: string): { added: number; removed: number } {
  const beforeLines = baseline.split('\n');
  const afterLines = after.split('\n');
  const counts = new Map<string, number>();
  for (const line of beforeLines) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  let added = 0;
  for (const line of afterLines) {
    const remaining = counts.get(line) ?? 0;
    if (remaining > 0) {
      counts.set(line, remaining - 1);
    } else {
      added += 1;
    }
  }
  let removed = 0;
  for (const remaining of counts.values()) {
    removed += remaining;
  }
  return { added, removed };
}

/** 参数读取器用于 path 等必填字符串 */
export { readString };
