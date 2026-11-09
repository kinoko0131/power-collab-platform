/**
 * 键位配置的可导出形态与速查表（判据 3）。
 * 规范依据：spec/22 K-04「快捷键表随版本导出为 JSON，供帮助页速查直接读取，禁止手写第二份」、
 * PRD F-HKY-03「配置可导出」、F-HKY-03「恢复默认即时生效」、F-HKY-04「速查表与实际注册表差集 0」。
 *
 * 为什么序列化要自己排序而不是直接 `JSON.stringify`：导出物要能被逐字节比对与回归，
 * 键序/数组序不稳定时，"同一份配置导出两次得到不同文件"就会被读成配置漂移，
 * 也会让验收里的哈希证据失去可比性。
 *
 * 为什么回读必须 fail-closed：导出文件落在用户可写的磁盘上，手改是常态而不是异常。
 * 未知字段、错版本、非法键位一旦"认识的照用、不认识的忽略"，导入就变成一条
 * 绕过冲突检测的静默写入通道，与 K-01 直接冲突。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { createAppError, type ErrorCode } from '../errors.js';
import type { IpcResult } from '../result.js';
import { CommandIdSchema, findCommand } from './command-registry.js';
import {
  KEYBINDING_CONFIG_FORMAT,
  KEYBINDING_CONFIG_VERSION,
  KeybindingConfigSchema,
  KeybindingScopeSchema,
  type Keybinding,
  type KeybindingConfig,
} from './keybinding-schema.js';
import { KeybindingPlatformSchema, displayChord, resolveChordForPlatform } from './key-chord.js';
import type { KeybindingPlatform } from './key-chord.js';
import { DEFAULT_KEYBINDINGS, DEFAULT_KEYBINDING_ROWS } from './default-keybindings.js';

/** 导出/回读的失败码：与 settings 层同口径，键位属于 PG-SETTINGS 的配置项 */
export const KEYBINDING_EXPORT_CODE: ErrorCode = 'ASTER-SETTINGS-INVALID';

const INVALID_DETAIL_LIMIT = 200;

/** 递归排序的对象键：稳定序列化的唯一实现点 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const child = source[key];
      if (child !== undefined) output[key] = canonicalize(child);
    }
    return output;
  }
  return value;
}

/** 绑定排序键：命令 → 键位 → 上下文，作为唯一比较口径 */
function bindingSortKey(binding: Keybinding): string {
  return `${binding.commandId}|${binding.chord}|${binding.scope}`;
}

/** 绑定排序：让「同一集合的导出与输入顺序无关」成立，否则哈希证据不可比 */
function sortBindings(bindings: readonly Keybinding[]): Keybinding[] {
  return [...bindings].sort((left, right) =>
    bindingSortKey(left) < bindingSortKey(right) ? -1 : 1,
  );
}

/** 规范化配置：结构过 Schema、绑定按稳定序排列。导出前与恢复默认都走这一条路径 */
export function normalizeKeybindingConfig(
  config: unknown,
  traceId: string,
): IpcResult<KeybindingConfig> {
  const parsed = KeybindingConfigSchema.safeParse(config);
  if (!parsed.success) {
    return {
      ok: false,
      error: createAppError(KEYBINDING_EXPORT_CODE, traceId, {
        reason: 'config_schema_rejected',
        detail: (parsed.error.issues[0]?.message ?? 'unparsable config').slice(
          0,
          INVALID_DETAIL_LIMIT,
        ),
      }),
    };
  }
  return {
    ok: true,
    traceId,
    value: { ...parsed.data, bindings: sortBindings(parsed.data.bindings) },
  };
}

/** 序列化为稳定 JSON 文本（K-04 的导出物） */
export function serializeKeybindingConfig(config: unknown, traceId: string): IpcResult<string> {
  const normalized = normalizeKeybindingConfig(config, traceId);
  if (!normalized.ok) return normalized;
  const text = `${JSON.stringify(canonicalize(normalized.value), null, 2)}\n`;
  return { ok: true, traceId, value: text };
}

