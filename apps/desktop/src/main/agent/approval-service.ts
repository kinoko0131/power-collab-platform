/**
 * 审批应答服务（K1，spec/12 §5.8）。
 *
 * 关键约束：
 * - 窗口 300s，超时按拒绝处理（fail-closed），绝不默认同意；
 * - 只允许 once | task，禁止 project 级；R3 只允许 once；
 * - 同一审批只能应答一次，重放返回 ASTER-APPROVAL-REPLAY；
 * - 无窗口/无应答者时当场拒绝，不进入等待；
 * - 只推送 approval.requested（K2 事件清单没有 approval.decided），
 *   决定结果通过 agent.approve 的响应同步，不发明前端不认识的事件名。
 *
 * 作者：Sam（@sam）
 */
import {
  createAppError,
  type AgentApproveRequest,
  type AgentEventName,
  type ApprovalDecision,
  type ApprovalScope,
} from '@aster/contracts';
import type { AgentEventInput } from './event-hub.js';

export const APPROVAL_TIMEOUT_MS = 300_000;

export type ApprovalRisk = 'R0' | 'R1' | 'R2' | 'R3';

/** 由未来 Agent 工具批次在发起敏感工具调用时构造（M2 接线后启用）。 */
export interface ApprovalRequestSpec {
  readonly approvalId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
  readonly callId: string;
  readonly risk: ApprovalRisk;
  readonly policy: 'always' | 'once' | 'never' | 'unknown';
  readonly scopes: readonly ApprovalScope[];
  readonly preview: string;
  /** 审批针对的工具名；渲染层展示与审计回溯都依赖该事实 */
  readonly tool?: string;
  /** 计划步骤 ID；工具循环固定 step_01，预留给后续多步骤计划 */
  readonly stepId?: string;
}

/** 审批结算审计记录：谁在何时对哪个调用做了何种决定，全部来自单一结算点。 */
export interface ApprovalAuditRecord {
  readonly event: 'agent.approval';
  readonly approvalId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
  readonly callId: string;
  readonly tool: string;
  readonly stepId: string;
  readonly risk: ApprovalRisk;
  readonly decision: 'allowed' | 'denied';
  readonly scope: ApprovalScope;
  readonly reason: string;
  readonly decidedBy: 'user' | 'timeout' | 'policy';
  readonly decidedAt: number;
}

export interface ApprovalOutcome {
  readonly decision: 'allowed' | 'denied';
  readonly scope: ApprovalScope;
  readonly reason: string;
  readonly decidedBy: 'user' | 'timeout' | 'policy';
  readonly expiresAt: number;
  readonly consumed: boolean;
}

export interface ApprovalDecisionResult {
  readonly ok: true;
  readonly expiresAt: number;
}

/** handlers 只需该能力；便于单测替换与未来 K3 服务实现。 */
export interface ApprovalGateway {
  decide(input: AgentApproveRequest, traceId: string): ApprovalDecisionResult;
  ask(spec: ApprovalRequestSpec): Promise<ApprovalOutcome>;
  abortAll(reason: string): void;
  /** 用户取消回合：立即结算该回合的悬挂审批，避免 waiter 挂到 300s */
  cancelTask?(sessionId: string, turnId: string): void;
}

export interface ApprovalServiceOptions {
  readonly emit: (input: AgentEventInput) => unknown;
  /**
   * 运行时事件发射器（可选）：装配根注入后，审批停点以
   * `tool.approval_required` 这一 runtime 事件名发射，再由事件中心投影为
   * `approval.requested`；未注入时退回 11 类直发，兼容既有测试。
   */
  readonly emitRuntime?: (name: AgentEventName, input: Omit<AgentEventInput, 'type'>) => unknown;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /** 新审批入队前判断是否存在可应答窗口；无窗口必须立即拒绝 */
  readonly hasAnswerer: () => boolean;
  readonly schedule?: (callback: () => void, delayMs: number) => unknown;
  readonly cancel?: (handle: unknown) => void;
  /** 审批结算审计出口；允许/拒绝都在同一处落记录，禁止静默跳过 */
  readonly audit?: (record: ApprovalAuditRecord) => void;
}

