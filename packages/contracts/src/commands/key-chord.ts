/**
 * 键位（chord）语法、平台解析与保留键表：spec/22 §6.1–§6.3、规则 K-02 / K-05。
 *
 * 为什么引入平台无关主修饰键别名 `mod`：spec/22 §6.1 与 §6.2 的 macOS / Windows 两列在
 * 30 余行里只差 `Cmd` ↔ `Ctrl`，拆成两份表就是「手写第二份」（K-04 明令禁止），
 * 两份表一旦漂移，冲突检测的输入就不再是注册表本身。因此默认键位只写一份，
 * 按平台解析出实际键位后再参与冲突扫描。
 * 两列完全相同的行（`Ctrl+Y`、`Ctrl+`` 、`Tab`）直接写死具体修饰键，不做别名。
 *
 * 为什么基础键用运行词表而不是 Zod 字面量枚举：词表 74 项（字母/数字/F1–F12/具名键），
 * 摊成 union 类型会让所有下游签名退化成巨大联合，约束力并不比「同一集合的运行时校验」更强；
 * 唯一事实源仍是本文件的 BASE_KEY_TOKENS，Schema 与判定函数共用它，不存在第二份词表。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

export const KEYBINDING_PLATFORMS = ['darwin', 'win32'] as const;
export const KeybindingPlatformSchema = z.enum(KEYBINDING_PLATFORMS);
export type KeybindingPlatform = z.infer<typeof KeybindingPlatformSchema>;

/** `cmd` / `ctrl` 允许写死（两平台同键的行）；`mod` 只在按平台解析时展开 */
export const CHORD_MODIFIERS = ['mod', 'cmd', 'ctrl', 'alt', 'shift'] as const;
export const ChordModifierSchema = z.enum(CHORD_MODIFIERS);
export type ChordModifier = z.infer<typeof ChordModifierSchema>;

/** 规范化输出顺序：同一组合只有一种合法字面量，序列化才可复现（判据 3 的稳定性前提） */
const MODIFIER_ORDER: readonly ChordModifier[] = ['mod', 'ctrl', 'alt', 'cmd', 'shift'];

const LETTER_KEYS = [
  'a',
  'b',
  'c',
  'd',
  'e',
  'f',
  'g',
  'h',
  'i',
  'j',
  'k',
  'l',
  'm',
  'n',
  'o',
  'p',
  'q',
  'r',
  's',
  't',
  'u',
  'v',
  'w',
  'x',
  'y',
  'z',
] as const;
const DIGIT_KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const FUNCTION_KEYS = [
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
] as const;
/** 具名键：spec/22 表格里出现的 `Tab`/`Esc`/`Enter`/`Backspace`/`→`/`/`/`.`/`` ` `` 等 */
const NAMED_KEYS = [
  'tab',
  'esc',
  'enter',
  'backspace',
  'delete',
  'insert',
  'space',
  'arrowup',
  'arrowdown',
  'arrowleft',
  'arrowright',
  'home',
  'end',
  'pageup',
  'pagedown',
  'backtick',
  'slash',
  'period',
  'comma',
  'minus',
  'equal',
  'semicolon',
  'quote',
  'bracketleft',
  'bracketright',
  'backslash',
] as const;

export const BASE_KEY_TOKENS: readonly string[] = [
  ...LETTER_KEYS,
  ...DIGIT_KEYS,
  ...FUNCTION_KEYS,
  ...NAMED_KEYS,
];

/**
 * K-02：单键（无修饰）只允许 `Tab`、`Esc`、`Enter`、`F1–F4`。
 * 该集合同时是「补全接受/关闭」「审批卡导航」等无修饰键的唯一合法来源。
 */
export const BARE_KEY_ALLOWLIST: readonly string[] = [
  'tab',
  'esc',
  'enter',
  'f1',
  'f2',
  'f3',
  'f4',
];

const MODIFIER_TOKENS = new Set<string>(CHORD_MODIFIERS);
const BASE_KEY_TOKENS_SET = new Set<string>(BASE_KEY_TOKENS);

export type ParsedChord = {
  readonly modifiers: readonly ChordModifier[];
  readonly baseKey: string;
};

/**
 * 解析并规范化键位字面量：`Shift+Ctrl+A`、`ctrl+a+shift` 之类都会归一到唯一形态。
 * 返回 null 表示字面量非法（未知修饰键、未知基础键、重复修饰键、多于一个基础键）。
 * 非法组合在 PRD F-HKY-03 的「状态/异常」里是必须可判定的输入，不能静默通过。
 */
