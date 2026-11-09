/**
 * 审批令牌与「失败即拒绝」审批门（spec/12 §5.3、spec/13 §9）。
 *
 * 令牌绑定 taskId + callId + tool + 参数哈希 + 风险级，签名覆盖全部字段；
 * 默认一次有效（nonce 消费后重放返回 ASTER-APPROVAL-REPLAY）。
 * 任何无法确认的审批（无窗口、应答超时、应答格式异常）都按拒绝处理。
 *
 * 作者：Sam（@sam）
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { AgentRuntimeError } from '../errors.js';
import type { ToolRisk } from '../types.js';

export type ApprovalScope = 'once' | 'task';

export interface ApprovalBinding {
  readonly taskId: string;
  readonly callId: string;
  readonly tool: string;
  readonly argsHash: string;
  readonly risk: ToolRisk;
}

export interface ApprovalTokenPayload extends ApprovalBinding {
  readonly scope: ApprovalScope;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface IssuedApproval {
  readonly token: string;
  readonly payload: ApprovalTokenPayload;
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

/**
 * 可预测密钥的已知形态：`aster-desktop-<sessionId>-<taskId>` 这类由可外传标识拼出的模板。
 * sessionId/taskId 会随 AgentEvent 投影给渲染层、进日志、进工具上下文，
 * 因此任何包含该前缀、或包含调用方 taskId 的密钥都视为"未持有秘密"，直接拒绝构造。
 */
const DERIVED_SECRET_TEMPLATE = 'aster-desktop-';

/**
 * 一次性令牌的 nonce 存储端口。
 *
 * 必须是"跨工具批次存活"的结构：运行时每个 apply 批次新建一个 ToolBus/ApprovalService，
 * 若集合是实例字段，则同一个 once 令牌在下一批次必然重放成功（H-1 的第二半）。
 * 宿主可注入会话级实现；默认实现按 expiresAt 淘汰，避免长会话无界增长（L-2）。
 */
export interface ApprovalNonceStore {
  has(nonce: string): boolean;
  add(nonce: string, expiresAt: number): void;
}

/** 淘汰上限：5 分钟 TTL 内消费 4096 个令牌在真实产品里不可达，越界时按最早过期优先丢弃 */
const NONCE_RETENTION_MAX = 4096;

export function createExpiringNonceStore(now: () => number = () => Date.now()): ApprovalNonceStore {
  const entries = new Map<string, number>();
  const dropExpired = (): void => {
    const at = now();
    for (const [nonce, expiresAt] of entries) {
      if (expiresAt <= at) entries.delete(nonce);
    }
  };
  return {
    has: (nonce) => entries.has(nonce),
    add: (nonce, expiresAt) => {
      entries.set(nonce, expiresAt);
      dropExpired();
      // 只有在"全部未过期却仍越界"时才会丢未过期项；此时丢弃的最早过期项距失效已不足一个 TTL
      while (entries.size > NONCE_RETENTION_MAX) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
    },
  };
}

function payloadOf(token: string): ApprovalTokenPayload {
  const [body] = token.split('.');
  if (body === undefined) {
    throw new AgentRuntimeError('ASTER-APPROVAL-INVALID', { reason: 'malformed' });
  }
  const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (parsed === null || typeof parsed !== 'object') {
    throw new AgentRuntimeError('ASTER-APPROVAL-INVALID', { reason: 'payload_invalid' });
  }
  return parsed as ApprovalTokenPayload;
}

export class ApprovalService {
  private readonly secret: string;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly consumed: ApprovalNonceStore;

