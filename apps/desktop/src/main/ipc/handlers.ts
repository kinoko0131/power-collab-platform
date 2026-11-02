/**
 * IPC 业务处理器：只实现 M0 已登记的 3 个通道。
 *
 * 处理器不直接接触 ipcMain，也不做来源校验；参数校验、超时、错误映射
 * 统一由 router 负责，这里只关心业务返回值。
 *
 * 作者：Sam（@sam）
 */
import {
  AgentPingResultSchema,
  agentPing,
  appGetVersion,
  appHealth,
  createAppError,
} from '@aster/contracts';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';

export interface IpcHandlerDeps {
  readonly version: string;
  readonly buildId: string;
  readonly startedAt: number;
  readonly agent: AgentSupervisor;
  /** 便于测试注入固定时钟；生产默认 Date.now */
  readonly now?: () => number;
}

export interface IpcHandlerContext {
  readonly traceId: string;
  /** 通道超时后会 abort，处理器应把该信号继续传给下游 */
  readonly signal: AbortSignal;
}

export type IpcChannelHandler = (request: unknown, context: IpcHandlerContext) => Promise<unknown>;

export function createIpcHandlers(deps: IpcHandlerDeps): ReadonlyMap<string, IpcChannelHandler> {
  const now = deps.now ?? Date.now;

  const handleGetVersion: IpcChannelHandler = async () => ({
    version: deps.version,
    buildId: deps.buildId,
  });

  const handleHealth: IpcChannelHandler = async () => {
    const snapshot = deps.agent.snapshot();
    return {
      // 只有 Agent 进程 ready 才算整体健康，否则明确降级，避免 UI 误判
      status: snapshot.state === 'ready' ? 'ok' : 'degraded',
      uptimeMs: Math.max(0, now() - deps.startedAt),
      startedAt: deps.startedAt,
      agent: {
        state: snapshot.state,
        restarts: snapshot.restarts,
        lastHeartbeatAt: snapshot.lastHeartbeatAt,
      },
    };
  };

  const handlePing: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentPing.request.parse(rawRequest);
    const rawResult = await deps.agent.request('ping', {
      traceId: request.traceId,
      taskId: request.taskId,
      signal: context.signal,
    });
    const parsed = AgentPingResultSchema.safeParse(rawResult);
    if (!parsed.success) {
      // Agent 返回值不符合契约属于内部缺陷，不把细节透传给渲染进程
      throw createAppError('ASTER-INTERNAL', request.traceId, { channel: agentPing.name });
    }
    return parsed.data;
  };

  return new Map<string, IpcChannelHandler>([
    [appGetVersion.name, handleGetVersion],
    [appHealth.name, handleHealth],
    [agentPing.name, handlePing],
  ]);
}
