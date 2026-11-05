/**
 * 键位冲突检测与注册表完整性核对（判据 1、2 的判定面）。
 * 规范依据：spec/22 §6.3 保留键、K-01（冲突不得静默覆盖，须提示冲突对象）、
 * K-02（单键白名单）、K-03（P0 可达命令面板）、K-05（危险命令不绑单键）、
 * K-06（W 形态增量并入同一张表参与扫描）、PRD F-HKY-01（漏报 0）。
 *
 * 为什么检测函数返回"冲突清单"而不是布尔：布尔只能回答"有没有冲突"，
 * 而 K-01 要求 UI 能提示「冲突对象」并给出替换/保留/取消，
 * 因此每条冲突必须自带命令 ID、撞车键位、被占用的既有命令与规则编号。
 *
 * 为什么 blocking 与 requires_confirmation 分两档：保留键、单键越界、危险命令绑单键
 * 是"不允许出现"的形态，给"替换"选项等于允许用户违反 spec/22；
 * 只有"同键位撞车"才是可由用户裁决的冲突。把两者混成一档会让 K-01 的确认框
 * 变成绕过 K-02/K-05 的通道。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { createAppError, type ErrorCode } from '../errors.js';
import type { IpcResult } from '../result.js';
import { CommandIdSchema, findCommand } from './command-registry.js';
import { KeybindingBaseSchema, type Keybinding, keybindingsCollide } from './keybinding-schema.js';
import type { KeybindingPlatform } from './key-chord.js';
import {
  KeybindingPlatformSchema,
  findReservedBinding,
  parseKeyChord,
  resolveChordForPlatform,
  violatesBareKeyRule,
} from './key-chord.js';

/** 非法输入统一按「设置参数不合法」登记，与 settings 层同一口径（键位属于 PG-SETTINGS 配置） */
export const KEYBINDING_INVALID_INPUT_CODE: ErrorCode = 'ASTER-SETTINGS-INVALID';
/** 规则编号直接进冲突条目，验收与工单可逐条回指 spec */
export const KEYBINDING_RULES = {
  conflict: 'K-01',
  bareKey: 'K-02',
  palette: 'K-03',
  reserved: 'spec/22 §6.3',
  danger: 'K-05',
  unknownCommand: 'spec/20 §7.3',
} as const;

export const KEYBINDING_CONFLICT_KINDS = [
  'chord_claimed',
  'registry_duplicate',
  'duplicate_binding',
  'reserved_key',
  'bare_key_not_allowed',
  'danger_bare_key',
  'unknown_command',
] as const;
export const KeybindingConflictKindSchema = z.enum(KEYBINDING_CONFLICT_KINDS);
export type KeybindingConflictKind = z.infer<typeof KeybindingConflictKindSchema>;

export const KEYBINDING_SEVERITIES = ['blocking', 'requires_confirmation'] as const;
export const KeybindingSeveritySchema = z.enum(KEYBINDING_SEVERITIES);
export type KeybindingSeverity = z.infer<typeof KeybindingSeveritySchema>;

/** 需要用户裁决的冲突种类；其余为结构非法，直接拒绝 */
const CONFIRMABLE_KINDS: readonly KeybindingConflictKind[] = [
  'chord_claimed',
  'registry_duplicate',
];

/**
 * 冲突条目 Schema（类型从 Schema 推导，AGENTS §4.2）。
 * `conflictingCommandId` 用 nullable 而不是可选：冲突对象是否存在是判定结论的一部分，
 * 可选字段会让消费方把"没有对手"和"没读到这个字段"混为一谈。
 */
export const KeybindingConflictSchema = z
  .object({
    kind: KeybindingConflictKindSchema,
    severity: KeybindingSeveritySchema,
    rule: z.string().min(1),
    chord: z.string().min(1),
    commandId: CommandIdSchema,
    conflictingCommandId: CommandIdSchema.nullable(),
    bindingIndex: z.number().int().min(0),
    message: z.string().min(1),
  })
  .strict();
export type KeybindingConflict = z.infer<typeof KeybindingConflictSchema>;

const ConflictScanInputSchema = z
  .object({
    bindings: z.array(KeybindingBaseSchema),
    platform: KeybindingPlatformSchema,
    /** 候选键位（用户正在录制的那一条）；缺省表示只做整表扫描 */
    candidate: KeybindingBaseSchema.optional(),
  })
  .strict();
export type ConflictScanInput = z.infer<typeof ConflictScanInputSchema>;

export type ConflictScanReport = {
  readonly platform: KeybindingPlatform;
  readonly scanned: number;
  readonly conflicts: readonly KeybindingConflict[];
  /** 存在可由用户裁决的冲突：UI 必须弹确认框，不得直接写入（K-01） */
  readonly requiresConfirmation: boolean;
  /** 存在不可裁决的非法形态：必须拒绝并保持原配置 */
  readonly blocked: boolean;
};

