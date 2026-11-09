/**
 * 键位变更「提案 → 待确认 → 裁决 → 应用」行为单测（判据 2）。
 * 规范依据：spec/22 K-01（冲突不得静默覆盖，须给出冲突对象与替换/取消）、
 * PRD F-HKY-03（覆盖/保留/取消，异常态可见）。
 *
 * 这里断言的是**行为**而不是返回值形状：每一条都要落到「配置有没有被改」上。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYBINDINGS,
  KeybindingConfigSchema,
  KeybindingProposalSchema,
  applyKeybindingChange,
  detectKeybindingConflicts,
  isKeybindingProposalPending,
  proposeKeybindingChange,
  type Keybinding,
  type KeybindingConfig,
  type KeybindingProposal,
} from '@aster/contracts';

const TRACE = 'trace-hky-conflict-resolution';

function configFor(
  platform: 'darwin' | 'win32',
  bindings: readonly Keybinding[],
): KeybindingConfig {
  return KeybindingConfigSchema.parse({
    format: 'powercollab.keybindings',
    version: 1,
    platform,
    bindings,
  });
}

function binding(
  commandId: string,
  chord: string,
  scope: Keybinding['scope'] = 'global',
): Keybinding {
  return { commandId, chord, scope, source: 'user' };
}

/** 与默认表里所有键位都不撞的候选，用于「无冲突即可直接应用」的正向路径 */
const FREE_CHORD = 'mod+alt+shift+7';

function snapshot(config: KeybindingConfig): string {
  return JSON.stringify(config);
}

function propose(config: KeybindingConfig, candidate: Keybinding): KeybindingProposal {
  const result = proposeKeybindingChange({ config, candidate }, TRACE);
  if (!result.ok)
    throw new Error(
      `提案阶段不应失败：${result.error.code} ${JSON.stringify(result.error.details)}`,
    );
  return result.value;
}

describe('待确认状态（K-01 的第一条硬要求）', () => {
  it('候选键位撞已占用 → 提案进入 requires_confirmation，并点名冲突对象', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('palette.open', 'mod+p'));

    expect(proposal.status).toBe('requires_confirmation');
    expect(isKeybindingProposalPending(proposal)).toBe(true);
    expect(proposal.confirmation).not.toBeNull();
    expect(proposal.confirmation?.conflictingCommandIds).toEqual(['file.open']);
    expect(proposal.confirmation?.options).toEqual(['replace', 'keep', 'cancel']);
  });

  it('requires_confirmation 必然携带票据：缺票据的提案被 Schema 拒绝', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('palette.open', 'mod+p'));
    expect(proposal.confirmation).not.toBeNull();

    // 票据是待确认提案的数据载体，缺了它调用方就无从裁决 → 等价于允许无确认写入
    expect(KeybindingProposalSchema.safeParse({ ...proposal, confirmation: null }).success).toBe(
      false,
    );
    // 反之，不该有确认环节的提案偷偷带票据同样被拒
    const clean = propose(config, binding('file.open', FREE_CHORD, 'editor'));
    expect(
      KeybindingProposalSchema.safeParse({ ...clean, confirmation: proposal.confirmation }).success,
    ).toBe(false);
  });

  it('提案是纯判定：不改动传入配置（不存在"提案即覆盖"）', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const before = snapshot(config);

    propose(config, binding('palette.open', 'mod+p'));
    propose(config, binding('task.create', 'mod+q'));

    expect(snapshot(config)).toBe(before);
  });

  it('无冲突候选直接进入 applicable，不需要确认环节', () => {
    const proposal = propose(
      configFor('darwin', DEFAULT_KEYBINDINGS),
      binding('file.open', FREE_CHORD, 'editor'),
    );

    expect(proposal.status).toBe('applicable');
    expect(proposal.confirmation).toBeNull();
    expect(proposal.conflicts).toEqual([]);
  });
});

