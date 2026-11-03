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
import type { StepOutcome } from '@aster/contracts';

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

/** 推进单步：返回 StepOutcome，停点语义以 spec/12 §3.2 的迁移与 §6.2 事件为准。 */
export interface AgentRunStepInput {
  readonly taskId: string;
  readonly stepId: string;
  readonly traceId: string;
}

/** diff 应用/回滚共用入参：checkpointId 用于 INV-04 的基线校验。 */
export interface AgentDiffInput {
  readonly taskId: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly traceId: string;
}

export interface AgentTurnPort {
  send(input: AgentSendInput, signal: AbortSignal): Promise<AgentSendResult>;
  cancel(input: AgentCancelInput, signal: AbortSignal): Promise<AgentCancelResult>;
  runStep(input: AgentRunStepInput, signal: AbortSignal): Promise<StepOutcome>;
  applyDiff(input: AgentDiffInput, signal: AbortSignal): Promise<{ readonly ok: true }>;
  revertDiff(input: AgentDiffInput, signal: AbortSignal): Promise<{ readonly ok: true }>;
}