/** 单条键位的非法形态判定：命令未注册 → K-02 单键 → K-05 危险命令绑单键 → §6.3 保留键 */
function inspectBinding(binding: Keybinding, index: number, platform: KeybindingPlatform) {
  const issues: KeybindingConflict[] = [];
  const resolved = resolveChordForPlatform(binding.chord, platform);
  const command = findCommand(binding.commandId);
  const base = {
    chord: resolved,
    commandId: binding.commandId,
    conflictingCommandId: null,
    bindingIndex: index,
  } as const;
  if (command === undefined) {
    issues.push({
      ...base,
      kind: 'unknown_command',
      severity: 'blocking',
      rule: KEYBINDING_RULES.unknownCommand,
      message: `命令 ${binding.commandId} 未在注册表登记`,
    });
  }
  if (violatesBareKeyRule(binding.chord)) {
    issues.push({
      ...base,
      kind: 'bare_key_not_allowed',
      severity: 'blocking',
      rule: KEYBINDING_RULES.bareKey,
      message: `K-02：${resolved} 属无修饰单键，不在允许清单内`,
    });
  }
  // K-05 的约束对象是"危险命令 × 无修饰单键"；带修饰键的组合不违规
  // （否则回滚/清空记忆一类永远无法被绑定，K-05 会被实现成"禁止绑定"这种超出规范的收紧）
  if (command?.danger === true && parseKeyChord(binding.chord)?.modifiers.length === 0) {
    issues.push({
      ...base,
      kind: 'danger_bare_key',
      severity: 'blocking',
      rule: KEYBINDING_RULES.danger,
      message: `K-05：危险命令 ${binding.commandId} 不得绑定单键 ${resolved}`,
    });
  }
  const reserved = findReservedBinding(binding.chord, platform);
  if (reserved !== undefined) {
    issues.push({
      ...base,
      kind: 'reserved_key',
      severity: 'blocking',
      rule: KEYBINDING_RULES.reserved,
      message: `${resolved} 为保留键（${reserved.reason}）`,
    });
  }
  return issues;
}

/** 完全重复的条目（同命令同键同上下文）：导出表会出现两行一样的记录，K-04 要求唯一 */
function findExactDuplicates(effective: readonly Keybinding[]): KeybindingConflict[] {
  const seen = new Map<string, number>();
  const issues: KeybindingConflict[] = [];
  effective.forEach((binding, index) => {
    const key = `${binding.commandId}|${binding.chord}|${binding.scope}`;
    const previous = seen.get(key);
    if (previous === undefined) {
      seen.set(key, index);
      return;
    }
    issues.push({
      kind: 'duplicate_binding',
      severity: 'blocking',
      rule: KEYBINDING_RULES.conflict,
      chord: binding.chord,
      commandId: binding.commandId,
      conflictingCommandId: binding.commandId,
      bindingIndex: index,
      message: `与第 ${previous} 行完全重复（同命令同键同上下文）`,
    });
  });
  return issues;
}

/**
 * 撞车扫描：按表内顺序两两比对，后出现的行不得覆盖先出现的行，
 * 而是各产出一条 requires_confirmation 冲突（这正是"待确认"状态的数据来源）。
 */
function findCollisions(
  effective: readonly Keybinding[],
  platform: KeybindingPlatform,
  injectedIndex: number | null,
): KeybindingConflict[] {
  const issues: KeybindingConflict[] = [];
  effective.forEach((challenger, challengerIndex) => {
    effective.slice(0, challengerIndex).forEach((incumbent, incumbentIndex) => {
      if (!keybindingsCollide(incumbent, challenger, platform)) return;
      issues.push({
        // 候选（新录制）撞车 = chord_claimed；表内两条既有键位互撞 = 注册表自身重复登记
        kind: challengerIndex === injectedIndex ? 'chord_claimed' : 'registry_duplicate',
        severity: 'requires_confirmation',
        rule: KEYBINDING_RULES.conflict,
        chord: resolveChordForPlatform(challenger.chord, platform),
        commandId: challenger.commandId,
        // 冲突对象：被威胁的既有命令，K-01 要求把它显示给用户
        conflictingCommandId: incumbent.commandId,
        bindingIndex: incumbentIndex,
        message: `${challenger.commandId} 与 ${incumbent.commandId} 争用同一键位（上下文 ${challenger.scope}/${incumbent.scope}）`,
      });
    });
  });
  return issues;
}

/**
 * 键位冲突检测（判据 2 的观察面）。
 * 输入按 unknown 收口再走 Schema：本函数会被渲染层直接调用，参数来自用户编辑的配置。
 */
export function detectKeybindingConflicts(
  input: unknown,
  traceId: string,
): IpcResult<ConflictScanReport> {
  const parsed = ConflictScanInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: createAppError(KEYBINDING_INVALID_INPUT_CODE, traceId, {
        reason: 'conflict_scan_input_invalid',
        detail: parsed.error.issues[0]?.message ?? 'unparsable input',
      }),
    };
  }
  const { platform, candidate } = parsed.data;
  // 候选键位追加到表尾：扫描时它就是"后来者"，任何撞车都只会判成待确认，不会被写入
  const effective: Keybinding[] = [...parsed.data.bindings];
  if (candidate !== undefined) effective.push(candidate);

  const conflicts: KeybindingConflict[] = [];
  effective.forEach((binding, index) =>
    conflicts.push(...inspectBinding(binding, index, platform)),
  );
  conflicts.push(...findExactDuplicates(effective));
  conflicts.push(
    ...findCollisions(effective, platform, candidate === undefined ? null : effective.length - 1),
  );

  return {
    ok: true,
    traceId,
    value: {
      platform,
      scanned: effective.length,
      conflicts,
      requiresConfirmation: conflicts.some((conflict) => CONFIRMABLE_KINDS.includes(conflict.kind)),
      blocked: conflicts.some((conflict) => conflict.severity === 'blocking'),
    },
  };
}

/** 冲突指纹：候选 + 全部待确认对手的规范化串。提案与裁决必须同一指纹，否则视为陈旧 */
export function keybindingConflictFingerprint(report: ConflictScanReport): string {
  const parts = report.conflicts
    .map(
      (conflict) =>
        `${conflict.kind}:${conflict.chord}:${conflict.commandId}>${conflict.conflictingCommandId}`,
    )
    .sort();
  return `${report.platform}|${parts.join(';')}`;
}
