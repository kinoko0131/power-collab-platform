/**
 * 会话生命周期（spec/12 §2）。
 * 只表达「会话状态是否允许该动作」；任务仍占用名额的判定由调用方通过 hasActiveTask 传入，
 * 避免会话状态机反向依赖任务容器。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import type { SessionState } from '../types.js';

export const SESSION_TRIGGERS = ['activate', 'idle', 'archive', 'restore', 'delete'] as const;
export type SessionTrigger = (typeof SESSION_TRIGGERS)[number];

export interface SessionRecord {
  readonly sessionId: string;
  readonly state: SessionState;
}

export interface SessionFacts {
  /** 存在活动任务时：禁止归档与删除（spec/12 §2.2 规则 1） */
  readonly hasActiveTask?: boolean;
  /** 距离最后事件是否 ≥30s；不满足则不允许进入 idle */
  readonly idleElapsed?: boolean;
}

interface SessionRule {
  readonly from: SessionState;
  readonly to: SessionState;
  readonly trigger: SessionTrigger;
}

export const SESSION_TRANSITIONS: readonly SessionRule[] = [
  { from: 'created', to: 'active', trigger: 'activate' },
  { from: 'idle', to: 'active', trigger: 'activate' },
  { from: 'active', to: 'idle', trigger: 'idle' },
  { from: 'active', to: 'archived', trigger: 'archive' },
  { from: 'idle', to: 'archived', trigger: 'archive' },
  { from: 'archived', to: 'idle', trigger: 'restore' },
  { from: 'created', to: 'deleted', trigger: 'delete' },
  { from: 'idle', to: 'deleted', trigger: 'delete' },
];

export function transitionSession(
  session: SessionRecord,
  trigger: SessionTrigger,
  facts: SessionFacts = {},
): SessionRecord {
  const rule = SESSION_TRANSITIONS.find(
    (candidate) => candidate.from === session.state && candidate.trigger === trigger,
  );
  if (rule === undefined) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'illegal_session_transition',
      from: session.state,
      trigger,
    });
  }
  if (trigger === 'idle' && facts.idleElapsed !== true) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'guard_failed',
      from: session.state,
      trigger,
      guard: 'idle_threshold',
    });
  }
  // 归档与删除必须先停任务：否则会留下无主的活动任务
  if ((trigger === 'archive' || trigger === 'delete') && facts.hasActiveTask === true) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'active_task_present',
      sessionId: session.sessionId,
      trigger,
    });
  }
  return { sessionId: session.sessionId, state: rule.to };
}
