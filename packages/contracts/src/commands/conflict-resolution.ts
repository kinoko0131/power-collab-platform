/**
 * 键位变更的「提案 → 待确认 → 裁决 → 应用」状态机（判据 2 的行为实现）。
 * 规范依据：spec/22 K-01「用户自定义键位冲突时不得静默覆盖；提示冲突对象并提供替换/取消」、
 * PRD F-HKY-03「冲突时提供覆盖/保留/取消」「恢复默认即时生效」。
 *
 * 为什么必须三段式而不是"检测到一个布尔再由调用方决定写不写"：
 * 只要写入路径允许在没有用户裁决的情况下发生，K-01 就是建议而非约束。
 * 这里把"写入"唯一入口做成 `applyKeybindingChange`，并要求它接受一张
 * 与冲突集合逐字节对齐的裁决票据；票据缺失或指纹不符一律拒绝且不改配置。
 *
 * 为什么 confirmationId 与 fingerprint 是两个字段：前者锚定「候选键位」（哪条绑定在请求写入），
 * 后者锚定「冲突集合」（当时有几条、和谁撞）。只校验其一，都能拿另一处的旧票据蒙过一次变更；
 * 两处都对齐才等价于"用户确实在这个冲突集合上表过态"。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { createAppError, type ErrorCode } from '../errors.js';
import type { IpcResult } from '../result.js';
import {
  KeybindingBaseSchema,
  KeybindingConfigSchema,
  type Keybinding,
  type KeybindingConfig,
} from './keybinding-schema.js';
import type { KeybindingPlatform } from './key-chord.js';
import { KeybindingPlatformSchema } from './key-chord.js';
import {
  KeybindingConflictSchema,
  keybindingConflictFingerprint,
  type KeybindingConflict,
} from './conflict-detection.js';
import { detectKeybindingConflicts } from './conflict-detection.js';

/** 未确认就想写入：语义等同"需要人工确认"，复用已登记码，details 标注具体上下文 */
export const KEYBINDING_CONFIRMATION_REQUIRED_CODE: ErrorCode = 'ASTER-APPROVAL-REQUIRED';
/** 票据与冲突集合不符（陈旧、伪造、跨提案复用） */
export const KEYBINDING_TICKET_INVALID_CODE: ErrorCode = 'ASTER-APPROVAL-INVALID';
/** 结构非法的键位（保留键 / K-02 单键 / K-05 危险命令绑单键 / 未注册命令） */
export const KEYBINDING_RULE_REJECTED_CODE: ErrorCode = 'ASTER-POLICY-DENIED';

export const KEYBINDING_PROPOSAL_STATUSES = [
  'applicable',
  'requires_confirmation',
  'rejected',
] as const;
export const KeybindingProposalStatusSchema = z.enum(KEYBINDING_PROPOSAL_STATUSES);
export type KeybindingProposalStatus = z.infer<typeof KeybindingProposalStatusSchema>;

/** K-01 的"替换/取消" + PRD F-HKY-03 的"覆盖/保留/取消"，取二者并集：replace/keep/cancel */
export const KEYBINDING_DECISIONS = ['replace', 'keep', 'cancel'] as const;
export const KeybindingDecisionActionSchema = z.enum(KEYBINDING_DECISIONS);
export type KeybindingDecisionAction = z.infer<typeof KeybindingDecisionActionSchema>;

/**
 * 变更结果状态。只登记"确实发生过的结局"：
 * 拒绝与待确认都以 AppError 返回（配置未变），不占状态位，避免出现无人可达的状态枚举。
 */
export const KEYBINDING_CHANGE_STATES = ['applied', 'kept_existing', 'cancelled'] as const;
export const KeybindingChangeStateSchema = z.enum(KEYBINDING_CHANGE_STATES);
export type KeybindingChangeState = z.infer<typeof KeybindingChangeStateSchema>;

const ConfirmationSchema = z
  .object({
    confirmationId: z.string().min(1),
    fingerprint: z.string().min(1),
    /** UI 必须按此清单渲染按钮；不在清单内的动作无法被后端接受 */
    options: z.array(KeybindingDecisionActionSchema).min(2),
    conflictingCommandIds: z.array(z.string()).min(1),
  })
  .strict();
export type KeybindingConfirmation = z.infer<typeof ConfirmationSchema>;

const ProposalShapeSchema = z
  .object({
    platform: KeybindingPlatformSchema,
    candidate: KeybindingBaseSchema,
    status: KeybindingProposalStatusSchema,
    conflicts: z.array(KeybindingConflictSchema),
    fingerprint: z.string().min(1),
    /** 待确认状态的数据载体：status 为 requires_confirmation 时必须非 null */
    confirmation: ConfirmationSchema.nullable(),
  })
  .strict();

