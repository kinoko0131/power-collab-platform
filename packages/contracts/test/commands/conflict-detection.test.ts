/**
 * 键位冲突检测单测（判据 2 的检测面）。
 * 判定对象：spec/22 K-01（冲突须提示冲突对象）、K-02、K-05、§6.3 保留键、
 * PRD F-HKY-01（覆盖全部已注册键位、漏报 0）与 F-HKY-03（系统/内置/插件三类冲突）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYBINDINGS,
  detectKeybindingConflicts,
  keybindingConflictFingerprint,
  type Keybinding,
} from '@aster/contracts';

function binding(
  commandId: string,
  chord: string,
  scope: Keybinding['scope'] = 'global',
  source: Keybinding['source'] = 'user',
) {
  return { commandId, chord, scope, source };
}

function conflictsOf(input: unknown, traceId = 'conflict-test') {
  const result = detectKeybindingConflicts(input, traceId);
  if (!result.ok) throw new Error(`scan rejected: ${result.error.code} ${result.error.message}`);
  return result.value;
}

describe('冲突检测：输入边界', () => {
  it('非法输入返回登记过错误码的拒绝，而不是空冲突清单', () => {
    const result = detectKeybindingConflicts({ bindings: [], platform: 'plan9' }, 'conflict-test');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-SETTINGS-INVALID');
    expect(result.error.recoverActions.length).toBeGreaterThan(0);
  });

  it('未知字段被拒绝：冲突检测不接受"猜着解析"的输入（AGENTS §4.2）', () => {
    const result = detectKeybindingConflicts(
      { bindings: [binding('file.open', 'mod+p')], platform: 'darwin', extra: 1 },
      'conflict-test',
    );
    expect(result.ok).toBe(false);
  });

  it('结构非法的键位条目在扫描前就被拒绝', () => {
    const result = detectKeybindingConflicts(
      { bindings: [binding('file.open', 'super+p')], platform: 'darwin' },
      'conflict-test',
    );
    expect(result.ok).toBe(false);
  });
});

describe('冲突检测：同键位撞车进入待确认（K-01）', () => {
  it('同一键位绑两条命令 → requires_confirmation，并给出冲突对象', () => {
    const report = conflictsOf({
      bindings: [
        binding('file.open', 'mod+p', 'global', 'default'),
        binding('search.global', 'mod+p', 'global', 'user'),
      ],
      platform: 'darwin',
    });
    expect(report.requiresConfirmation).toBe(true);
    expect(report.blocked).toBe(false);
    const conflict = report.conflicts[0];
    expect(conflict?.kind).toBe('registry_duplicate');
    expect(conflict?.severity).toBe('requires_confirmation');
    expect(conflict?.rule).toBe('K-01');
    // 冲突对象必须可显示：K-01 要求"提示冲突对象"
    expect(conflict?.conflictingCommandId).toBe('file.open');
    expect(conflict?.chord).toBe('cmd+p');
  });

  it('候选键位撞车时判为 chord_claimed，且候选排在表尾（不会被当成既有绑定）', () => {
    const report = conflictsOf({
      bindings: [binding('file.open', 'mod+p', 'global', 'default')],
      platform: 'darwin',
      candidate: binding('search.global', 'mod+p'),
    });
    expect(report.conflicts.map((conflict) => conflict.kind)).toContain('chord_claimed');
    expect(report.requiresConfirmation).toBe(true);
    expect(report.scanned).toBe(2);
  });

  it('`mod` 别名与写死 `cmd` 在同一平台撞车（漏报 0）', () => {
    const report = conflictsOf({
      bindings: [
        binding('file.open', 'mod+p', 'global', 'default'),
        binding('search.global', 'cmd+p', 'global', 'user'),
      ],
      platform: 'darwin',
    });
    expect(report.conflicts.length).toBeGreaterThan(0);
  });

  it('同一命令的两条键位不互相构成冲突', () => {
    const report = conflictsOf({
      bindings: [
        binding('work.task.focus', 'mod+alt+1', 'workMode', 'default'),
        binding('work.task.focus', 'mod+alt+2', 'workMode', 'default'),
      ],
      platform: 'darwin',
    });
    expect(report.conflicts).toEqual([]);
  });

  it('上下文不重叠的同键位不算冲突（spec/22 §6.2 Cmd+K 仅面板生效）', () => {
    const report = conflictsOf({
      bindings: [
        binding('chat.focusComposer', 'mod+k', 'chatPanel', 'default'),
        binding('editor.deleteLine', 'mod+k', 'editor', 'plugin'),
      ],
      platform: 'darwin',
    });
    expect(
      report.conflicts.filter((conflict) => conflict.severity === 'requires_confirmation'),
    ).toEqual([]);
  });

  it('global 与任意上下文重叠：与 global 撞车仍判冲突', () => {
    const report = conflictsOf({
      bindings: [
        binding('file.open', 'mod+p', 'global', 'default'),
        binding('plugin.command', 'mod+p', 'editor', 'plugin'),
      ],
      platform: 'darwin',
    });
    expect(report.requiresConfirmation).toBe(true);
  });
});

describe('冲突检测：不可裁决的非法形态（blocking）', () => {
  it('§6.3 保留键为 blocking，不提供"替换"余地', () => {
    const report = conflictsOf({
      bindings: [binding('file.open', 'mod+p')],
      platform: 'darwin',
      candidate: binding('my.command', 'cmd+q'),
    });
    const reserved = report.conflicts.find((conflict) => conflict.kind === 'reserved_key');
    expect(reserved?.severity).toBe('blocking');
    expect(reserved?.rule).toBe('spec/22 §6.3');
    expect(report.blocked).toBe(true);
  });

  it('K-02：白名单外的无修饰单键判 blocking', () => {
    const report = conflictsOf({ bindings: [binding('my.command', 'k')], platform: 'win32' });
    expect(report.conflicts.map((conflict) => conflict.kind)).toContain('bare_key_not_allowed');
    expect(report.blocked).toBe(true);
  });

  it('K-05：危险命令绑无修饰单键判 blocking，带修饰键的组合放行', () => {
    const bare = conflictsOf({
      bindings: [binding('checkpoint.rollback', 'enter', 'diffView')],
      platform: 'darwin',
    });
    expect(bare.conflicts.map((conflict) => conflict.kind)).toContain('danger_bare_key');
    const combined = conflictsOf({
      bindings: [binding('checkpoint.rollback', 'mod+shift+r')],
      platform: 'darwin',
    });
    expect(combined.conflicts).toEqual([]);
  });

  it('未注册命令（spec/20 §7.3）判 blocking，插件不能凭空造命令', () => {
    const report = conflictsOf({
      bindings: [binding('ghost.command', 'mod+alt+u')],
      platform: 'darwin',
    });
    expect(report.conflicts.map((conflict) => conflict.kind)).toContain('unknown_command');
  });

  it('完全重复的登记行判 blocking（速查表不允许出现两行相同记录）', () => {
    const report = conflictsOf({
      bindings: [binding('file.open', 'mod+p'), binding('file.open', 'mod+p')],
      platform: 'darwin',
    });
    expect(report.conflicts.map((conflict) => conflict.kind)).toContain('duplicate_binding');
  });
});

describe('冲突检测：默认注册表自证', () => {
  it('默认键位表在两个平台都 0 冲突（F-HKY-01 漏报 0）', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const report = conflictsOf({ bindings: DEFAULT_KEYBINDINGS, platform });
      expect(report.conflicts, platform).toEqual([]);
      expect(report.scanned).toBe(DEFAULT_KEYBINDINGS.length);
    }
  });

  it('指纹由冲突集合决定：集合变化则指纹变化（陈旧票据可被识别）', () => {
    const base = {
      bindings: [binding('file.open', 'mod+p', 'global', 'default')],
      platform: 'darwin',
    } as const;
    const first = keybindingConflictFingerprint(
      conflictsOf({ ...base, candidate: binding('search.global', 'mod+p') }),
    );
    const second = keybindingConflictFingerprint(
      conflictsOf({ ...base, candidate: binding('terminal.toggle', 'mod+p') }),
    );
    expect(first).not.toBe(second);
    expect(first).toContain('cmd+p');
  });
});