export function parseKeyChord(literal: string): ParsedChord | null {
  const parts = literal
    .toLowerCase()
    .split('+')
    .map((part) => part.trim());
  // 空片段（`mod++p`、首尾裸 `+`）是残缺输入而不是可忽略的空白：静默丢弃会让两种字面量
  // 悄悄归一到同一键位，与「非法组合必须可判定」（PRD F-HKY-03 状态/异常）相反 → 直接拒绝
  if (parts.length === 0 || parts.some((part) => part.length === 0)) return null;
  const baseKey = parts[parts.length - 1] as string;
  if (!BASE_KEY_TOKENS_SET.has(baseKey)) return null;
  const tokens = parts.slice(0, parts.length - 1);
  if (tokens.some((token) => !MODIFIER_TOKENS.has(token))) return null;
  const unique = new Set(tokens);
  if (unique.size !== tokens.length) return null;
  // `mod` 与 `cmd`/`ctrl` 同时出现是自相矛盾的写法（别名已包含平台主修饰键语义）
  if (unique.has('mod') && (unique.has('cmd') || unique.has('ctrl'))) return null;
  const modifiers = MODIFIER_ORDER.filter((modifier) => unique.has(modifier));
  return { modifiers, baseKey };
}

/** 规范化字面量；非法返回 null，供「先校验再入库」的边界统一使用 */
export function normalizeKeyChord(literal: string): string | null {
  const parsed = parseKeyChord(literal);
  if (parsed === null) return null;
  return [...parsed.modifiers, parsed.baseKey].join('+');
}

/** K-02 判定：是否是无修饰键的单键 */
export function isBareKeyChord(literal: string): boolean {
  const parsed = parseKeyChord(literal);
  return parsed !== null && parsed.modifiers.length === 0;
}

/**
 * 按平台解析实际键位：`mod` → macOS `cmd` / Windows-Linux `ctrl`。
 * 冲突比较一律使用解析后的形态，否则 `mod+u` 与 `cmd+u` 会被误判成两条不同键位（漏报）。
 */
export function resolveChordForPlatform(literal: string, platform: KeybindingPlatform): string {
  const parsed = parseKeyChord(literal);
  if (parsed === null) return literal.trim().toLowerCase();
  const modifiers: ChordModifier[] = parsed.modifiers.map((modifier) =>
    modifier === 'mod' ? (platform === 'darwin' ? 'cmd' : 'ctrl') : modifier,
  );
  return [...MODIFIER_ORDER.filter((order) => modifiers.includes(order)), parsed.baseKey].join('+');
}

const MODIFIER_DISPLAY: Record<string, string> = {
  mod: 'Mod',
  cmd: 'Cmd',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
};

const BASE_KEY_DISPLAY: Record<string, string> = {
  tab: 'Tab',
  esc: 'Esc',
  enter: 'Enter',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  backtick: '`',
  slash: '/',
  period: '.',
  comma: ',',
  minus: '-',
  equal: '=',
  space: 'Space',
};

/** 速查表展示形态（spec/22 表格口径）：唯一来源仍是注册表，K-04 禁止另写一份 */
export function displayChord(literal: string, platform: KeybindingPlatform): string {
  const resolved = resolveChordForPlatform(literal, platform);
  const parsed = parseKeyChord(resolved);
  if (parsed === null) return resolved;
  const modifiers = parsed.modifiers.map((modifier) => {
    const label = MODIFIER_DISPLAY[modifier] ?? modifier;
    // spec/22 在 macOS 列写 `Option`，与 `Alt` 同义，按平台还原可读形态
    return platform === 'darwin' && modifier === 'alt' ? 'Option' : label;
  });
  const base = parsed.baseKey;
  // 单字符键按 spec/22 写法大写（`Cmd+P`），具名键走展示表（`Esc`/`→`/`` ` ``）
  const display = BASE_KEY_DISPLAY[base] ?? base.toUpperCase();
  return [...modifiers, display].join('+');
}

/** 保留键归属：系统 / 调试 / 编辑器通用 / 输入法 */
export const RESERVED_KEY_OWNERS = ['system', 'debug', 'editor', 'ime'] as const;
export const ReservedKeyOwnerSchema = z.enum(RESERVED_KEY_OWNERS);
export type ReservedKeyOwner = z.infer<typeof ReservedKeyOwnerSchema>;

export type ReservedKeyRule = {
  readonly chord: string;
  readonly owner: ReservedKeyOwner;
  readonly platforms: readonly KeybindingPlatform[];
  readonly reason: string;
};