export const KeybindingProposalSchema = ProposalShapeSchema.superRefine((proposal, ctx) => {
  // 待确认必须带票据材料；否则调用方无法构造合法裁决，等同于允许无确认写入
  if (proposal.status === 'requires_confirmation' && proposal.confirmation === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'K-01：requires_confirmation 提案必须携带确认票据',
      path: ['confirmation'],
    });
  }
  if (proposal.status !== 'requires_confirmation' && proposal.confirmation !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '非待确认提案不得携带确认票据',
      path: ['confirmation'],
    });
  }
});
export type KeybindingProposal = z.infer<typeof KeybindingProposalSchema>;

const DecisionSchema = z
  .object({
    action: KeybindingDecisionActionSchema,
    confirmationId: z.string().min(1),
    fingerprint: z.string().min(1),
  })
  .strict();
export type KeybindingDecision = z.infer<typeof DecisionSchema>;

const ProposalInputSchema = z
  .object({ config: KeybindingConfigSchema, candidate: KeybindingBaseSchema })
  .strict();

export type KeybindingApplyResult = {
  readonly state: KeybindingChangeState;
  /** 应用后的配置；未确认/取消/拒绝时与原配置逐字节相同 */
  readonly config: KeybindingConfig;
  readonly applied: boolean;
  /** 因"替换"而失去键位的既有绑定，供 UI 复显与审计 */
  readonly displaced: readonly Keybinding[];
};

/** 候选键位的规范化身份串：确认票据的第一处锚点 */
function candidateIdentity(binding: Keybinding, platform: KeybindingPlatform): string {
  return `${platform}:${binding.commandId}:${binding.chord}:${binding.scope}`;
}

function rejected(
  reason: ErrorCode,
  traceId: string,
  detail: string,
): IpcResult<KeybindingApplyResult> {
  return { ok: false, error: createAppError(reason, traceId, { reason: detail }) };
}

/**
 * 生成键位变更提案：只做判定与登记，绝不触碰 config。
 * 这一步的存在就是"待确认"状态本身——提案是纯数据，可以被丢弃、被重放校验、被裁决。
 */
export function proposeKeybindingChange(
  input: unknown,
  traceId: string,
): IpcResult<KeybindingProposal> {
  const parsed = ProposalInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: createAppError('ASTER-SETTINGS-INVALID', traceId, {
        reason: 'proposal_input_invalid',
        detail: parsed.error.issues[0]?.message ?? 'unparsable proposal input',
      }),
    };
  }
  const { config, candidate } = parsed.data;
  const scan = detectKeybindingConflicts(
    { bindings: config.bindings, platform: config.platform, candidate },
    traceId,
  );
  if (!scan.ok) return { ok: false, error: scan.error };

  const report = scan.value;
  const blocking = report.conflicts.filter((conflict) => conflict.severity === 'blocking');
  const confirmable = report.conflicts.filter(
    (conflict) => conflict.severity === 'requires_confirmation',
  );
  const fingerprint = keybindingConflictFingerprint(report);
  const status: KeybindingProposalStatus =
    blocking.length > 0
      ? 'rejected'
      : confirmable.length > 0
        ? 'requires_confirmation'
        : 'applicable';
  const confirmation =
    status === 'requires_confirmation'
      ? {
          confirmationId: `confirm|${candidateIdentity(candidate, config.platform)}`,
          fingerprint,
          options: KEYBINDING_DECISIONS,
          conflictingCommandIds: confirmable
            .map((conflict) => conflict.conflictingCommandId)
            .filter((id): id is string => id !== null),
        }
      : null;

  return {
    ok: true,
    traceId,
    value: KeybindingProposalSchema.parse({
      platform: config.platform,
      candidate,
      status,
      conflicts: report.conflicts,
      fingerprint,
      confirmation,
    }),
  };
}

/** 提案是否处于待确认状态（UI 用它在没有票据时禁用"保存"） */
export function isKeybindingProposalPending(proposal: KeybindingProposal): boolean {
  return proposal.status === 'requires_confirmation';
}

/** 由冲突条目的 bindingIndex 取出"因替换而失去键位"的既有绑定 */
function displacedFromConflicts(
  config: KeybindingConfig,
  conflicts: readonly KeybindingConflict[],
): Keybinding[] {
  const indices = new Set<number>();
  for (const conflict of conflicts) {
    if (conflict.severity !== 'requires_confirmation') continue;
    indices.add(conflict.bindingIndex);
  }
  return config.bindings.filter((_binding, index) => indices.has(index));
}