interface PendingApproval {
  readonly spec: ApprovalRequestSpec;
  readonly expiresAt: number;
  readonly resolve: (outcome: ApprovalOutcome) => void;
  timer: unknown;
  settled: boolean;
  outcome?: ApprovalOutcome;
}

function mapDecisionToEvent(decision: ApprovalDecision): 'allowed' | 'denied' {
  return decision === 'approved' ? 'allowed' : 'denied';
}

function truncatePreview(preview: string): string {
  return preview.length > 512 ? `${preview.slice(0, 512)}…` : preview;
}

export class ApprovalService implements ApprovalGateway {
  readonly #emit: ApprovalServiceOptions['emit'];
  readonly #emitRuntime: ApprovalServiceOptions['emitRuntime'];
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #hasAnswerer: () => boolean;
  readonly #schedule: (callback: () => void, delayMs: number) => unknown;
  readonly #cancel: (handle: unknown) => void;
  readonly #audit: ApprovalServiceOptions['audit'];
  readonly #pending = new Map<string, PendingApproval>();

  constructor(options: ApprovalServiceOptions) {
    this.#emit = options.emit;
    this.#emitRuntime = options.emitRuntime;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? APPROVAL_TIMEOUT_MS;
    this.#hasAnswerer = options.hasAnswerer;
    this.#schedule =
      options.schedule ??
      ((callback, delayMs) => {
        const handle = setTimeout(callback, delayMs);
        // 主进程退出时不因审批定时器悬挂
        (handle as { unref?: () => void }).unref?.();
        return handle;
      });
    this.#cancel =
      options.cancel ??
      ((handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
    this.#audit = options.audit;
  }

  async ask(spec: ApprovalRequestSpec): Promise<ApprovalOutcome> {
    const expiresAt = this.#now() + this.#timeoutMs;
    return new Promise<ApprovalOutcome>((resolve) => {
      const record = this.#createRecord(spec, expiresAt, resolve);
      const packet = {
        sessionId: spec.sessionId,
        turnId: spec.turnId,
        traceId: spec.traceId,
        payload: {
          approvalId: spec.approvalId,
          // 单档审批直接用唯一值；双档时默认 once（更保守，frontend 可显式改选 task）
          scope: spec.scopes.includes('once') ? 'once' : 'task',
          scopes: [...spec.scopes],
          deadlineMs: this.#timeoutMs,
          risk: spec.risk,
          preview: truncatePreview(spec.preview),
          // 渲染层据此构造审批卡与审计记录；缺失时由前端按不合法形状丢弃
          tool: spec.tool,
          callId: spec.callId,
          stepId: spec.stepId,
        },
      };
      if (this.#emitRuntime !== undefined) {
        // 审批停点的真实 runtime 发射点：事件中心负责投影为 approval.requested
        this.#emitRuntime('tool.approval_required', packet);
      } else {
        this.#emit({ type: 'approval.requested', ...packet });
      }

      // 策略为 never/unknown、无可用 scope、无应答窗口：当场拒绝，不留下悬挂 Promise
      const immediateReason =
        spec.policy === 'never' || spec.policy === 'unknown'
          ? `policy-${spec.policy}`
          : spec.scopes.length === 0
            ? 'no-scope'
            : !this.#hasAnswerer()
              ? 'no-answerer'
              : null;
      if (immediateReason !== null) {
        void this.#settle(record, {
          decision: 'denied',
          scope: 'once',
          reason: immediateReason,
          decidedBy: 'policy',
          expiresAt,
          consumed: false,
        });
        return;
      }

      record.timer = this.#schedule(() => {
        if (record.settled) return;
        void this.#settle(record, {
          decision: 'denied',
          scope: 'once',
          reason: 'timeout',
          decidedBy: 'timeout',
          expiresAt,
          consumed: false,
        });
      }, this.#timeoutMs);
    });
  }

  decide(input: AgentApproveRequest, traceId: string): ApprovalDecisionResult {
    const record = this.#pending.get(input.approvalId);
    if (record === undefined) {
      throw createAppError('ASTER-APPROVAL-INVALID', traceId, {
        reason: 'unknown-approval',
      });
    }
    if (record.settled) {
      throw createAppError('ASTER-APPROVAL-REPLAY', traceId, {
        reason: 'already-decided',
      });
    }
    if (this.#now() >= record.expiresAt) {
      // 定时器尚未触发但已过期：按过期结算，避免窗口外应答被接受
      void this.#settle(record, {
        decision: 'denied',
        scope: 'once',
        reason: 'timeout',
        decidedBy: 'timeout',
        expiresAt: record.expiresAt,
        consumed: false,
      });
      throw createAppError('ASTER-APPROVAL-EXPIRED', traceId, {
        reason: 'expired',
      });
    }
    if (!record.spec.scopes.includes(input.scope)) {
      throw createAppError('ASTER-APPROVAL-INVALID', traceId, {
        reason: 'scope-not-allowed',
      });
    }
    if (record.spec.risk === 'R3' && input.scope === 'task') {
      // R3（不可逆高风险）只允许单次授权，不能被 task 级复用
      throw createAppError('ASTER-APPROVAL-INVALID', traceId, {
        reason: 'r3-requires-once',
      });
    }

    const decision = mapDecisionToEvent(input.decision);
    const outcome: ApprovalOutcome = {
      decision,
      scope: input.scope,
      reason: input.reason ?? (decision === 'allowed' ? 'user-approved' : 'user-denied'),
      decidedBy: 'user',
      expiresAt: record.expiresAt,
      // once 授权被本次调用消费；task 授权保留到任务结束
      consumed: decision === 'allowed' && input.scope === 'once',
    };
    void this.#settle(record, outcome);
    return { ok: true, expiresAt: record.expiresAt };
  }

  /** 窗口关闭/退出时统一拒绝所有悬挂审批（fail-closed）。 */
  abortAll(reason: string): void {
    for (const record of this.#pending.values()) {
      if (record.settled) continue;
      void this.#settle(record, {
        decision: 'denied',
        scope: 'once',
        reason,
        decidedBy: 'policy',
        expiresAt: record.expiresAt,
        consumed: false,
      });
    }
  }

  /**
   * 取消回合时释放该回合的审批 waiter。
   * 只结算 Promise，不改变事件清单；调用方据 `reason=task-cancelled` 跳过迟到写状态。
   */
  cancelTask(sessionId: string, turnId: string): void {
    for (const record of this.#pending.values()) {
      if (record.settled) continue;
      if (record.spec.sessionId !== sessionId || record.spec.turnId !== turnId) continue;
      void this.#settle(record, {
        decision: 'denied',
        scope: 'once',
        reason: 'task-cancelled',
        decidedBy: 'policy',
        expiresAt: record.expiresAt,
        consumed: false,
      });
    }
  }

  #createRecord(
    spec: ApprovalRequestSpec,
    expiresAt: number,
    resolve: (outcome: ApprovalOutcome) => void,
  ): PendingApproval {
    const record: PendingApproval = {
      spec,
      expiresAt,
      resolve,
      timer: null,
      settled: false,
    };
    this.#pending.set(spec.approvalId, record);
    return record;
  }

  async #settle(record: PendingApproval, outcome: ApprovalOutcome): Promise<void> {
    if (record.settled) return;
    record.settled = true;
    record.outcome = outcome;
    if (record.timer !== null) {
      this.#cancel(record.timer);
      record.timer = null;
    }
    // 审计与结算同点：允许/拒绝/超时/策略拒绝都留痕；审计异常不影响回合收口
    try {
      this.#audit?.({
        event: 'agent.approval',
        approvalId: record.spec.approvalId,
        sessionId: record.spec.sessionId,
        turnId: record.spec.turnId,
        traceId: record.spec.traceId,
        callId: record.spec.callId,
        tool: record.spec.tool ?? 'unknown',
        stepId: record.spec.stepId ?? 'unknown',
        risk: record.spec.risk,
        decision: outcome.decision,
        scope: outcome.scope,
        reason: outcome.reason,
        decidedBy: outcome.decidedBy,
        decidedAt: this.#now(),
      });
    } catch {
      // 审计落盘失败不得把审批结果变成二次失败；调用方仍按原决定继续
    }
    // K2 事件清单没有 approval.decided：审批结果通过 agent.approve 的响应同步，
    // 这里只结算 Promise，不再额外推事件，避免发明 K2 不认识的事件名。
    record.resolve(outcome);
  }
}
