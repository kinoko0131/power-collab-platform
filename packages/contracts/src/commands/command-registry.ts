/**
 * 命令注册表（契约层唯一来源）：spec/20 §7.3 命令 ID 规范、spec/22 §6 快捷键总表、
 * PRD F-HKY-01 / F-HKY-02 / F-HKY-03。
 *
 * 为什么命令与键位分两张表：K-03 要求「所有 P0 命令必须可在命令面板执行，快捷键只是加速」，
 * 即命令的存在性不依赖键位；而 F-HKY-01 又要求 P0 命令 100% 有默认键位。
 * 合成一张表会让「无键位的命令」在结构上无法表达，`palette-only` 的高危命令（K-05）就无处登记。
 *
 * 为什么这里只存 i18n key 而不存中文标题：AGENTS §4.9 禁止用户可见文案硬编码，
 * 注册表会被渲染层直接渲染，写死标题等于把文案的第二份事实源放进契约层。
 *
 * priority 口径：能明确对应到 PRD 02 的 P0 需求才记 P0，其余一律 P1（不抬升优先级扩张断言面）；
 * spec/22 §6.5 的 W 形态增量在 02 中无逐条对应行，保守记 P1，抬升需产品裁定。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

/**
 * spec/20 §7.3：`<域>.<动作>[.<对象>]`，点分、首字母小写。
 * 该规范自身的示例 `diff.acceptHunk` 含驼峰动作名，故"全小写"约束落在段首字母与域名上，
 * 不把正则写死成全小写反而会把规范自己的示例判成非法。
 */
export const COMMAND_ID_PATTERN = /^[a-z][a-z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,2}$/;
export const CommandIdSchema = z
  .string()
  .regex(COMMAND_ID_PATTERN, '命令 ID 必须形如 <域>.<动作>[.<对象>]（spec/20 §7.3）');
export type CommandId = z.infer<typeof CommandIdSchema>;

/** i18n key：渲染层用 `t(titleKey)` 取文案，契约层不持有文案 */
export const TitleKeySchema = z
  .string()
  .regex(
    /^command(?:\.[a-z][a-zA-Z0-9]*){1,3}$/,
    'titleKey 必须位于 command.* 命名空间（AGENTS §4.9）',
  );

export const COMMAND_PRIORITIES = ['P0', 'P1', 'P2'] as const;
export const CommandPrioritySchema = z.enum(COMMAND_PRIORITIES);
export type CommandPriority = z.infer<typeof CommandPrioritySchema>;

/** F-HKY-02：命令面板要显示来源（内置/插件）；插件命令不得伪装成内置 */
export const COMMAND_SOURCES = ['builtin', 'plugin', 'skill', 'mcp'] as const;
export const CommandSourceSchema = z.enum(COMMAND_SOURCES);
export type CommandSource = z.infer<typeof CommandSourceSchema>;

/** 速查表分类（F-HKY-04 要求按场景分类展示），与 spec/22 §6 的分组一致 */
export const COMMAND_CATEGORIES = [
  'chat',
  'inline',
  'completion',
  'diff',
  'commit',
  'command',
  'file',
  'search',
  'terminal',
  'mode',
  'window',
  'task',
  'work',
  'template',
  'market',
  'plugin',
  'skill',
  'context',
  'approval',
  'checkpoint',
] as const;
export const CommandCategorySchema = z.enum(COMMAND_CATEGORIES);
export type CommandCategory = z.infer<typeof CommandCategorySchema>;

/**
 * 键位策略：
 * - `default-required`：P0 核心操作必须至少有一条默认键位（F-HKY-01 的 100% 断言对象）。
 * - `palette-only`：spec/22 §6.5 明确「审批决定不设快捷键」，K-05 的危险操作同类处理；
 *   该策略命令在默认表里必须 0 键位，由注册表完整性检查双向核对，防止用 palette-only
 *   逃避 F-HKY-01 的覆盖率断言。
 */
export const COMMAND_KEYBINDING_POLICIES = ['default-required', 'palette-only'] as const;
export const CommandKeybindingPolicySchema = z.enum(COMMAND_KEYBINDING_POLICIES);
export type CommandKeybindingPolicy = z.infer<typeof CommandKeybindingPolicySchema>;

