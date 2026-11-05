/**
 * 注册表完整性核对单测（判据 1：命令清单 + 默认键位表有对象可核对）。
 * 规范依据：PRD F-HKY-01（P0 命令 100% 有默认键位、漏报 0）、spec/22 K-03/K-05/K-06。
 *
 * 每条正向断言都配一个"注入缺口"的反证：否则 0 issues 可能只是因为核对根本没在看表。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  DEFAULT_KEYBINDINGS,
  P0_COMMAND_IDS,
  validateKeybindingRegistry,
  type Keybinding,
} from '@aster/contracts';

function report(bindings: readonly Keybinding[]) {
  const result = validateKeybindingRegistry(bindings);
  if (!result.ok) throw new Error(`核对不应拒绝输入：${JSON.stringify(result.error.details)}`);
  return result.value;
}

function defaultRow(commandId: string, chord: string): Keybinding {
  return { commandId, chord, scope: 'global', source: 'default' };
}

function kindsOf(bindings: readonly Keybinding[]): string[] {
  return report(bindings).issues.map((issue) => issue.kind);
}

describe('内置注册表自证', () => {
  it('默认表零缺口：无未注册命令、无冲突、无非法形态、palette-only 未被偷偷绑键', () => {
    const value = report(DEFAULT_KEYBINDINGS);

    expect(value.issues).toEqual([]);
    expect(value.commandCount).toBe(COMMAND_REGISTRY.length);
    expect(value.defaultBindingCount).toBe(DEFAULT_KEYBINDINGS.length);
    expect(value.platforms).toEqual(['darwin', 'win32']);
  });

  it('P0 命令 100% 有默认键位（F-HKY-01 的分子=分母）', () => {
    const value = report(DEFAULT_KEYBINDINGS);

    expect(value.p0CommandCount).toBe(P0_COMMAND_IDS.length);
    expect(value.p0CommandCount).toBeGreaterThan(0);
    expect(value.p0WithDefaultBinding).toBe(value.p0CommandCount);
  });

  it('命令注册表本身可核对：ID 唯一、每条都有 spec 出处', () => {
    const ids = COMMAND_REGISTRY.map((command) => command.id);

    expect(new Set(ids).size).toBe(ids.length);
    for (const command of COMMAND_REGISTRY) {
      expect(command.specRef.length, command.id).toBeGreaterThan(0);
    }
  });
});

describe('核对不是空转：注入缺口必须被抓出来', () => {
  it('撤掉一条 P0 默认键位 → p0_missing_default_keybinding，且覆盖率立刻掉下来', () => {
    const trimmed = DEFAULT_KEYBINDINGS.filter((binding) => binding.commandId !== 'file.save');

    expect(kindsOf(trimmed)).toContain('p0_missing_default_keybinding');
    expect(report(trimmed).p0WithDefaultBinding).toBe(
      report(DEFAULT_KEYBINDINGS).p0CommandCount - 1,
    );
  });

  it('键位指向未注册命令 → binding_without_command', () => {
    expect(kindsOf([...DEFAULT_KEYBINDINGS, defaultRow('ghost.command', 'mod+alt+9')])).toContain(
      'binding_without_command',
    );
  });

  it('给 palette-only 命令补一条默认键位 → palette_only_has_binding（K-05 的"不设快捷键"是承诺）', () => {
    expect(
      kindsOf([...DEFAULT_KEYBINDINGS, defaultRow('checkpoint.rollback', 'mod+alt+shift+8')]),
    ).toContain('palette_only_has_binding');
  });

  it('两条默认键位抢同一物理键 → default_binding_conflict（注册表自身重复登记也算缺口）', () => {
    expect(kindsOf([...DEFAULT_KEYBINDINGS, defaultRow('task.create', 'mod+p')])).toContain(
      'default_binding_conflict',
    );
  });

  it('默认表占用保留键 → default_binding_illegal', () => {
    expect(kindsOf([...DEFAULT_KEYBINDINGS, defaultRow('task.create', 'cmd+q')])).toContain(
      'default_binding_illegal',
    );
  });

  it('用户/插件覆盖行不参与默认覆盖率自证：只统计 source=default', () => {
    const userOnly: Keybinding[] = [
      { commandId: 'file.open', chord: 'mod+alt+9', scope: 'global', source: 'user' },
    ];

    expect(report(userOnly).defaultBindingCount).toBe(0);
    // 默认表被整体撤走时，P0 缺口必须逐条列出而不是报"空表通过"
    expect(
      report(userOnly).issues.filter((issue) => issue.kind === 'p0_missing_default_keybinding'),
    ).toHaveLength(P0_COMMAND_IDS.length);
  });

  it('输入根本不是键位列表时返回错误信封，不被读成"没有缺口"', () => {
    const result = validateKeybindingRegistry('not-a-table');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-SETTINGS-INVALID');
    expect(result.error.details).toMatchObject({ reason: 'registry_input_invalid' });
  });
});
