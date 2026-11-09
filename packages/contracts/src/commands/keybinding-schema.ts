/**
 * 键位条目与用户配置的契约结构：spec/22 §6.2（上下文生效域）、K-06、PRD F-HKY-03。
 *
 * 为什么键位条目必须带 `scope`（生效上下文）：spec/22 §6.2 的「聚焦输入框 `Cmd+K`」写明
 * 「与删除行冲突（编辑器内）→ 仅在面板上下文生效」，即同一条物理键位在两个互不重叠的上下文
 * 里允许并存。没有 scope 这一维，冲突检测只能把它们判成互斥并强制用户二选一（误报）；
 * 有了 scope，重叠判定就必须是显式的、可核对的关系。
 *
 * 为什么配置带 format/version 字面量：导出物是跨版本回读的用户文件，
 * 没有显式版本就无法区分「旧格式」与「被手改坏的格式」，fail-closed 也无从判定。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import {
  ChordSchema,
  KeybindingPlatformSchema,
  parseKeyChord,
  resolveChordForPlatform,
  type KeybindingPlatform,
} from './key-chord.js';
import { CommandIdSchema } from './command-registry.js';

/** 键位来源：内置默认、用户自定义、插件/技能提供（F-HKY-03 要求三类一起参与冲突检测） */
export const KEYBINDING_SOURCES = ['default', 'user', 'plugin'] as const;
export const KeybindingSourceSchema = z.enum(KEYBINDING_SOURCES);
export type KeybindingSource = z.infer<typeof KeybindingSourceSchema>;

/**
 * 生效上下文闭集。取值直接对应 spec/22 的表格批注与 §7 焦点规则：
 * `global` 与任意上下文重叠（同键位即冲突），其余仅在相同时重叠。
 */
export const KEYBINDING_SCOPES = [
  'global',
  'chatPanel',
  'composer',
  'editor',
  'diffView',
  'terminal',
  'commandPalette',
  'workMode',
  'approvalCard',
] as const;
export const KeybindingScopeSchema = z.enum(KEYBINDING_SCOPES);
export type KeybindingScope = z.infer<typeof KeybindingScopeSchema>;

const KeybindingShapeSchema = z
  .object({
    commandId: CommandIdSchema,
    /** 规范化键位字面量（`mod` 为平台主修饰键别名），见 key-chord.ts */
    chord: ChordSchema,
    scope: KeybindingScopeSchema,
    source: KeybindingSourceSchema,
  })
  // 导出物是用户可手改的文件，未知字段必须拒绝而不是忽略
  .strict();
/** 不含语义守卫的结构基座：注册表要在其上追加出处字段，故单独导出 */
export const KeybindingBaseSchema = KeybindingShapeSchema;

export const KeybindingSchema = KeybindingShapeSchema.superRefine((binding, ctx) => {
  const parsed = parseKeyChord(binding.chord);
  // parseKeyChord 返回 null 的形态已被 ChordSchema 拒绝；此处只为收敛类型，不新增判定
  if (parsed === null) return;
  // 审批卡内只允许 Tab 导航 + Enter 确认（K-07），任何其他键都属越界声明
  if (binding.scope === 'approvalCard') {
    const bareAllowed = ['tab', 'enter'].includes(parsed.baseKey) && parsed.modifiers.length === 0;
    if (!bareAllowed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `K-07：审批卡上下文只允许无修饰的 Tab/Enter，当前为 ${binding.chord}`,
        path: ['scope'],
      });
    }
  }
});
export type Keybinding = z.infer<typeof KeybindingSchema>;

/**
 * 用户键位配置的可导出形态（判据 3）。
 * `.strict()` 是 fail-closed 的核心：手改/夹带未知字段的文件必须整体拒绝，
 * 不能"认识的字段照用、不认识的字段忽略"——那等于把导入当作静默覆盖的通道。
 */
export const KEYBINDING_CONFIG_FORMAT = 'powercollab.keybindings';
export const KEYBINDING_CONFIG_VERSION = 1;

export const KeybindingConfigSchema = z
  .object({
    format: z.literal(KEYBINDING_CONFIG_FORMAT),
    version: z.literal(KEYBINDING_CONFIG_VERSION),
    platform: KeybindingPlatformSchema,
    bindings: z.array(KeybindingSchema),
  })
  // 导出物是用户可手改的文件：未知字段、错版本都必须整体拒绝（判据 3 的 fail-closed 前提）
  .strict();
export type KeybindingConfig = z.infer<typeof KeybindingConfigSchema>;

/**
 * 上下文重叠判定：`global` 与一切重叠；同一上下文重叠；不同具名上下文互不重叠。
 * 冲突检测、提案指纹、应用前的重算必须共用这一函数，否则三处口径会漂移出静默覆盖。
 */
export function keybindingScopesOverlap(left: KeybindingScope, right: KeybindingScope): boolean {
  return left === 'global' || right === 'global' || left === right;
}

/** 同一平台实际键位是否撞车（含上下文重叠）：冲突的最小可判定单元 */
export function keybindingsCollide(
  left: Keybinding,
  right: Keybinding,
  platform: KeybindingPlatform,
): boolean {
  if (left.commandId === right.commandId) return false;
  if (!keybindingScopesOverlap(left.scope, right.scope)) return false;
  return (
    resolveChordForPlatform(left.chord, platform) === resolveChordForPlatform(right.chord, platform)
  );
}
