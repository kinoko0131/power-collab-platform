/**
 * Agent utility 进程内的最小运行时骨架（M0-T04）。
 * 只负责：接收请求、seq 校验、ping 响应、心跳、优雅退出。
 * 完整任务状态机与工具循环留待 M3-T01，本文件不得吸收业务逻辑。
 *
 * 作者：Sam（@sam）
 */
import {
  AGENT_PROTOCOL_VERSION,
  AgentPingResultSchema,
  WorkerReadySchema,
  WorkerRequestSchema,
  WorkerResponseSchema,
  WorkerShutdownSchema,
  createAppError,
  type WorkerShutdownReason,
  type WorkerToMainMessage,
} from '@aster/contracts';

/** 依赖注入的副作用边界，便于在纯 Node 测试中完全替身化 */
export interface AgentWorkerDeps {
  readonly pid: number;
  readonly now: () => number;
  readonly post: (message: WorkerToMainMessage) => void;
  /** 入站消息非法时的观测钩子；只上报原因，不回传原始内容以免泄漏 */
  readonly onInvalidMessage?: (reason: string) => void;
}

export interface AgentWorker {
  /** 首次（或再次）通告就绪；startedAt 缺省沿用构造时记录 */
  announceReady(startedAt?: number): void;
  /** 处理来自主进程的原始消息（内置 schema 校验，不抛异常） */
  handleMessage(raw: unknown): void;
  /** 发送一次心跳 */
  heartbeat(): void;
  /** 主进程要求关闭时调用；先回 bye 再停止响应 */
  shutdown(reason: WorkerShutdownReason): void;
  /** 观察是否已停止 */
  isStopped(): boolean;
  /** 观察某任务已确认的最大 seq，用于诊断与测试 */
  lastSeq(taskId: string): number | undefined;
}

export function createAgentWorker(deps: AgentWorkerDeps): AgentWorker {
  // 构造即记录启动时刻：即使主进程迟迟未收到 ready，uptime 也有稳定基线
  let startedAt = Math.trunc(deps.now());
  const seqByTask = new Map<string, number>();
  let stopped = false;

  const notifyInvalid = (reason: string): void => {
    deps.onInvalidMessage?.(reason);
  };

  const postShutdownBye = (): void => {
    deps.post({
      kind: 'bye',
      v: AGENT_PROTOCOL_VERSION,
      pid: deps.pid,
    });
  };

  const replyError = (
    request: {
      readonly id: string;
      readonly seq: number;
      readonly traceId: string;
      readonly taskId: string;
    },
    code: Parameters<typeof createAppError>[0],
    details: Record<string, string | number | boolean>,
  ): void => {
    // 失败响应必须带 error 且不得带 result，交给 schema 兜底校验
    deps.post(
      WorkerResponseSchema.parse({
        kind: 'response',
        v: AGENT_PROTOCOL_VERSION,
        id: request.id,
        seq: request.seq,
        traceId: request.traceId,
        taskId: request.taskId,
        ok: false,
        error: createAppError(code, request.traceId, details),
      }),
    );
  };

  const handleRequest = (raw: unknown): void => {
    const parsed = WorkerRequestSchema.safeParse(raw);
    if (!parsed.success) {
      // 连 id/traceId 都无法解析时无处回报，只能丢弃；主进程侧由超时兜底
      notifyInvalid('invalid-request');
      return;
    }
    const request = parsed.data;

    // INV-10：每任务 seq 必须从 1 严格 +1，乱序或重复一律拒绝且不推进
    const expectedSeq = (seqByTask.get(request.taskId) ?? 0) + 1;
    if (request.seq !== expectedSeq) {
      replyError(request, 'ASTER-AGENT-SEQ-INVALID', {
        taskId: request.taskId,
        expected: expectedSeq,
        received: request.seq,
      });
      return;
    }
    seqByTask.set(request.taskId, request.seq);

    if (request.method !== 'ping') {
      // 当前协议只登记 ping；其余方法属于未实现的契约，直接按内部错误拒绝
      notifyInvalid('unsupported-method');
      replyError(request, 'ASTER-INTERNAL', { reason: 'unsupported_method' });
      return;
    }

    const result = AgentPingResultSchema.parse({
      pong: true,
      seq: request.seq,
      agentPid: deps.pid,
      echo: request.taskId,
    });

    deps.post(
      WorkerResponseSchema.parse({
        kind: 'response',
        v: AGENT_PROTOCOL_VERSION,
        id: request.id,
        seq: request.seq,
        traceId: request.traceId,
        taskId: request.taskId,
        ok: true,
        result,
      }),
    );
  };

  return {
    announceReady(startedAtOverride?: number): void {
      if (stopped) {
        return;
      }
      if (startedAtOverride !== undefined) {
        startedAt = Math.trunc(startedAtOverride);
      }
      deps.post(
        WorkerReadySchema.parse({
          kind: 'ready',
          v: AGENT_PROTOCOL_VERSION,
          pid: deps.pid,
          startedAt,
        }),
      );
    },
    handleMessage(raw: unknown): void {
      // shutdown 优先判定：停止后一切入站消息都忽略，避免重复 bye 或迟到响应
      if (stopped) {
        return;
      }
      const shutdown = WorkerShutdownSchema.safeParse(raw);
      if (shutdown.success) {
        stopped = true;
        // 先回 bye 再退出，主进程据此区分「优雅关闭」与「异常崩溃」
        postShutdownBye();
        return;
      }
      handleRequest(raw);
    },
    heartbeat(): void {
      if (stopped) {
        return;
      }
      const at = Math.trunc(deps.now());
      deps.post({
        kind: 'heartbeat',
        v: AGENT_PROTOCOL_VERSION,
        pid: deps.pid,
        at,
        uptimeMs: Math.max(0, at - startedAt),
      });
    },
    shutdown(reason: WorkerShutdownReason): void {
      void reason;
      if (stopped) {
        return;
      }
      stopped = true;
      postShutdownBye();
    },
    isStopped(): boolean {
      return stopped;
    },
    lastSeq(taskId: string): number | undefined {
      return seqByTask.get(taskId);
    },
  };
}
