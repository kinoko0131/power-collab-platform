/**
 * 桌面主进程的会话级审批根（spec/12 §5.3、AGENTS.md §7.3）。
 *
 * 为什么单独成模块：
 * - 审批密钥必须是「只驻主进程内存的随机量」。此前它由 `aster-desktop-<sessionId>-<taskId>`
 *   拼出，而 sessionId/taskId 会随 AgentEvent 投影给渲染层、进结构化日志、进工具上下文，
 *   等于把 HMAC 密钥公开（H-1）。
 * - 一次性令牌的去重集合必须比 ToolBus 活得久：运行时每个 apply 批次新建一个
 *   ToolBus + ApprovalService，实例字段级的集合会让同一个 once 令牌跨批次重放成功。
 *   因此密钥与 nonce 集合都挂在会话根上，跨批次复用、跨进程重启自然失效。
 *
 * 作者：Sam（@sam）
 */
import { randomBytes } from 'node:crypto';
import type { ApprovalNonceStore } from '@aster/agent-runtime';
import { createExpiringNonceStore } from '@aster/agent-runtime';

/** 会话根上限：超出按最早建立淘汰；被淘汰会话的在途令牌会验签失败，宁拒绝不误放 */
const MAX_SESSION_ROOTS = 64;

export interface SessionApprovalRoot {
  /** HMAC 密钥：32 字节随机数，只在内存中，不落盘、不进日志、不进遥测 */
  readonly secret: string;
  /** 已消费的 once 令牌 nonce 集合（会话级，跨工具批次存活） */
  readonly nonces: ApprovalNonceStore;
}

const roots = new Map<string, SessionApprovalRoot>();

/**
 * 取（或首次生成）该会话的审批根。
 * 密钥只在首次生成时写入内存；进程重启后旧令牌一律验签失败，这是可接受的失效方向。
 */
export function sessionApprovalRoot(sessionId: string): SessionApprovalRoot {
  const existing = roots.get(sessionId);
  if (existing !== undefined) {
    // Map 保持插入序：命中即刷新为"最近使用"，淘汰时只会丢最久未用的会话
    roots.delete(sessionId);
    roots.set(sessionId, existing);
    return existing;
  }
  const created: SessionApprovalRoot = {
    secret: randomBytes(32).toString('base64url'),
    nonces: createExpiringNonceStore(),
  };
  roots.set(sessionId, created);
  while (roots.size > MAX_SESSION_ROOTS) {
    const oldest = roots.keys().next();
    if (oldest.done === true) break;
    roots.delete(oldest.value);
  }
  return created;
}

/** 会话结束/测试隔离：显式丢弃该会话的密钥与 nonce 集合 */
export function releaseSessionApprovalRoot(sessionId: string): void {
  roots.delete(sessionId);
}

/** 当前驻留的会话根数量（仅供测试断言上限生效，不暴露任何密钥材料） */
export function sessionApprovalRootCount(): number {
  return roots.size;
}