/** 从 JSON 文本回读配置：任何不合法（含非 JSON、未知字段、错版本）整体拒绝 */
export function parseKeybindingConfig(text: unknown, traceId: string): IpcResult<KeybindingConfig> {
  if (typeof text !== 'string') {
    return {
      ok: false,
      error: createAppError(KEYBINDING_EXPORT_CODE, traceId, { reason: 'config_not_text' }),
    };
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    // 语法错误与被手改坏的字节流不区分原因，统一 fail-closed：解析器不同错误分类都不是产品语义
    return {
      ok: false,
      error: createAppError(KEYBINDING_EXPORT_CODE, traceId, { reason: 'config_not_json' }),
    };
  }
  return normalizeKeybindingConfig(decoded, traceId);
}

/** 默认配置（恢复默认即返回它，PRD F-HKY-03「恢复默认即时生效」）。 */
export function createDefaultKeybindingConfig(platform: KeybindingPlatform): KeybindingConfig {
  // 输入源 DEFAULT_KEYBINDINGS 在模块装配时已逐行过 Schema，此处不再二次校验也不再抛错：
  // 恢复默认是用户动作，不能因为"校验代码本身有缺陷"把设置页打死
  return {
    format: KEYBINDING_CONFIG_FORMAT,
    version: KEYBINDING_CONFIG_VERSION,
    platform,
    bindings: sortBindings([...DEFAULT_KEYBINDINGS]),
  };
}

/** 速查表单行（F-HKY-04 的对象；全部字段由注册表派生，不存在第二份手写表） */
const ReferenceRowSchema = z
  .object({
    commandId: CommandIdSchema,
    titleKey: z.string().min(1),
    category: z.string().min(1),
    priority: z.string().min(1),
    danger: z.boolean(),
    scope: KeybindingScopeSchema,
    /** 平台解析后的实际键位（供比对） */
    chord: z.string().min(1),
    /** spec/22 展示形态（供速查页直接渲染） */
    display: z.string().min(1),
    source: z.string().min(1),
    specRef: z.string().min(1),
  })
  .strict();
export type KeybindingReferenceRow = z.infer<typeof ReferenceRowSchema>;

/** 速查表 JSON（K-04：帮助页只读这一份） */
export function buildKeybindingReferenceTable(
  platform: unknown,
  traceId: string,
): IpcResult<{ platform: KeybindingPlatform; rows: readonly KeybindingReferenceRow[] }> {
  const parsedPlatform = KeybindingPlatformSchema.safeParse(platform);
  if (!parsedPlatform.success) {
    return {
      ok: false,
      error: createAppError(KEYBINDING_EXPORT_CODE, traceId, { reason: 'platform_invalid' }),
    };
  }
  const target = parsedPlatform.data;
  const rows: KeybindingReferenceRow[] = [];
  for (const binding of DEFAULT_KEYBINDING_ROWS) {
    const command = findCommand(binding.commandId);
    // 速查表不得为未注册命令编造标题/分类：缺命令就是缺证据，整体拒绝而不是留空行
    if (command === undefined) {
      return {
        ok: false,
        error: createAppError(KEYBINDING_EXPORT_CODE, traceId, {
          reason: 'reference_table_command_missing',
          commandId: binding.commandId,
        }),
      };
    }
    rows.push(
      ReferenceRowSchema.parse({
        commandId: binding.commandId,
        titleKey: command.titleKey,
        category: command.category,
        priority: command.priority,
        danger: command.danger,
        scope: binding.scope,
        chord: resolveChordForPlatform(binding.chord, target),
        display: displayChord(binding.chord, target),
        source: binding.source,
        specRef: binding.specRef,
      }),
    );
  }
  return { ok: true, traceId, value: { platform: target, rows } };
}

/** 速查表的可导出文本形态：与配置导出同一套稳定序列化 */
export function serializeKeybindingReferenceTable(
  platform: unknown,
  traceId: string,
): IpcResult<string> {
  const table = buildKeybindingReferenceTable(platform, traceId);
  if (!table.ok) return table;
  return { ok: true, traceId, value: `${JSON.stringify(canonicalize(table.value), null, 2)}\n` };
}