const CommandShapeSchema = z.object({
  id: CommandIdSchema,
  titleKey: TitleKeySchema,
  category: CommandCategorySchema,
  priority: CommandPrioritySchema,
  source: CommandSourceSchema,
  /** K-05：回滚 / 强制下架 / 清空记忆一类，禁止绑定无修饰键的单键 */
  danger: z.boolean(),
  keybindingPolicy: CommandKeybindingPolicySchema,
  /** K-03：P0 命令必须可在命令面板执行 */
  paletteInvokable: z.boolean(),
  /** 规范出处，供验收与速查表标注证据等级；不是展示文案 */
  specRef: z.string().min(1),
});

/** 命令注册表的语义守卫（结构之外的产品约束） */
export const CommandSchema = CommandShapeSchema.superRefine((command, ctx) => {
  // K-03：P0 却不可从命令面板执行，等于把核心操作锁死在快捷键上，视屏/无障碍路径直接断裂
  if (command.priority === 'P0' && command.paletteInvokable !== true) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `K-03：P0 命令 ${command.id} 必须可在命令面板执行`,
      path: ['paletteInvokable'],
    });
  }
  // palette-only 只允许高危或审批类命令使用，否则任何漏配键位的命令都能自称"不需要键位"
  if (command.keybindingPolicy === 'palette-only' && command.danger !== true) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `palette-only 仅适用于危险/审批命令，${command.id} 不满足 K-05 前提`,
      path: ['keybindingPolicy'],
    });
  }
  // P0 命令若允许 palette-only，F-HKY-01 的 100% 键位覆盖断言会出现"合法空洞"
  if (command.priority === 'P0' && command.keybindingPolicy === 'palette-only') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `F-HKY-01：P0 命令 ${command.id} 不得声明 palette-only`,
      path: ['keybindingPolicy'],
    });
  }
});
export type Command = z.infer<typeof CommandSchema>;

/** 行序即注册表内容；字段顺序 [id, titleKey, category, priority, danger, keybindingPolicy, specRef] */
type CommandRow = readonly [
  id: string,
  titleKey: string,
  category: CommandCategory,
  priority: CommandPriority,
  danger: boolean,
  keybindingPolicy: CommandKeybindingPolicy,
  specRef: string,
];

