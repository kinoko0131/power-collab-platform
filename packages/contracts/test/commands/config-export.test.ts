/**
 * 键位配置导出/回读与速查表单测（判据 3）。
 * 规范依据：PRD F-HKY-03「配置可导出」「恢复默认即时生效」、spec/22 K-04「禁止手写第二份」、
 * F-HKY-04「速查表与实际注册表差集 0」。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  DEFAULT_KEYBINDINGS,
  DEFAULT_KEYBINDING_ROWS,
  KeybindingConfigSchema,
  buildKeybindingReferenceTable,
  createDefaultKeybindingConfig,
  detectKeybindingConflicts,
  findCommand,
  normalizeKeybindingConfig,
  parseKeybindingConfig,
  serializeKeybindingConfig,
  resolveChordForPlatform,
  serializeKeybindingReferenceTable,
  type KeybindingConfig,
} from '@aster/contracts';

const TRACE = 'trace-hky-config-export';

function ok<T>(result: { ok: true; value: T } | { ok: false; error: unknown }, context: string): T {
  if (!result.ok) throw new Error(`${context} 应当成功：${JSON.stringify(result.error)}`);
  return result.value;
}

function denied(
  result: { ok: boolean; error?: { code: string; details?: unknown } },
  reason: string,
) {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error?.code).toBe('ASTER-SETTINGS-INVALID');
  expect(result.error?.details).toMatchObject({ reason });
}

const sample: KeybindingConfig = KeybindingConfigSchema.parse({
  format: 'powercollab.keybindings',
  version: 1,
  platform: 'darwin',
  bindings: [
    { commandId: 'file.open', chord: 'mod+p', scope: 'global', source: 'default' },
    { commandId: 'chat.focusComposer', chord: 'mod+k', scope: 'chatPanel', source: 'default' },
    { commandId: 'palette.open', chord: 'mod+alt+shift+7', scope: 'global', source: 'user' },
  ],
});

describe('稳定序列化（导出物可比对的前提）', () => {
  it('同一配置两次导出逐字节相同', () => {
    const first = ok(serializeKeybindingConfig(sample, TRACE), '序列化');
    const second = ok(serializeKeybindingConfig(sample, TRACE), '序列化');

    expect(first).toBe(second);
    expect(first.endsWith('\n')).toBe(true);
  });

  it('绑定顺序与字段书写顺序都不影响导出文本（键序漂移不等于配置漂移）', () => {
    const reordered = KeybindingConfigSchema.parse({
      bindings: [...sample.bindings].reverse(),
      platform: 'darwin',
      version: 1,
      format: 'powercollab.keybindings',
    });

    expect(ok(serializeKeybindingConfig(reordered, TRACE), '序列化')).toBe(
      ok(serializeKeybindingConfig(sample, TRACE), '序列化'),
    );
  });

  it('导出 → 回读 → 再导出是幂等的（可被用户编辑后再导回）', () => {
    const text = ok(serializeKeybindingConfig(sample, TRACE), '序列化');
    const reread = ok(parseKeybindingConfig(text, TRACE), '回读');

    expect(reread).toEqual(ok(normalizeKeybindingConfig(sample, TRACE), '规范化'));
    expect(ok(serializeKeybindingConfig(reread, TRACE), '序列化')).toBe(text);
  });
});

describe('回读 fail-closed（导入不能成为绕过冲突检测的静默写入通道）', () => {
  it('非文本与非 JSON 各自给出可区分的拒绝原因', () => {
    denied(parseKeybindingConfig(undefined, TRACE), 'config_not_text');
    denied(parseKeybindingConfig('{"format":', TRACE), 'config_not_json');
  });

  it('手改坏的配置整体拒绝：未知字段、错版本、错格式名、非法键位', () => {
    const withUnknownTop = { ...sample, helperScript: 'rm -rf /' } as unknown as KeybindingConfig;
    denied(normalizeKeybindingConfig(withUnknownTop, TRACE), 'config_schema_rejected');

    const withUnknownBindingField = {
      ...sample,
      bindings: [
        {
          commandId: 'file.open',
          chord: 'mod+p',
          scope: 'global',
          source: 'default',
          silent: true,
        },
      ],
    };
    denied(normalizeKeybindingConfig(withUnknownBindingField, TRACE), 'config_schema_rejected');

    denied(normalizeKeybindingConfig({ ...sample, version: 2 }, TRACE), 'config_schema_rejected');
    denied(
      normalizeKeybindingConfig({ ...sample, format: 'vscode.keybindings' }, TRACE),
      'config_schema_rejected',
    );
    denied(
      normalizeKeybindingConfig(
        {
          ...sample,
          bindings: [{ commandId: 'file.open', chord: 'f13', scope: 'global', source: 'user' }],
        },
        TRACE,
      ),
      'config_schema_rejected',
    );
    denied(
      normalizeKeybindingConfig(
        {
          ...sample,
          bindings: [
            { commandId: 'file.open', chord: 'mod+enter', scope: 'approvalCard', source: 'user' },
          ],
        },
        TRACE,
      ),
      'config_schema_rejected',
    );
  });

  it('结构合法但语义非法（保留键 / 未注册命令）的导入物，冲突检测仍判阻断：两道闸门不互相替代', () => {
    const smuggled = KeybindingConfigSchema.parse({
      format: 'powercollab.keybindings',
      version: 1,
      platform: 'darwin',
      bindings: [
        { commandId: 'file.save', chord: 'cmd+q', scope: 'global', source: 'user' },
        { commandId: 'ghost.command', chord: 'mod+alt+9', scope: 'global', source: 'user' },
      ],
    });
    const report = ok(
      detectKeybindingConflicts({ bindings: smuggled.bindings, platform: 'darwin' }, TRACE),
      '扫描',
    );

    expect(report.blocked).toBe(true);
    expect(report.conflicts.map((conflict) => conflict.kind)).toEqual(
      expect.arrayContaining(['reserved_key', 'unknown_command']),
    );
  });
});

describe('恢复默认即时生效（PRD F-HKY-03）', () => {
  it('默认配置逐行等于注册表默认表，且两个平台都零冲突', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const config = createDefaultKeybindingConfig(platform);

      expect(config.bindings).toHaveLength(DEFAULT_KEYBINDINGS.length);
      expect(
        new Set(config.bindings.map((item) => `${item.commandId}|${item.chord}|${item.scope}`)),
      ).toEqual(
        new Set(DEFAULT_KEYBINDINGS.map((item) => `${item.commandId}|${item.chord}|${item.scope}`)),
      );

      const report = ok(
        detectKeybindingConflicts({ bindings: config.bindings, platform }, TRACE),
        '扫描',
      );
      expect(report.conflicts).toEqual([]);
      expect(report.blocked).toBe(false);
      expect(report.requiresConfirmation).toBe(false);

      const text = ok(serializeKeybindingConfig(config, TRACE), '序列化');
      expect(ok(parseKeybindingConfig(text, TRACE), '回读')).toEqual(config);
    }
  });

  it('用户改动不会污染默认表：默认表只读，恢复默认是重新取值', () => {
    const before = DEFAULT_KEYBINDINGS.map((item) => `${item.commandId}|${item.chord}`);
    const edited = KeybindingConfigSchema.parse({
      ...createDefaultKeybindingConfig('darwin'),
      bindings: [{ commandId: 'file.open', chord: 'mod+alt+9', scope: 'global', source: 'user' }],
    });

    expect(edited.bindings).toHaveLength(1);
    expect(DEFAULT_KEYBINDINGS.map((item) => `${item.commandId}|${item.chord}`)).toEqual(before);
  });
});

describe('速查表（K-04/F-HKY-04：与注册表差集 0，不存在手写第二份）', () => {
  it('行集合与默认键位注册表完全一致（双向差集为 0）', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const table = ok(buildKeybindingReferenceTable(platform, TRACE), '速查表');
      const identity = (commandId: string, chord: string, scope: string) =>
        `${commandId}|${chord}|${scope}`;

      const fromTable = new Set(
        table.rows.map((row) => identity(row.commandId, row.chord, row.scope)),
      );
      // 速查表按 K-04 输出平台解析后的实际键位，比较前先对注册表做同一次解析（口径唯一）
      const fromRegistry = new Set(
        DEFAULT_KEYBINDING_ROWS.map((row) =>
          identity(row.commandId, resolveChordForPlatform(row.chord, platform), row.scope),
        ),
      );

      expect([...fromTable].filter((item) => !fromRegistry.has(item))).toEqual([]);
      expect([...fromRegistry].filter((item) => !fromTable.has(item))).toEqual([]);
      expect(fromTable.size).toBe(DEFAULT_KEYBINDING_ROWS.length);
    }
  });

  it('每行都带 spec 出处与展示形态，标题只给 i18n key（渲染层自取文案）', () => {
    const table = ok(buildKeybindingReferenceTable('darwin', TRACE), '速查表');

    expect(table.rows.length).toBeGreaterThanOrEqual(40);
    for (const row of table.rows) {
      expect(row.specRef).toMatch(/^§6\.[125]/);
      expect(row.display.length).toBeGreaterThan(0);
      expect(row.titleKey).toMatch(/^command\./);
      expect(findCommand(row.commandId)?.titleKey).toBe(row.titleKey);
    }
  });

  it('平台参数非法时拒绝，不静默回退到某个平台', () => {
    denied(buildKeybindingReferenceTable('linux', TRACE), 'platform_invalid');
    denied(serializeKeybindingReferenceTable(undefined, TRACE), 'platform_invalid');
  });

  it('速查表导出文本稳定，且解析后仍是同一张表', () => {
    const first = ok(serializeKeybindingReferenceTable('darwin', TRACE), '序列化');
    const second = ok(serializeKeybindingReferenceTable('darwin', TRACE), '序列化');

    expect(first).toBe(second);
    expect(JSON.parse(first)).toMatchObject({ platform: 'darwin' });
    expect((JSON.parse(first) as { rows: unknown[] }).rows).toHaveLength(
      ok(buildKeybindingReferenceTable('darwin', TRACE), '速查表').rows.length,
    );
  });

  it('P0 命令全部可被命令面板调用（K-03）：速查表不是唯一入口', () => {
    const p0 = COMMAND_REGISTRY.filter((command) => command.priority === 'P0');

    expect(p0.length).toBeGreaterThan(0);
    for (const command of p0) {
      expect(command.paletteInvokable, command.id).toBe(true);
    }
  });
});
