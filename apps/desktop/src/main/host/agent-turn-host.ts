/**
 * Agent 回合端口（K1 定义，M2/M3 合入后注入实现）。
 *
 * `agent.send` / `agent.cancel` 只是通道外壳：真正的计划、步骤与工具批次由
 * Agent 运行时驱动，并通过 AgentEventHub 投影成 M→R 事件。M2 的运行时尚未
 * 接入桌面主进程，因此 K1 不伪造回合，端口缺失时返回
 * `ASTER-AGENT-UNAVAILABLE`（而不是 UNIMPLEMENTED，前端需要能区分装配态）。
 *
 * 作者：Sam（@sam）
 */
export interface AgentSendInput {
  readonly sessionId: string;
  readonly content: string;
  readonly traceId: string;
}

export interface AgentSendResult {
  readonly turnId: string;
}

export interface AgentCancelInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
}

export interface AgentCancelResult {
  readonly cancelled: boolean;
}

export interface AgentTurnPort {
  send(input: AgentSendInput, signal: AbortSignal): Promise<AgentSendResult>;
  cancel(input: AgentCancelInput, signal: AbortSignal): Promise<AgentCancelResult>;
}