const ALL_PLATFORMS: readonly KeybindingPlatform[] = ['darwin', 'win32'];
const DARWIN_ONLY: readonly KeybindingPlatform[] = ['darwin'];

/**
 * spec/22 §6.3 保留与禁止占用表。逐行照录，不额外扩张：
 * 扩张会把 VS Code 底座的既有键位判成非法，反而制造误报（F-HKY-01 要求召回 100%）。
 */
export const RESERVED_KEYBINDINGS: readonly ReservedKeyRule[] = [
  { chord: 'cmd+q', owner: 'system', platforms: DARWIN_ONLY, reason: '系统：退出应用' },
  { chord: 'cmd+w', owner: 'system', platforms: DARWIN_ONLY, reason: '系统：关闭窗口' },
  { chord: 'cmd+m', owner: 'system', platforms: DARWIN_ONLY, reason: '系统：最小化' },
  { chord: 'cmd+h', owner: 'system', platforms: DARWIN_ONLY, reason: '系统：隐藏应用' },
  { chord: 'cmd+tab', owner: 'system', platforms: DARWIN_ONLY, reason: '系统：应用切换' },
  {
    chord: 'cmd+space',
    owner: 'system',
    platforms: DARWIN_ONLY,
    reason: '系统：Spotlight 与输入法切换',
  },
  { chord: 'f5', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f6', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f7', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f8', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f9', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f10', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f11', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'f12', owner: 'debug', platforms: ALL_PLATFORMS, reason: '调试：F5–F12 归调试与系统' },
  { chord: 'ctrl+c', owner: 'editor', platforms: ALL_PLATFORMS, reason: '系统与编辑器通用：复制' },
  { chord: 'ctrl+v', owner: 'editor', platforms: ALL_PLATFORMS, reason: '系统与编辑器通用：粘贴' },
  { chord: 'ctrl+x', owner: 'editor', platforms: ALL_PLATFORMS, reason: '系统与编辑器通用：剪切' },
  { chord: 'ctrl+z', owner: 'editor', platforms: ALL_PLATFORMS, reason: '系统与编辑器通用：撤销' },
  { chord: 'ctrl+a', owner: 'editor', platforms: ALL_PLATFORMS, reason: '系统与编辑器通用：全选' },
];

/**
 * 输入法组合键（§6.3 末行）无法在契约层枚举：组合期按键由操作系统 IME 持有。
 * 这里显式登记为「契约层不可判定」，由宿主在录制键位时咨询 IME 状态；
 * 不假装契约层已经覆盖，也不因此把 §6.3 的其余行降格为建议。
 */
export const KEYBINDING_IME_CONSTRAINT = {
  owner: 'ime',
  decidableInContract: false,
  reason: '输入法组合期按键由系统 IME 持有，契约层无词表可枚举，须由宿主录制时判定',
} as const;

/** 命中保留键则返回规则；比较一律用平台解析后的字面量 */
export function findReservedBinding(
  chord: string,
  platform: KeybindingPlatform,
): ReservedKeyRule | undefined {
  const resolved = resolveChordForPlatform(chord, platform);
  return RESERVED_KEYBINDINGS.find(
    (rule) => rule.platforms.includes(platform) && rule.chord === resolved,
  );
}

/**
 * 键位字面量边界 Schema：只管语法（形态、词表、重复修饰键、`mod` 与 `cmd`/`ctrl` 混用）。
 *
 * 为什么 K-02/K-05/§6.3 不在这里判定：保留性与单键规则是「键位 × 命令 × 平台 × 上下文」的关系，
 * 属于冲突检测的判定面。放进 Schema 会让同一批规则出现两个判定入口，
 * 而 F-HKY-01 要求"冲突检测覆盖全部已注册键位（漏报 0）"——判定必须只有一个出口。
 */
export const ChordSchema = z.string().superRefine((literal, ctx) => {
  if (parseKeyChord(literal) === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `键位字面量非法：${literal}（形态为 [修饰键+]单键，修饰键取 mod/cmd/ctrl/alt/shift）`,
    });
  }
});

/** K-02 判定入口：无修饰键且不在单键白名单内即为非法组合 */
export function violatesBareKeyRule(literal: string): boolean {
  const parsed = parseKeyChord(literal);
  if (parsed === null || parsed.modifiers.length > 0) return false;
  return !BARE_KEY_ALLOWLIST.includes(parsed.baseKey);
}
