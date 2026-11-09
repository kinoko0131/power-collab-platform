/**
 * 注册表完整性核对（判据 1 的自检 + P0 命令清单的"有对象可核对"）。
 * 规范依据：PRD F-HKY-01（P0 命令 100% 有默认键位、冲突检测覆盖全部已注册键位、漏报 0）、
 * spec/22 K-03（P0 命令必须可在命令面板执行）、K-05（危险命令不绑单键）、
 * K-06（W 形态增量并入同一张表并参与冲突扫描）。
 *
 * 为什么完整性核对放在契约层：命令注册表与默认键位表都在这一层，
 * "覆盖率 100%" 只能由同一事实源自证；放到 UI 层就退化成"界面显示了几条"。
 *
 * 为什么 issues 而不是异常：调用方是门禁与设置页两处，二者都要"列出全部缺口"而不是
 * 撞到第一条就中断；异常路径只保留给输入根本不合法的情况。
 *
 * 作者：Sam（@sam）
 */
import { createAppError } from '../errors.js';
import type { IpcResult } from '../result.js';
import type { CommandId } from './command-registry.js';
import { COMMAND_REGISTRY, P0_COMMAND_IDS, findCommand } from './command-registry.js';
import type { Keybinding } from './keybinding-schema.js';
import { KeybindingSchema } from './keybinding-schema.js';
import type { KeybindingPlatform } from './key-chord.js';
import { KEYBINDING_PLATFORMS } from './key-chord.js';
import { KEYBINDING_INVALID_INPUT_CODE, detectKeybindingConflicts } from './conflict-detection.js';
import { DEFAULT_KEYBINDINGS } from './default-keybindings.js';

/** 核对期内固定 traceId：本函数是静态自证，不隶属任何一次用户请求链路 */
const REGISTRY_TRACE_ID = 'registry-integrity';

export const REGISTRY_ISSUE_KINDS = [
  'p0_missing_default_keybinding',
  'binding_without_command',
  'palette_only_has_binding',
  'default_binding_conflict',
  'default_binding_illegal',
] as const;
export type RegistryIssueKind = (typeof REGISTRY_ISSUE_KINDS)[number];

export type RegistryIssue = {
  readonly kind: RegistryIssueKind;
  readonly commandId: CommandId | null;
  readonly platform: KeybindingPlatform | null;
  readonly detail: string;
};

export type RegistryIntegrityReport = {
  readonly commandCount: number;
  readonly p0CommandCount: number;
  readonly defaultBindingCount: number;
  readonly platforms: readonly KeybindingPlatform[];
  readonly issues: readonly RegistryIssue[];
  /** P0 命令中已具备默认键位的条数；与 p0CommandCount 相等才满足 F-HKY-01 */
  readonly p0WithDefaultBinding: number;
};

/** 只有 source='default' 的行才属于默认表：用户/插件覆盖行不得参与"默认覆盖率"自证 */
function onlyDefaults(bindings: readonly Keybinding[]): Keybinding[] {
  return bindings.filter((binding) => binding.source === 'default');
}

/**
 * 逐平台扫描默认表（F-HKY-01 的"覆盖全部已注册键位"含两个平台列）。
 * 扫描器自身的输入拒绝也登记成 issue，避免"检测器报错"被读成"没有冲突"。
 */
function scanDefaultTable(
  platform: KeybindingPlatform,
  defaults: readonly Keybinding[],
  issues: RegistryIssue[],
): void {
  const scan = detectKeybindingConflicts({ bindings: defaults, platform }, REGISTRY_TRACE_ID);
  if (!scan.ok) {
    issues.push({
      kind: 'default_binding_illegal',
      commandId: null,
      platform,
      detail: `${scan.error.code}:${scan.error.message}`,
    });
    return;
  }
  for (const conflict of scan.value.conflicts) {
    issues.push({
      kind:
        conflict.kind === 'chord_claimed' || conflict.kind === 'registry_duplicate'
          ? 'default_binding_conflict'
          : 'default_binding_illegal',
      commandId: conflict.commandId,
      platform,
      detail: `${conflict.rule}:${conflict.kind}:${conflict.chord}:${conflict.message}`,
    });
  }
}

/**
 * 核对命令注册表与默认键位表的一致性。
 * 输入缺省为内置默认表；调用方可传入自己的表做同一套判定（不抛异常，逐条给 issues）。
 */
export function validateKeybindingRegistry(
  bindings: unknown = DEFAULT_KEYBINDINGS,
): IpcResult<RegistryIntegrityReport> {
  const parsed = KeybindingSchema.array().safeParse(bindings);
  if (!parsed.success) {
    return {
      ok: false,
      error: createAppError(KEYBINDING_INVALID_INPUT_CODE, REGISTRY_TRACE_ID, {
        reason: 'registry_input_invalid',
        detail: parsed.error.issues[0]?.message ?? 'unparsable binding list',
      }),
    };
  }
  const list = parsed.data;
  const defaults = onlyDefaults(list);
  const issues: RegistryIssue[] = [];
  // 默认覆盖率只认默认行：用户/插件覆盖行随时可被删掉，拿它抵 P0 的默认键位等于虚报 100%
  const boundDefaults = new Set<string>(defaults.map((binding) => binding.commandId));

  for (const binding of list) {
    if (findCommand(binding.commandId) === undefined) {
      issues.push({
        kind: 'binding_without_command',
        commandId: binding.commandId,
        platform: null,
        detail: `键位 ${binding.chord} 指向未注册命令`,
      });
    }
  }

  // K-05 与 §6.5：palette-only 命令不得出现在默认键位表，否则"不设快捷键"的承诺失效
  for (const command of COMMAND_REGISTRY) {
    if (command.keybindingPolicy === 'palette-only' && boundDefaults.has(command.id)) {
      issues.push({
        kind: 'palette_only_has_binding',
        commandId: command.id,
        platform: null,
        detail: 'palette-only 命令不得出现在默认键位表',
      });
    }
  }

  // F-HKY-01：P0 命令 100% 有默认键位
  for (const commandId of P0_COMMAND_IDS) {
    if (!boundDefaults.has(commandId)) {
      issues.push({
        kind: 'p0_missing_default_keybinding',
        commandId,
        platform: null,
        detail: 'P0 命令没有任何默认键位',
      });
    }
  }

  for (const platform of KEYBINDING_PLATFORMS) {
    scanDefaultTable(platform, defaults, issues);
  }

  return {
    ok: true,
    traceId: REGISTRY_TRACE_ID,
    value: {
      commandCount: COMMAND_REGISTRY.length,
      p0CommandCount: P0_COMMAND_IDS.length,
      defaultBindingCount: defaults.length,
      platforms: KEYBINDING_PLATFORMS,
      issues,
      p0WithDefaultBinding: P0_COMMAND_IDS.filter((id) => boundDefaults.has(id)).length,
    },
  };
}