const COMMAND_ROWS: readonly CommandRow[] = [
  // spec/22 §6.1 A 类（已证实对齐）
  [
    'chat.openPanel',
    'command.chat.openPanel',
    'chat',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  ['inline.open', 'command.inline.open', 'inline', 'P0', false, 'default-required', 'spec/22 §6.1'],
  [
    'task.openToolPanel',
    'command.task.openToolPanel',
    'task',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'diff.acceptFile',
    'command.diff.acceptFile',
    'diff',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'diff.rejectFile',
    'command.diff.rejectFile',
    'diff',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'diff.acceptHunk',
    'command.diff.acceptHunk',
    'diff',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'completion.accept',
    'command.completion.accept',
    'completion',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'completion.dismiss',
    'command.completion.dismiss',
    'completion',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'completion.acceptLine',
    'command.completion.acceptLine',
    'completion',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'completion.acceptWord',
    'command.completion.acceptWord',
    'completion',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  // §6.1 证据列为"更新日志（中置信，需复核）"，不并入 P0 核心操作清单
  [
    'commit.generateMessage',
    'command.commit.generateMessage',
    'commit',
    'P1',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'palette.open',
    'command.palette.open',
    'command',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  ['file.open', 'command.file.open', 'file', 'P0', false, 'default-required', 'spec/22 §6.1'],
  [
    'search.global',
    'command.search.global',
    'search',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  [
    'terminal.toggle',
    'command.terminal.toggle',
    'terminal',
    'P0',
    false,
    'default-required',
    'spec/22 §6.1',
  ],
  ['file.save', 'command.file.save', 'file', 'P0', false, 'default-required', 'spec/22 §6.1'],
  // spec/22 §6.2 C 类（自有新增）
  ['mode.switch', 'command.mode.switch', 'mode', 'P0', false, 'default-required', 'spec/22 §6.2'],
  [
    'window.openLightweight',
    'command.window.openLightweight',
    'window',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  ['task.create', 'command.task.create', 'task', 'P0', false, 'default-required', 'spec/22 §6.2'],
  ['task.stop', 'command.task.stop', 'task', 'P0', false, 'default-required', 'spec/22 §6.2'],
  ['task.pause', 'command.task.pause', 'task', 'P1', false, 'default-required', 'spec/22 §6.2'],
  [
    'diff.openReview',
    'command.diff.openReview',
    'diff',
    'P0',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'diff.nextHunk',
    'command.diff.nextHunk',
    'diff',
    'P0',
    false,
    'default-required',
    'spec/22 §7 A-07',
  ],
  [
    'diff.prevHunk',
    'command.diff.prevHunk',
    'diff',
    'P0',
    false,
    'default-required',
    'spec/22 §7 A-07',
  ],
  [
    'template.open',
    'command.template.open',
    'template',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'plugin.openMarket',
    'command.plugin.openMarket',
    'plugin',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'skill.openMarket',
    'command.skill.openMarket',
    'skill',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'chat.focusComposer',
    'command.chat.focusComposer',
    'chat',
    'P0',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'context.toggleDetails',
    'command.context.toggleDetails',
    'context',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'approval.openHistory',
    'command.approval.openHistory',
    'approval',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  [
    'checkpoint.open',
    'command.checkpoint.open',
    'checkpoint',
    'P1',
    false,
    'default-required',
    'spec/22 §6.2',
  ],
  // spec/22 §6.5 W 形态增量（K-06：必须并入导出表并参与冲突扫描）
  [
    'work.queue.toggle',
    'command.work.queue.toggle',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  [
    'work.task.focus',
    'command.work.task.focus',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  [
    'work.plan.toggle',
    'command.work.plan.toggle',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  [
    'work.step.focus',
    'command.work.step.focus',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  [
    'work.artifact.toggle',
    'command.work.artifact.toggle',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  ['work.steer', 'command.work.steer', 'work', 'P1', false, 'default-required', 'spec/22 §6.5'],
  [
    'work.step.retry',
    'command.work.step.retry',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  [
    'work.notExecuted.focus',
    'command.work.notExecuted.focus',
    'work',
    'P1',
    false,
    'default-required',
    'spec/22 §6.5',
  ],
  // K-05 + §6.5「审批决定不设快捷键」：只能在命令面板执行，且默认键位必须为 0
  [
    'approval.acceptDecision',
    'command.approval.acceptDecision',
    'approval',
    'P1',
    true,
    'palette-only',
    'spec/22 §6.5 K-05/K-07',
  ],
  [
    'approval.rejectDecision',
    'command.approval.rejectDecision',
    'approval',
    'P1',
    true,
    'palette-only',
    'spec/22 §6.5 K-05/K-07',
  ],
  [
    'checkpoint.rollback',
    'command.checkpoint.rollback',
    'checkpoint',
    'P1',
    true,
    'palette-only',
    'spec/22 §6.4 K-05',
  ],
  [
    'market.forceUnlist',
    'command.market.forceUnlist',
    'market',
    'P1',
    true,
    'palette-only',
    'spec/22 §6.4 K-05',
  ],
  [
    'memory.clearAll',
    'command.memory.clearAll',
    'context',
    'P1',
    true,
    'palette-only',
    'spec/22 §6.4 K-05',
  ],
];

/**
 * 构造即校验：注册表是编译期常量，任何一行不合法都必须让门禁立刻变红，
 * 而不是等到渲染层读取时才暴露（契约层不允许"运行到才错"）。
 */
export const COMMAND_REGISTRY: readonly Command[] = COMMAND_ROWS.map((row) =>
  CommandSchema.parse({
    id: row[0],
    titleKey: row[1],
    category: row[2],
    priority: row[3],
    source: 'builtin',
    danger: row[4],
    keybindingPolicy: row[5],
    paletteInvokable: true,
    specRef: row[6],
  }),
);

const commandById = new Map<string, Command>(
  COMMAND_REGISTRY.map((command) => [command.id, command]),
);

export function findCommand(id: string): Command | undefined {
  return commandById.get(id);
}

/** P0 命令清单（F-HKY-01 / K-03 的核对对象，也是 G1 注册表核对的输入） */
export const P0_COMMAND_IDS: readonly CommandId[] = COMMAND_REGISTRY.filter(
  (command) => command.priority === 'P0',
).map((command) => command.id);

/** 危险命令清单（K-05 的核对对象：不得出现任何无修饰键绑定） */
export const DANGER_COMMAND_IDS: readonly CommandId[] = COMMAND_REGISTRY.filter(
  (command) => command.danger,
).map((command) => command.id);
