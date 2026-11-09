/**
 * 默认键位表：spec/22 §6.1（A 类，已证实对齐）、§6.2（C 类，自有新增）、§6.5（W 形态增量）的逐行转写。
 *
 * 为什么这是唯一一份默认键位数据：K-04 规定「快捷键表随版本导出为 JSON，供帮助页速查直接读取，
 * 禁止手写第二份」，因此速查表（config-export.ts）、冲突检测输入、恢复默认动作全部从本表派生；
 * 任何"再抄一遍"的文件都会让 F-HKY-04 的差集断言失去意义。
 *
 * 逐行的 `mod` 与写死修饰键之分，严格对应 spec/22 两列是否只差 Cmd↔Ctrl；
 * `scope` 对应表格批注（§6.2「仅在面板上下文生效」、§6.5「仅 W 形态生效」、A-07 块操作在 diff 视图）。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import {
  KeybindingBaseSchema,
  KeybindingSchema,
  type Keybinding,
  type KeybindingScope,
} from './keybinding-schema.js';

/** 行序：[命令 ID, 规范化键位, 生效上下文, spec 出处] */
type DefaultRow = readonly [
  commandId: string,
  chord: string,
  scope: KeybindingScope,
  specRef: string,
];

const DEFAULT_ROWS: readonly DefaultRow[] = [
  // §6.1 A 类
  ['chat.openPanel', 'mod+u', 'global', '§6.1 Cmd+U / Ctrl+U'],
  ['inline.open', 'mod+i', 'global', '§6.1 Cmd+I / Ctrl+I'],
  ['task.openToolPanel', 'mod+alt+slash', 'global', '§6.1 Option+Cmd+/ / Ctrl+Alt+/'],
  ['diff.acceptFile', 'mod+enter', 'diffView', '§6.1 Cmd+Enter / Ctrl+Enter'],
  ['diff.rejectFile', 'mod+backspace', 'diffView', '§6.1 Cmd+Backspace / Ctrl+Backspace'],
  // 两列同为 Ctrl+Y：不是平台别名，按表格写死（§6.1、A-07）
  ['diff.acceptHunk', 'ctrl+y', 'diffView', '§6.1 Ctrl+Y（两平台同键）'],
  ['completion.accept', 'tab', 'editor', '§6.1 Tab'],
  ['completion.dismiss', 'esc', 'editor', '§6.1 Esc'],
  ['completion.acceptLine', 'shift+tab', 'editor', '§6.1 Shift+Tab'],
  ['completion.acceptWord', 'mod+arrowright', 'editor', '§6.1 Cmd+→ / Ctrl+→'],
  ['commit.generateMessage', 'mod+g', 'global', '§6.1 Cmd+G / Ctrl+G'],
  ['palette.open', 'mod+shift+p', 'global', '§6.1 Cmd+Shift+P / Ctrl+Shift+P'],
  ['file.open', 'mod+p', 'global', '§6.1 Cmd+P / Ctrl+P'],
  ['search.global', 'mod+shift+f', 'global', '§6.1 Cmd+Shift+F / Ctrl+Shift+F'],
  ['terminal.toggle', 'ctrl+backtick', 'global', '§6.1 Ctrl+`（两平台同键）'],
  ['file.save', 'mod+s', 'global', '§6.1 Cmd+S / Ctrl+S'],
  // §6.2 C 类
  ['mode.switch', 'mod+shift+m', 'global', '§6.2 Cmd+Shift+M / Ctrl+Shift+M'],
  ['window.openLightweight', 'mod+shift+l', 'global', '§6.2 Cmd+Shift+L / Ctrl+Shift+L'],
  ['task.create', 'mod+n', 'global', '§6.2 Cmd+N / Ctrl+N'],
  ['task.stop', 'mod+period', 'global', '§6.2 Cmd+. / Ctrl+.'],
  ['task.pause', 'mod+shift+period', 'global', '§6.2 Cmd+Shift+. / Ctrl+Shift+.'],
  ['diff.openReview', 'mod+shift+d', 'global', '§6.2 Cmd+Shift+D / Ctrl+Shift+D'],
  ['diff.prevHunk', 'alt+arrowup', 'diffView', '§6.2 + A-07 Alt+↑ 相邻块导航'],
  ['diff.nextHunk', 'alt+arrowdown', 'diffView', '§6.2 + A-07 Alt+↓ 相邻块导航'],
  // §6.2 表格批注：Cmd+Shift+T 与"重新打开关闭的标签"冲突 → 改用 Cmd+Alt+T
  ['template.open', 'mod+alt+t', 'global', '§6.2 冲突改用 Cmd+Alt+T'],
  ['plugin.openMarket', 'mod+shift+x', 'global', '§6.2 Cmd+Shift+X / Ctrl+Shift+X'],
  ['skill.openMarket', 'mod+alt+s', 'global', '§6.2 Cmd+Alt+S / Ctrl+Alt+S'],
  // §6.2 表格批注：Cmd+K 与编辑器"删除行"冲突 → 仅在面板上下文生效
  ['chat.focusComposer', 'mod+k', 'chatPanel', '§6.2 仅面板上下文生效'],
  ['context.toggleDetails', 'mod+alt+c', 'global', '§6.2 Cmd+Alt+C / Ctrl+Alt+C'],
  ['approval.openHistory', 'mod+alt+a', 'global', '§6.2 Cmd+Alt+A / Ctrl+Alt+A'],
  ['checkpoint.open', 'mod+alt+h', 'global', '§6.2 Cmd+Alt+H / Ctrl+Alt+H'],
  // §6.5 W 形态增量（K-06：并入导出表并参与冲突扫描）
  ['work.queue.toggle', 'mod+alt+q', 'workMode', '§6.5 work.queue.toggle'],
  ['work.task.focus', 'mod+alt+1', 'workMode', '§6.5 work.task.focus 第 1 个任务'],
  ['work.task.focus', 'mod+alt+2', 'workMode', '§6.5 work.task.focus 第 2 个任务'],
  ['work.plan.toggle', 'mod+alt+p', 'workMode', '§6.5 work.plan.toggle'],
  ['work.step.focus', 'mod+alt+g', 'workMode', '§6.5 work.step.focus'],
  ['work.artifact.toggle', 'mod+alt+o', 'workMode', '§6.5 work.artifact.toggle'],
  ['work.steer', 'mod+alt+i', 'workMode', '§6.5 work.steer'],
  ['work.step.retry', 'mod+alt+r', 'workMode', '§6.5 work.step.retry'],
  ['work.notExecuted.focus', 'mod+alt+u', 'workMode', '§6.5 work.notExecuted.focus'],
];