describe('无裁决不写入（不存在静默覆盖的代码路径）', () => {
  const conflictedConfig = (): KeybindingConfig => configFor('darwin', DEFAULT_KEYBINDINGS);

  it('待确认提案不带裁决直接应用 → ASTER-APPROVAL-REQUIRED，且配置逐字节不变', () => {
    const config = conflictedConfig();
    const before = snapshot(config);
    const proposal = propose(config, binding('palette.open', 'mod+p'));

    const result = applyKeybindingChange({ proposal, config }, TRACE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-APPROVAL-REQUIRED');
    expect(result.error.details).toMatchObject({
      reason: 'conflict_pending_confirmation',
      conflictCount: 1,
      conflictingCommandIds: 'file.open',
    });
    expect(snapshot(config)).toBe(before);
  });

  it('用户选「保留原有」→ 不写入，配置逐字节不变，状态可复核', () => {
    const config = conflictedConfig();
    const proposal = propose(config, binding('palette.open', 'mod+p'));
    const confirmation = proposal.confirmation;
    if (confirmation === null) throw new Error('待确认提案必须携带票据');

    const result = applyKeybindingChange(
      {
        proposal,
        config,
        decision: {
          action: 'keep',
          confirmationId: confirmation.confirmationId,
          fingerprint: confirmation.fingerprint,
        },
      },
      TRACE,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({ state: 'kept_existing', applied: false, displaced: [] });
    expect(snapshot(result.value.config)).toBe(snapshot(config));
  });

  it('用户取消 → 配置不变，且不会把候选塞进表里', () => {
    const config = conflictedConfig();
    const proposal = propose(config, binding('palette.open', 'mod+p'));
    const confirmation = proposal.confirmation;
    if (confirmation === null) throw new Error('待确认提案必须携带票据');

    const result = applyKeybindingChange(
      {
        proposal,
        config,
        decision: {
          action: 'cancel',
          confirmationId: confirmation.confirmationId,
          fingerprint: confirmation.fingerprint,
        },
      },
      TRACE,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state).toBe('cancelled');
    expect(
      result.value.config.bindings.some(
        (item) => item.commandId === 'palette.open' && item.chord === 'mod+p',
      ),
    ).toBe(false);
  });
});

describe('显式替换：覆盖发生且被登记', () => {
  it('裁决为 replace → 让位的既有绑定被剔除并回报，候选写入后不再有可确认冲突', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('palette.open', 'mod+p'));
    const confirmation = proposal.confirmation;
    if (confirmation === null) throw new Error('待确认提案必须携带票据');

    const result = applyKeybindingChange(
      {
        proposal,
        config,
        decision: {
          action: 'replace',
          confirmationId: confirmation.confirmationId,
          fingerprint: confirmation.fingerprint,
        },
      },
      TRACE,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state).toBe('applied');
    expect(result.value.applied).toBe(true);
    expect(result.value.displaced.map((item) => item.commandId)).toEqual(['file.open']);

    const after = result.value.config;
    expect(after.bindings.some((item) => item.commandId === 'file.open')).toBe(false);
    expect(after.bindings).toContainEqual({
      commandId: 'palette.open',
      chord: 'mod+p',
      scope: 'global',
      source: 'user',
    });

    // 替换后整表重扫：既不残留可确认冲突，也没有非法形态——"覆盖"是一次显式且被登记的改写
    const rescan = detectKeybindingConflicts(
      { bindings: after.bindings, platform: 'darwin' },
      TRACE,
    );
    expect(rescan.ok).toBe(true);
    if (!rescan.ok) return;
    expect(rescan.value.conflicts).toEqual([]);
    expect(rescan.value.requiresConfirmation).toBe(false);

    // 同一候选再提一次必须被判重（而不是悄悄再写一遍），这是"写入只有一条显式路径"的旁证
    expect(propose(after, binding('palette.open', 'mod+p')).status).toBe('rejected');
  });

  it('两个平台各自裁决：macOS 的票据不能用到 Windows 配置上', () => {
    const darwin = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(darwin, binding('palette.open', 'mod+p'));
    const win = configFor('win32', DEFAULT_KEYBINDINGS);

    const result = applyKeybindingChange(
      { proposal, config: win, decision: ticketOf(proposal) },
      TRACE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-APPROVAL-INVALID');
    expect(result.error.details).toMatchObject({ reason: 'platform_mismatch' });
  });
});

describe('票据防伪：换了冲突集合、换了身份、换了动作都不放行', () => {
  it('提案之后配置又被改过（新冲突加入）→ 指纹漂移，旧票据判陈旧', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('palette.open', 'mod+p'));

    const tampered = configFor('darwin', [
      ...DEFAULT_KEYBINDINGS,
      binding('file.save', 'mod+p', 'global'),
    ]);
    const result = applyKeybindingChange(
      { proposal, config: tampered, decision: ticketOf(proposal) },
      TRACE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-APPROVAL-INVALID');
    expect(result.error.details).toMatchObject({ reason: 'stale_conflict_set' });
  });

  it('伪造 confirmationId / 指纹 → 判票据身份不符', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('palette.open', 'mod+p'));

    const forged = applyKeybindingChange(
      {
        proposal,
        config,
        decision: {
          action: 'replace',
          confirmationId: 'confirm|whatever',
          fingerprint: proposal.fingerprint,
        },
      },
      TRACE,
    );
    expect(forged.ok).toBe(false);
    if (forged.ok) return;
    expect(forged.error.details).toMatchObject({ reason: 'ticket_identity_mismatch' });

    const wrongFingerprint = applyKeybindingChange(
      {
        proposal,
        config,
        decision: {
          action: 'replace',
          confirmationId: proposal.confirmation?.confirmationId ?? '',
          fingerprint: 'darwin|',
        },
      },
      TRACE,
    );
    expect(wrongFingerprint.ok).toBe(false);
  });

  it('UI 未提供的动作不能从后端走通（票据是双向约束）', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('palette.open', 'mod+p'));
    const confirmation = proposal.confirmation;
    if (confirmation === null) throw new Error('待确认提案必须携带票据');
    const narrowed: KeybindingProposal = {
      ...proposal,
      confirmation: { ...confirmation, options: ['replace', 'keep'] },
    };

    const result = applyKeybindingChange(
      { proposal: narrowed, config, decision: ticketOf(proposal, 'cancel') },
      TRACE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-APPROVAL-INVALID');
    expect(result.error.details).toMatchObject({ reason: 'decision_action_not_offered' });
  });

  it('没有冲突的提案携带票据 → 判伪造确认上下文', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('file.open', FREE_CHORD, 'editor'));

    const result = applyKeybindingChange(
      {
        proposal,
        config,
        decision: { action: 'replace', confirmationId: 'x', fingerprint: proposal.fingerprint },
      },
      TRACE,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details).toMatchObject({ reason: 'decision_without_confirmation' });
  });
});

