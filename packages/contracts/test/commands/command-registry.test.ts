/**
 * 命令注册表与 P0 清单单测（spec/34 §1.4 自动化位置：`packages/contracts/test/commands`）。
 * 判定对象：PRD F-HKY-01（P0 命令 100% 有默认键位、漏报 0）、spec/22 K-03 / K-05、spec/20 §7.3。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  DANGER_COMMAND_IDS,
  P0_COMMAND_IDS,
  validateKeybindingRegistry,
} from '@aster/contracts';

describe('命令注册表：结构与规范一致', () => {
  it('命令 ID 全部符合 spec/20 §7.3 的点分形态', () => {
    for (const command of COMMAND_REGISTRY) {
      expect(command.id).toMatch(/^[a-z][a-z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,2}$/);
    }
  });

  it('命令 ID 不重复（重复会让键位归属产生歧义）', () => {
    const ids = COMMAND_REGISTRY.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('用户可见文案只以 i18n key 出现（AGENTS §4.9）', () => {
    for (const command of COMMAND_REGISTRY) {
      expect(command.titleKey.startsWith('command.')).toBe(true);
      expect(/[一-龥]/.test(command.titleKey)).toBe(false);
    }
  });

  it('每条命令都能回指规范出处（证据先于结论）', () => {
    for (const command of COMMAND_REGISTRY) {
      expect(command.specRef.length, command.id).toBeGreaterThan(0);
    }
  });
});

describe('P0 命令清单（F-HKY-01 / K-03 的核对对象）', () => {
  it('P0 清单存在且都能在命令面板执行', () => {
    expect(P0_COMMAND_IDS.length).toBeGreaterThan(0);
    for (const id of P0_COMMAND_IDS) {
      const command = COMMAND_REGISTRY.find((entry) => entry.id === id);
      expect(command?.paletteInvokable, id).toBe(true);
    }
  });

  it('注册表完整性核对 0 issue：P0 命令 100% 有默认键位', () => {
    const report = validateKeybindingRegistry();
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.value.issues).toEqual([]);
    expect(report.value.p0WithDefaultBinding).toBe(report.value.p0CommandCount);
    expect(report.value.p0CommandCount).toBe(P0_COMMAND_IDS.length);
  });

  it('两个平台都参与扫描（K-06：W 形态增量并入同一张表）', () => {
    const report = validateKeybindingRegistry();
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.value.platforms).toEqual(['darwin', 'win32']);
  });
});

describe('危险命令与 palette-only（K-05 / §6.5 审批决定不设快捷键）', () => {
  it('危险命令清单存在，且全部为 palette-only', () => {
    expect(DANGER_COMMAND_IDS.length).toBeGreaterThan(0);
    for (const id of DANGER_COMMAND_IDS) {
      const command = COMMAND_REGISTRY.find((entry) => entry.id === id);
      expect(command?.keybindingPolicy, id).toBe('palette-only');
    }
  });

  it('危险命令不在默认键位表里出现', () => {
    const report = validateKeybindingRegistry();
    if (!report.ok) throw new Error('registry report rejected');
    const paletteOnly = COMMAND_REGISTRY.filter(
      (command) => command.keybindingPolicy === 'palette-only',
    ).map((command) => command.id);
    const kinds = report.value.issues.map((issue) => issue.kind);
    expect(kinds).not.toContain('palette_only_has_binding');
    expect(paletteOnly.length).toBeGreaterThan(0);
  });
});