/** 绑定身份三元组：替换时按身份精确剔除，不按索引（索引会随配置变更漂移） */
function bindingIdentity(binding: Keybinding): string {
  return `${binding.commandId}|${binding.chord}|${binding.scope}`;
}

const ApplyInputSchema = z
  .object({
    proposal: KeybindingProposalSchema,
    config: KeybindingConfigSchema,
    decision: DecisionSchema.optional(),
  })
  .strict();

/**
 * 应用键位变更（唯一写入入口）。
 * 拒绝路径全部返回错误信封且不改配置，因此"静默覆盖"在本函数里不存在代码路径。
 */
export function applyKeybindingChange(
  input: unknown,
  traceId: string,
): IpcResult<KeybindingApplyResult> {
  const parsed = ApplyInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: createAppError('ASTER-SETTINGS-INVALID', traceId, {
        reason: 'apply_input_invalid',
        detail: parsed.error.issues[0]?.message ?? 'unparsable apply input',
      }),
    };
  }
  const { proposal, config, decision } = parsed.data;

  // 提案与实际写入的配置必须同平台：把 macOS 的票据用到 Windows 配置上等于绕过冲突检测
  if (proposal.platform !== config.platform) {
    return rejected(KEYBINDING_TICKET_INVALID_CODE, traceId, 'platform_mismatch');
  }

  if (proposal.status === 'rejected') {
    const first: KeybindingConflict | undefined = proposal.conflicts.find(
      (conflict) => conflict.severity === 'blocking',
    );
    return {
      ok: false,
      error: createAppError(KEYBINDING_RULE_REJECTED_CODE, traceId, {
        reason: 'keybinding_rule_rejected',
        rule: first?.rule ?? 'unknown',
        conflictKind: first?.kind ?? 'unknown_command',
        chord: first?.chord ?? proposal.candidate.chord,
      }),
    };
  }

  // 重算冲突：配置在提案之后被改过时，指纹必然漂移，旧票据不得驱动新的写入
  const rescan = detectKeybindingConflicts(
    { bindings: config.bindings, platform: config.platform, candidate: proposal.candidate },
    traceId,
  );
  if (!rescan.ok) return { ok: false, error: rescan.error };
  if (keybindingConflictFingerprint(rescan.value) !== proposal.fingerprint) {
    return rejected(KEYBINDING_TICKET_INVALID_CODE, traceId, 'stale_conflict_set');
  }

  const pending = proposal.status === 'requires_confirmation';
  if (pending && decision === undefined) {
    // K-01 的核心断言：无用户裁决时不写入，配置原样返回
    const conflicting = proposal.conflicts
      .map((conflict) => conflict.conflictingCommandId)
      .filter((id): id is string => id !== null);
    return {
      ok: false,
      error: createAppError(KEYBINDING_CONFIRMATION_REQUIRED_CODE, traceId, {
        reason: 'conflict_pending_confirmation',
        conflictCount: conflicting.length,
        conflictingCommandIds: conflicting.join(','),
      }),
    };
  }
  if (decision !== undefined) {
    // 无冲突的提案没有确认环节，此时携带票据说明调用方在伪造确认上下文
    const confirmation = proposal.confirmation;
    if (confirmation === null) {
      return rejected(KEYBINDING_TICKET_INVALID_CODE, traceId, 'decision_without_confirmation');
    }
    if (
      decision.confirmationId !== confirmation.confirmationId ||
      decision.fingerprint !== confirmation.fingerprint
    ) {
      return rejected(KEYBINDING_TICKET_INVALID_CODE, traceId, 'ticket_identity_mismatch');
    }
    if (!confirmation.options.includes(decision.action)) {
      return rejected(KEYBINDING_TICKET_INVALID_CODE, traceId, 'decision_action_not_offered');
    }
  }

  const action: KeybindingDecisionAction = decision?.action ?? 'replace';
  if (action === 'keep' || action === 'cancel') {
    return {
      ok: true,
      traceId,
      value: {
        state: action === 'keep' ? 'kept_existing' : 'cancelled',
        config,
        applied: false,
        displaced: [],
      },
    };
  }

  const displaced = pending ? displacedFromConflicts(config, rescan.value.conflicts) : [];
  const removed = new Set(displaced.map(bindingIdentity));
  const kept = config.bindings.filter((binding) => !removed.has(bindingIdentity(binding)));
  return {
    ok: true,
    traceId,
    value: {
      state: 'applied',
      config: KeybindingConfigSchema.parse({
        ...config,
        bindings: [...kept, proposal.candidate],
      }),
      applied: true,
      displaced,
    },
  };
}
