/**
 * 键位语法、平台解析与保留键单测（spec/22 §6.1–§6.3、K-02、K-05）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  BARE_KEY_ALLOWLIST,
  ChordSchema,
  KEYBINDING_IME_CONSTRAINT,
  RESERVED_KEYBINDINGS,
  displayChord,
  findReservedBinding,
  normalizeKeyChord,
  parseKeyChord,
  resolveChordForPlatform,
  violatesBareKeyRule,
} from '@aster/contracts';

describe('键位语法规范化', () => {
  it('同一组合的不同写法归一到唯一字面量（序列化稳定性的前提）', () => {
    expect(normalizeKeyChord('Shift+Ctrl+A')).toBe('ctrl+shift+a');
    expect(normalizeKeyChord('  Cmd + Shift + P ')).toBe('cmd+shift+p');
    expect(normalizeKeyChord('Ctrl+ALT+q')).toBe('ctrl+alt+q');
  });

  it('修饰键写在基础键之后属非法组合：拒绝而不是重排（F-HKY-03「非法组合」必须可见）', () => {
    expect(normalizeKeyChord('ctrl+a+shift')).toBeNull();
  });

  it('非法组合被拒绝而不是被静默接受', () => {
    expect(parseKeyChord('ctrl+ctrl+c')).toBeNull();
    expect(parseKeyChord('super+c')).toBeNull();
    expect(parseKeyChord('ctrl+alt')).toBeNull();
    expect(parseKeyChord('')).toBeNull();
    expect(parseKeyChord('mod+cmd+k')).toBeNull();
    expect(ChordSchema.safeParse('ctrl+f13').success).toBe(false);
  });

  it('语法非法时 ChordSchema 拒绝，合法单键不因 K-02 被拒（判定只有一个出口）', () => {
    expect(ChordSchema.safeParse('tab').success).toBe(true);
    expect(ChordSchema.safeParse('k').success).toBe(true);
    expect(ChordSchema.safeParse('mod+shift+p').success).toBe(true);
  });

  it('残缺分隔符（空片段）判非法：不静默丢弃，否则两种字面量会悄悄等于同一键位', () => {
    expect(normalizeKeyChord('mod++p')).toBeNull();
    expect(normalizeKeyChord('mod+p+')).toBeNull();
    expect(normalizeKeyChord('+mod+p')).toBeNull();
  });
});

describe('平台解析（`mod` 别名）', () => {
  it('macOS 展开为 Cmd，Windows/Linux 展开为 Ctrl', () => {
    expect(resolveChordForPlatform('mod+shift+p', 'darwin')).toBe('cmd+shift+p');
    expect(resolveChordForPlatform('mod+shift+p', 'win32')).toBe('ctrl+shift+p');
  });

  it('两平台同键的行不被别名改写（spec/22 §6.1 Ctrl+Y / Ctrl+`）', () => {
    expect(resolveChordForPlatform('ctrl+y', 'darwin')).toBe('ctrl+y');
    expect(resolveChordForPlatform('ctrl+backtick', 'win32')).toBe('ctrl+backtick');
  });

  it('`mod` 与 `cmd` 别名在冲突比较前就收敛到同一形态（否则漏报）', () => {
    expect(resolveChordForPlatform('mod+u', 'darwin')).toBe(
      resolveChordForPlatform('cmd+u', 'darwin'),
    );
  });

  it('展示形态与 spec/22 表格一致（速查表只读这一份）', () => {
    expect(displayChord('mod+shift+p', 'darwin')).toBe('Cmd+Shift+P');
    expect(displayChord('mod+alt+slash', 'darwin')).toBe('Option+Cmd+/');
    expect(displayChord('mod+alt+slash', 'win32')).toBe('Ctrl+Alt+/');
    expect(displayChord('mod+arrowright', 'win32')).toBe('Ctrl+→');
    expect(displayChord('esc', 'darwin')).toBe('Esc');
  });
});

describe('K-02 单键白名单', () => {
  it('白名单外的无修饰单键判违规，白名单内不判', () => {
    expect(BARE_KEY_ALLOWLIST).toEqual(['tab', 'esc', 'enter', 'f1', 'f2', 'f3', 'f4']);
    expect(violatesBareKeyRule('k')).toBe(true);
    expect(violatesBareKeyRule('tab')).toBe(false);
    expect(violatesBareKeyRule('f4')).toBe(false);
    expect(violatesBareKeyRule('f5')).toBe(true);
    expect(violatesBareKeyRule('shift+k')).toBe(false);
  });
});

describe('spec/22 §6.3 保留键', () => {
  it('系统键只在 macOS 生效，不会被误推广到所有平台', () => {
    expect(findReservedBinding('cmd+q', 'darwin')?.owner).toBe('system');
    expect(findReservedBinding('mod+q', 'darwin')?.owner).toBe('system');
    expect(findReservedBinding('cmd+q', 'win32')).toBeUndefined();
  });

  it('调试键与编辑器通用键在两个平台都保留', () => {
    expect(findReservedBinding('f5', 'win32')?.owner).toBe('debug');
    expect(findReservedBinding('f12', 'darwin')?.owner).toBe('debug');
    expect(findReservedBinding('f4', 'win32')).toBeUndefined();
    expect(findReservedBinding('ctrl+c', 'win32')?.owner).toBe('editor');
  });

  it('保留表覆盖 §6.3 全部可枚举行，且逐条给出归属原因', () => {
    expect(RESERVED_KEYBINDINGS.length).toBeGreaterThanOrEqual(19);
    for (const rule of RESERVED_KEYBINDINGS) {
      expect(rule.reason.length, rule.chord).toBeGreaterThan(0);
      expect(rule.platforms.length).toBeGreaterThan(0);
    }
  });

  it('输入法组合键被如实登记为契约层不可判定（不假装已覆盖）', () => {
    expect(KEYBINDING_IME_CONSTRAINT.decidableInContract).toBe(false);
    expect(KEYBINDING_IME_CONSTRAINT.owner).toBe('ime');
  });
});
