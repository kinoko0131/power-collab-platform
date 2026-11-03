/**
 * preload 白名单 API 构造器（纯函数，不依赖 electron，便于单测）。
 *
 * 返回对象必须逐项显式定义：禁止 Proxy、禁止暴露 ipcRenderer，
 * 也禁止泛化 invoke(channel, ...)；通道名只能来自契约常量。
 *
 * M1 workspace/file 与 M3 settings/model 通道同样逐个显式映射；
 * traceId 一律由 preload 生成，渲染进程无法指定通道或伪造链路 ID。
 *
 * 作者：Sam（@sam）
 */
import {
  agentPing,
  appGetVersion,
  appHealth,
  createAppError,
  createTraceId,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsUnwatch,
  fsWatch,
  isAppError,
  modelChat,
  parseIpcResult,
  settingsGet,
  settingsSave,
  updateCheck,
  updateDownload,
  updateInstall,
  updateStatus,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
  type AgentPingInput,
  type AgentPingResult,
  type AnyIpcChannel,
  type AppHealth,
  type AppVersion,
  type IpcResult,
  type PreloadApi,
} from '@aster/contracts';
import type { z } from 'zod';

/** 由 preload 入口提供的真实 IPC 调用器；只接受已登记通道名 */
export type PreloadInvoke = (channelName: string, request: unknown) => Promise<unknown>;

/**
 * 通道请求去掉 traceId：traceId 由 preload 生成，渲染进程不得指定。
 * 运行时入参可能含伪造 traceId（类型只在编译期生效），故组包必须写成
 * `{ ...input, traceId }`，把生成的 traceId 放在最后覆盖任何同名入参。
 */
type InputOf<C extends AnyIpcChannel> = Omit<z.infer<C['request']>, 'traceId'>;

/**
 * 调用主进程并做二次 schema 校验：
 * 主进程返回值不合法或 IPC 本身异常时，统一收敛为 ASTER-INTERNAL，
 * 而不是把未知结构或原始异常抛给渲染进程。
 *
 * `channelName` 单独传入是为了让静态账本（gate:ipc-ledger）能识别
 * 「preload 实际调用了哪些通道」，不能退化成只依赖 import 语句。
 */
async function invokeChecked<C extends AnyIpcChannel>(
  invoke: PreloadInvoke,
  channelName: string,
  channel: C,
  request: unknown,
  traceId: string,
): Promise<ReturnType<typeof parseIpcResult<C>>> {
  try {
    return parseIpcResult(channel, await invoke(channelName, request));
  } catch (error) {
    // 已登记的错误码必须原样上抛，不能被统一改写成 INTERNAL 而丢失可恢复信息
    if (isAppError(error)) {
      return { ok: false, error };
    }
    return {
      ok: false,
      error: createAppError('ASTER-INTERNAL', traceId, { channel: channelName }),
    };
  }
}

export function createPreloadApi(invoke: PreloadInvoke): PreloadApi {
  return Object.freeze({
    app: Object.freeze({
      async getVersion(): Promise<IpcResult<AppVersion>> {
        const traceId = createTraceId();
        return invokeChecked(invoke, appGetVersion.name, appGetVersion, { traceId }, traceId);
      },
      async health(): Promise<IpcResult<AppHealth>> {
        const traceId = createTraceId();
        return invokeChecked(invoke, appHealth.name, appHealth, { traceId }, traceId);
      },
    }),
    agent: Object.freeze({
      async ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>> {
        const traceId = createTraceId();
        // 健康检查没有真实任务上下文，使用固定伪任务 ID 满足协议必填约束
        const taskId = input?.taskId ?? 'health-check';
        return invokeChecked(invoke, agentPing.name, agentPing, { traceId, taskId }, traceId);
      },
    }),
    workspace: Object.freeze({
      async open(input: InputOf<typeof workspaceOpen>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceOpen.name,
          workspaceOpen,
          { ...input, traceId },
          traceId,
        );
      },
      async create(input: InputOf<typeof workspaceCreate>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceCreate.name,
          workspaceCreate,
          { ...input, traceId },
          traceId,
        );
      },
      async listRecent(input?: InputOf<typeof workspaceListRecent>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceListRecent.name,
          workspaceListRecent,
          { ...input, traceId },
          traceId,
        );
      },
      async removeRecent(input: InputOf<typeof workspaceRemoveRecent>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceRemoveRecent.name,
          workspaceRemoveRecent,
          { ...input, traceId },
          traceId,
        );
      },
      async setTrust(input: InputOf<typeof workspaceSetTrust>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceSetTrust.name,
          workspaceSetTrust,
          { ...input, traceId },
          traceId,
        );
      },
    }),
    fs: Object.freeze({
      async readDir(input: InputOf<typeof fsReadDir>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, fsReadDir.name, fsReadDir, { ...input, traceId }, traceId);
      },
      async readFile(input: InputOf<typeof fsReadFile>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, fsReadFile.name, fsReadFile, { ...input, traceId }, traceId);
      },
      async save(input: InputOf<typeof fsSave>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, fsSave.name, fsSave, { ...input, traceId }, traceId);
      },
      async watch(input: InputOf<typeof fsWatch>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, fsWatch.name, fsWatch, { ...input, traceId }, traceId);
      },
      async unwatch(input: InputOf<typeof fsUnwatch>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, fsUnwatch.name, fsUnwatch, { ...input, traceId }, traceId);
      },
    }),
    settings: Object.freeze({
      async get() {
        const traceId = createTraceId();
        return invokeChecked(invoke, settingsGet.name, settingsGet, { traceId }, traceId);
      },
      async save(input: InputOf<typeof settingsSave>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          settingsSave.name,
          settingsSave,
          { ...input, traceId },
          traceId,
        );
      },
    }),
    model: Object.freeze({
      async chat(input: InputOf<typeof modelChat>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, modelChat.name, modelChat, { ...input, traceId }, traceId);
      },
    }),
    update: Object.freeze({
      async check(input?: InputOf<typeof updateCheck>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, updateCheck.name, updateCheck, { ...input, traceId }, traceId);
      },
      async status() {
        const traceId = createTraceId();
        return invokeChecked(invoke, updateStatus.name, updateStatus, { traceId }, traceId);
      },
      async download() {
        const traceId = createTraceId();
        return invokeChecked(invoke, updateDownload.name, updateDownload, { traceId }, traceId);
      },
      async install(input?: InputOf<typeof updateInstall>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          updateInstall.name,
          updateInstall,
          { ...input, traceId },
          traceId,
        );
      },
    }),
  });
}