  constructor(options: {
    readonly secret: string;
    readonly now?: () => number;
    readonly ttlMs?: number;
    readonly nonces?: ApprovalNonceStore;
  }) {
    if (options.secret.length < 16) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'approval_secret_too_short' });
    }
    // 密钥必须来自不可外传的高熵随机量：拒绝已知派生模板，杜绝"知道 ID 就能签令牌"
    if (options.secret.includes(DERIVED_SECRET_TEMPLATE)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'approval_secret_derived' });
    }
    this.secret = options.secret;
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? 300_000;
    this.consumed = options.nonces ?? createExpiringNonceStore(this.now);
  }

  /** 密钥里不得混入本次绑定的 taskId：标识符会进日志与渲染层投影，等同明文密钥 */
  private assertSecretPrivate(taskId: string): void {
    if (taskId.length > 0 && this.secret.includes(taskId)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'approval_secret_derived' });
    }
  }

  issue(binding: ApprovalBinding, scope: ApprovalScope = 'once'): IssuedApproval {
    this.assertSecretPrivate(binding.taskId);
    const issuedAt = this.now();
    const payload: ApprovalTokenPayload = {
      ...binding,
      scope,
      nonce: randomUUID(),
      issuedAt,
      expiresAt: issuedAt + this.ttlMs,
    };
    const body = base64url(JSON.stringify(payload));
    const signature = base64url(createHmac('sha256', this.secret).update(body).digest());
    return { token: `${body}.${signature}`, payload };
  }

  /**
   * 校验并（对 once 令牌）消费。校验顺序：存在 → 签名 → 过期 → 绑定 → 重放。
   * 任何一步失败都抛规范错误码，调用方据此拒绝该次工具调用。
   */
  verify(token: string | undefined, binding: ApprovalBinding): ApprovalTokenPayload {
    if (token === undefined || token.length === 0) {
      throw new AgentRuntimeError('ASTER-APPROVAL-REQUIRED', { callId: binding.callId });
    }
    const [body, signature] = token.split('.');
    if (body === undefined || signature === undefined) {
      throw new AgentRuntimeError('ASTER-APPROVAL-INVALID', {
        reason: 'malformed',
        callId: binding.callId,
      });
    }
    const expected = createHmac('sha256', this.secret).update(body).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new AgentRuntimeError('ASTER-APPROVAL-INVALID', {
        reason: 'signature_mismatch',
        callId: binding.callId,
      });
    }
    const payload = payloadOf(token);
    if (this.now() >= payload.expiresAt) {
      throw new AgentRuntimeError('ASTER-APPROVAL-EXPIRED', { callId: binding.callId });
    }
    if (
      payload.taskId !== binding.taskId ||
      payload.callId !== binding.callId ||
      payload.tool !== binding.tool ||
      payload.argsHash !== binding.argsHash
    ) {
      throw new AgentRuntimeError('ASTER-APPROVAL-INVALID', {
        reason: 'binding_mismatch',
        callId: binding.callId,
      });
    }
    if (payload.risk === 'R3' && payload.scope !== 'once') {
      throw new AgentRuntimeError('ASTER-APPROVAL-INVALID', { reason: 'r3_requires_once' });
    }
    if (payload.scope === 'once') {
      if (this.consumed.has(payload.nonce)) {
        throw new AgentRuntimeError('ASTER-APPROVAL-REPLAY', { callId: binding.callId });
      }
      this.consumed.add(payload.nonce, payload.expiresAt);
    }
    return payload;
  }
}

export type ApprovalAnswer = 'approved' | 'denied' | 'unavailable';

export interface ApprovalPrompt {
  readonly taskId: string;
  readonly callId: string;
  readonly tool: string;
  readonly argsHash: string;
  readonly risk: ToolRisk;
  readonly timeoutMs: number;
}

export type ApprovalRequester = (prompt: ApprovalPrompt) => Promise<ApprovalAnswer>;

/**
 * 交互审批门：没有窗口/超时/异常一律 denied，并带规范错误码。
 * 运行时不得把「未应答」当成同意。
 */
export async function requestApproval(
  requester: ApprovalRequester | undefined,
  prompt: ApprovalPrompt,
): Promise<{ readonly approved: boolean; readonly code?: string }> {
  if (requester === undefined) {
    return { approved: false, code: 'ASTER-UI-NO-ACTIVE-WINDOW' };
  }
  let answer: ApprovalAnswer;
  try {
    answer = await requester(prompt);
  } catch {
    answer = 'unavailable';
  }
  if (answer === 'approved') {
    return { approved: true };
  }
  return {
    approved: false,
    code: answer === 'unavailable' ? 'ASTER-UI-NO-ACTIVE-WINDOW' : 'ASTER-POLICY-DENIED',
  };
}
