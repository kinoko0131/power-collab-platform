/**
 * preload 白名单 API 构造器（纯函数，不依赖 electron，便于单测）。
 *
 * 返回对象必须逐项显式定义：禁止 Proxy、禁止暴露 ipcRenderer，
 * 也禁止泛化 invoke(channel, ...)；通道名只能来自契约常量。
 *
 * 作者：Sam（@sam）
 */
import {
  agentPing,
  appGetVersion,
  appHealth,
  createAppError,
  createTraceId,
  isAppError,
  parseIpcResult,
  type AgentPingInput,
  type AgentPingResult,
  type AnyIpcChannel,
  type AppHealth,
  type AppVersion,
  type IpcResult,
  type PreloadApi,
} from '@aster/contracts';

/** 由 preload 入口提供的真实 IPC 调用器；参数只接受契约通道 */
export type PreloadInvoke = (channel: AnyIpcChannel, request: unknown) => Promise<unknown>;

/**
 * 调用主进程并做二次 schema 校验：
 * 主进程返回值不合法或 IPC 本身异常时，统一收敛为 ASTER-INTERNAL，
 * 而不是把未知结构或原始异常抛给渲染进程。
 */
async function invokeChecked<C extends AnyIpcChannel>(
  invoke: PreloadInvoke,
  channel: C,
  request: unknown,
  traceId: string,
): Promise<ReturnType<typeof parseIpcResult<C>>> {
  try {
    return parseIpcResult(channel, await invoke(channel, request));
  } catch (error) {
    // 已登记的错误码必须原样上抛，不能被统一改写成 INTERNAL 而丢失可恢复信息
    if (isAppError(error)) {
      return { ok: false, error };
    }
    return {
      ok: false,
      error: createAppError('ASTER-INTERNAL', traceId, { channel: channel.name }),
    };
  }
}

export function createPreloadApi(invoke: PreloadInvoke): PreloadApi {
  return Object.freeze({
    app: Object.freeze({
      async getVersion(): Promise<IpcResult<AppVersion>> {
        const traceId = createTraceId();
        return invokeChecked(invoke, appGetVersion, { traceId }, traceId);
      },
      async health(): Promise<IpcResult<AppHealth>> {
        const traceId = createTraceId();
        return invokeChecked(invoke, appHealth, { traceId }, traceId);
      },
    }),
    agent: Object.freeze({
      async ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>> {
        const traceId = createTraceId();
        // 健康检查没有真实任务上下文，使用固定伪任务 ID 满足协议必填约束
        const taskId = input?.taskId ?? 'health-check';
        return invokeChecked(invoke, agentPing, { traceId, taskId }, traceId);
      },
    }),
  });
}