describe('规则拒绝：不可确认的键位不是「等用户点一下」就能写', () => {
  it('保留键（spec/22 §6.3）→ ASTER-POLICY-DENIED', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('file.save', 'cmd+q'));
    expect(proposal.status).toBe('rejected');

    const result = applyKeybindingChange({ proposal, config }, TRACE);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ASTER-POLICY-DENIED');
    expect(result.error.details).toMatchObject({ chord: 'cmd+q' });
  });

  it('未注册命令（spec/20 §7.3）与 K-02 裸键同样被拦在写入之前', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);

    for (const candidate of [
      binding('unknown.nope.command', 'mod+alt+9'),
      binding('file.open', 'k', 'editor'),
    ]) {
      const proposal = propose(config, candidate);
      expect(proposal.status).toBe('rejected');
      const result = applyKeybindingChange({ proposal, config }, TRACE);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('ASTER-POLICY-DENIED');
    }
  });

  it('非法输入在提案阶段就返回错误信封，不产出可用提案', () => {
    const bad = proposeKeybindingChange(
      { config: configFor('darwin', DEFAULT_KEYBINDINGS), candidate: { commandId: 'file.open' } },
      TRACE,
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.code).toBe('ASTER-SETTINGS-INVALID');

    const badApply = applyKeybindingChange({ proposal: null, config: null }, TRACE);
    expect(badApply.ok).toBe(false);
  });

  it('上下文不重叠的同一物理键位（§6.2 Cmd+K 批注）可直接应用，不必让用户二选一', () => {
    const config = configFor('darwin', DEFAULT_KEYBINDINGS);
    const proposal = propose(config, binding('completion.accept', 'mod+k', 'editor'));

    expect(proposal.status).toBe('applicable');
    const result = applyKeybindingChange({ proposal, config }, TRACE);
    expect(result.ok).toBe(true);
  });
});

function ticketOf(proposal: KeybindingProposal, action: 'replace' | 'keep' | 'cancel' = 'replace') {
  const confirmation = proposal.confirmation;
  if (confirmation === null) throw new Error('提案未携带票据');
  return {
    action,
    confirmationId: confirmation.confirmationId,
    fingerprint: confirmation.fingerprint,
  };
}
