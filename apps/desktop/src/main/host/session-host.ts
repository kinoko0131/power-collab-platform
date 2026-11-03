/**
 * 会话存储端口（K1 定义，K3 注入实现）。
 *
 * K1 只负责把 `aster.v1.session.*` 通道接到一个明确的能力边界上：
 * - 端口存在时，handler 原样委托（解析后的参数已由契约校验）；
 * - 端口缺失时，handler 返回 `ASTER-SESSION-UNAVAILABLE`，与参数错误/内部错误区分。
 *
 * 这里刻意不提供内存兜底实现：会话的落库、迁移与清理归 K3，宿主层再写一份
 * 会形成第二套业务逻辑（spec/11 §3.4）。
 *
 * 作者：Sam（@sam）
 */
import type { SessionInitialState, SessionSummary, TaskView } from '@aster/contracts';

export interface SessionListResult {
  readonly sessions: readonly SessionSummary[];
}

export interface SessionCreateInput {
  readonly name?: string;
  readonly traceId: string;
}

export interface SessionCreateResult {
  readonly sessionId: string;
  readonly state: SessionInitialState;
}

export interface SessionRenameInput {
  readonly sessionId: string;
  readonly name: string;
  readonly traceId: string;
}

export interface SessionRenameResult {
  readonly sessionId: string;
  readonly name: string;
}

/** 恢复会话：taskId 是会话内任务的唯一标识，视图结构由契约 TaskViewSchema 固定。 */
export interface SessionLoadInput {
  readonly taskId: string;
  readonly traceId: string;
}

export interface SessionPort {
  list(signal: AbortSignal): Promise<SessionListResult>;
  create(input: SessionCreateInput, signal: AbortSignal): Promise<SessionCreateResult>;
  rename(input: SessionRenameInput, signal: AbortSignal): Promise<SessionRenameResult>;
  load(input: SessionLoadInput, signal: AbortSignal): Promise<TaskView>;
}
