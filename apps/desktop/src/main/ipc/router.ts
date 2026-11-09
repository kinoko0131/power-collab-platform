/**
 * 类型化 IPC 路由。
 *
 * 只按 IPC_CHANNELS 逐个注册 handle，绝不注册通配通道；未登记通道不会被
 * 注册，渲染进程调用时天然失败。每次调用依次执行：来源校验 → 请求 schema
 * 校验 → 超时控制 → 响应 schema 校验，任何一步失败都返回统一错误信封。
 *
 * 作者：Sam（@sam）
 */
import {
  IPC_CHANNELS,
  TraceIdSchema,
  createAppError,
  createTraceId,
  isAppError,
  type AnyIpcChannel,
  type AppError,
  type IpcResult,
} from '@aster/contracts';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent, type WebFrameMain } from 'electron';
import { ZodError } from 'zod';
import type { LogFieldValue, Logger } from '../lifecycle/logger.js';
import { isTrustedSourceUrl } from './guard.js';
import type { IpcChannelHandler } from './handlers.js';

export interface IpcRouterOptions {
  readonly logger: Logger;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly allowedUrlPrefixes: readonly string[];
  readonly handlers: ReadonlyMap<string, IpcChannelHandler>;
}

/**
 * 注册全部已登记通道。没有对应 handler 的通道直接跳过，
 * 保证“未注册通道”不会因为遗漏校验而意外暴露。
 */
export function registerIpcRouter(options: IpcRouterOptions): void {
  for (const channel of IPC_CHANNELS) {
    const handler = options.handlers.get(channel.name);
    if (!handler) {
      continue;
    }
    ipcMain.handle(channel.name, (event: IpcMainInvokeEvent, rawRequest: unknown) =>
      handleInvocation(channel, handler, event, rawRequest, options),
    );
  }
}

async function handleInvocation(
  channel: AnyIpcChannel,
  handler: IpcChannelHandler,
  event: IpcMainInvokeEvent,
  rawRequest: unknown,
  options: IpcRouterOptions,
): Promise<IpcResult<unknown>> {
  const startedAt = Date.now();
  // 请求里能解析出合法 traceId 时沿用它，非法/缺失时新建一个用于关联本次拒绝日志
  const traceId = extractTraceId(rawRequest) ?? createTraceId();

  if (!isTrustedInvocation(event, options)) {
    logIpcResult(options.logger, channel.name, 'denied', 'ASTER-IPC-DENIED', startedAt, traceId);
    return {
      ok: false,
      error: createAppError('ASTER-IPC-DENIED', traceId, { channel: channel.name }),
    };
  }

  const parsedRequest = channel.request.safeParse(rawRequest);
  if (!parsedRequest.success) {
    logIpcResult(
      options.logger,
      channel.name,
      'error',
      'ASTER-IPC-INVALID-ARGS',
      startedAt,
      traceId,
    );
    return {
      ok: false,
      error: createAppError('ASTER-IPC-INVALID-ARGS', traceId, { channel: channel.name }),
    };
  }

  // 超时必须真正中止下游：signal 会传给 handler，超时到点立即 abort
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutOutcome = new Promise<{ readonly kind: 'timeout' }>((resolve) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      resolve({ kind: 'timeout' });
    }, channel.timeoutMs);
  });

  try {
    const outcome = await Promise.race([
      handler(parsedRequest.data, {
        traceId,
        signal: controller.signal,
        // 事件订阅按发送端登记；只暴露最小 id/send/isDestroyed，不泄露 WebContents。
        // id 必须透出：event.sender 每次调用是新的包装对象，事件中心只有按
        // webContents id 去重才能保证「一个窗口一条事件只 send 一次」。
        // 用取值器保持与 send/isDestroyed 相同的惰性纪律：不订阅就不触碰 sender
        sender: {
          get id(): number {
            return event.sender.id;
          },
          send: (channel: string, payload: unknown): void => {
            if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
          },
          isDestroyed: (): boolean => event.sender.isDestroyed(),
        },
      }).then((value) => ({
        kind: 'value' as const,
        value,
      })),
      timeoutOutcome,
    ]);

    if (outcome.kind === 'timeout') {
      logIpcResult(options.logger, channel.name, 'error', 'ASTER-TIMEOUT', startedAt, traceId);
      return {
        ok: false,
        error: createAppError('ASTER-TIMEOUT', traceId, { channel: channel.name }),
      };
    }

    // 主进程返回也要过通道 response schema，防止把非法结构透传渲染进程
    const parsedResponse = channel.response.safeParse(outcome.value);
    if (!parsedResponse.success) {
      logIpcResult(options.logger, channel.name, 'error', 'ASTER-INTERNAL', startedAt, traceId);
      return {
        ok: false,
        error: createAppError('ASTER-INTERNAL', traceId, { channel: channel.name }),
      };
    }

    logIpcResult(options.logger, channel.name, 'ok', undefined, startedAt, traceId);
    return { ok: true, value: parsedResponse.data, traceId };
  } catch (error) {
    const mapped = mapInvocationError(error, traceId, channel.name);
    logIpcResult(options.logger, channel.name, 'error', mapped.code, startedAt, traceId);
    return { ok: false, error: mapped };
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * 来源必须同时满足：主窗口存在、发送 frame 是主窗口 mainFrame、
 * frame.url 落在 renderer 目录前缀内。frameTreeNodeId 在 frame 生命周期内
 * 唯一且稳定，用它判断“同一个主 frame”比对象引用比较更可靠。
 */
function isTrustedInvocation(event: IpcMainInvokeEvent, options: IpcRouterOptions): boolean {
  const mainWindow = options.getMainWindow();
  if (!mainWindow || mainWindow.webContents.isDestroyed()) {
    return false;
  }
  const senderFrame = event.senderFrame;
  if (!senderFrame) {
    return false;
  }
  return (
    isMainFrameOf(senderFrame, mainWindow) &&
    isTrustedSourceUrl(senderFrame.url, options.allowedUrlPrefixes)
  );
}

function isMainFrameOf(senderFrame: WebFrameMain, mainWindow: BrowserWindow): boolean {
  const mainFrame = mainWindow.webContents.mainFrame;
  return (
    senderFrame.frameTreeNodeId === mainFrame.frameTreeNodeId &&
    senderFrame.processId === mainFrame.processId
  );
}

function extractTraceId(rawRequest: unknown): string | undefined {
  if (typeof rawRequest !== 'object' || rawRequest === null || !('traceId' in rawRequest)) {
    return undefined;
  }
  const parsed = TraceIdSchema.safeParse(rawRequest.traceId);
  return parsed.success ? parsed.data : undefined;
}

/** 预期内失败直接映射；schema 错误转参数非法；其余一律内部错误，不泄露异常详情 */
function mapInvocationError(error: unknown, traceId: string, channelName: string): AppError {
  if (isAppError(error)) {
    return error;
  }
  if (error instanceof ZodError) {
    return createAppError('ASTER-IPC-INVALID-ARGS', traceId, { channel: channelName });
  }
  return createAppError('ASTER-INTERNAL', traceId, { channel: channelName });
}

function logIpcResult(
  logger: Logger,
  channelName: string,
  result: 'ok' | 'error' | 'denied',
  code: string | undefined,
  startedAt: number,
  traceId: string,
): void {
  const fields: Record<string, LogFieldValue> = {
    channel: channelName,
    result,
    durationMs: Date.now() - startedAt,
  };
  if (code !== undefined) {
    fields['code'] = code;
  }
  logger.info('ipc.result', fields, traceId);
}