/** 默认键位行 = 键位条目 + spec 出处（速查表要标注证据来源） */
const DefaultKeybindingRowSchema = KeybindingBaseSchema.extend({
  specRef: z.string().min(1),
}).strict();
export type DefaultKeybindingRow = z.infer<typeof DefaultKeybindingRowSchema>;

// 表内容逐行过 Schema：注册表被改坏时要在装配阶段就炸，而不是让冲突检测拿到脏输入
const RAW_DEFAULTS: readonly DefaultKeybindingRow[] = DEFAULT_ROWS.map((row) =>
  DefaultKeybindingRowSchema.parse({
    commandId: row[0],
    chord: row[1],
    scope: row[2],
    source: 'default',
    specRef: row[3],
  }),
);

/** spec/22 §6 全部默认键位（唯一事实源）；只读，任何"改默认值"都走用户覆盖层 */
export const DEFAULT_KEYBINDINGS: readonly Keybinding[] = RAW_DEFAULTS.map((row) =>
  KeybindingSchema.parse({
    commandId: row.commandId,
    chord: row.chord,
    scope: row.scope,
    source: row.source,
  }),
);

/** 带 spec 出处的默认键位行：速查表（K-04）与验收核对都读这一份 */
export const DEFAULT_KEYBINDING_ROWS: readonly DefaultKeybindingRow[] = RAW_DEFAULTS;
