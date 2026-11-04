/**
 * preload 白名单 API 构造器（纯函数，不依赖 electron，便于单测）。
 *
 * 返回对象必须逐项显式定义：禁止 Proxy、禁止暴露 ipcRenderer，
 * 也禁止泛化 invoke(channel, ...)；通道名只能来自契约常量。
 *
 * 组包采用「契约 shape 白名单 + traceId 后置覆盖」：
 * 渲染进程塞入的未知字段一律丢弃，顶层与嵌套 metadata.traceId 均无法伪造。
 *
 * 作者：Sam（@sam）
 */
import {
  AGENT_EVENTS_CHANNEL,
  AgentPushEventSchema,
  accountGet,
  agentApplyDiff,
  agentApprove,
  agentCancel,
  agentPing,
  agentRevertDiff,
  agentRunStep,
  agentSend,
  agentSubscribeEvents,
  agentUnsubscribeEvents,
  appGetVersion,
  appHealth,
  authLogin,
  authLoginCancel,
  authLogout,
  authMe,
  authStartupState,
  automationApply,
  automationList,
  automationRun,
  automationRuns,
  createAppError,
  createTraceId,
  FS_EVENTS_CHANNEL,
  FsEventsPayloadSchema,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsSubscribeEvents,
  fsUnsubscribeEvents,
  fsUnwatch,
  fsWatch,
  isAppError,
  MarketChangeEventSchema,
  marketDetail,
  marketDownload,
  marketEvents,
  marketInstall,
  marketInvoke,
  marketList,
  marketSetEnabled,
  marketUninstall,
  marketUpdate,
  modelChat,
  modelList,
  modelRemove,
  modelSave,
  parseIpcResult,
  previewConsole,
  previewNavigate,
  previewOpenArtifact,
  previewScreenshot,
  projectList,
  sessionCreate,
  sessionList,
  sessionLoad,
  sessionRename,
  sessionUpdate,
  settingsGet,
  settingsSet,
  skillsLoad,
  TERMINAL_EXIT_CHANNEL,
  TERMINAL_LINES_CHANNEL,
  terminalCancel,
  TerminalExitEventSchema,
  TerminalLineEventSchema,
  terminalRun,
  terminalSubscribe,
  terminalUnsubscribe,
  updateCheck,
  updateDownload,
  updateInstall,
  updateStatus,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspacePickFolder,
  workspaceRemoveRecent,
  workspaceSetTrust,
  type AgentPingInput,
  type AgentPingResult,
  type AgentPushEvent,
  type AnyIpcChannel,
  type AppHealth,
  type AppVersion,
  type FsEventsPayload,
  type IpcResult,
  type MarketChangeEvent,
  type PreloadApi,
  type StepOutcome,
  type TaskView,
} from '@aster/contracts';
import type { z } from 'zod';
import type { TerminalEvent } from '@aster/contracts';

/** 由 preload 入口提供的真实 IPC 调用器；只接受已登记通道名 */
export type PreloadInvoke = (channelName: string, request: unknown) => Promise<unknown>;

/**
 * 由 preload 入口提供的主→渲染事件源（封装 ipcRenderer.on/removeListener）。
 * 返回的取消函数与注册的监听函数一一对应，避免 removeListener 失效。
 */
export interface PreloadEventSource {
  subscribe(channelName: string, listener: (payload: unknown) => void): () => void;
}

const NO_EVENTS: PreloadEventSource = {
  subscribe: () => () => {
    // 无事件源（单测/非窗口环境）时订阅为空操作
  },
};

/** 通道请求去掉 traceId：traceId 由 preload 生成，渲染进程不得指定。 */
type InputOf<C extends AnyIpcChannel> = Omit<z.infer<C['request']>, 'traceId'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 按契约 request 的顶层字段白名单组包，traceId 最后写入覆盖任何同名入参。
 * 嵌套 `request.metadata.traceId`（model.chat）同样强制覆盖，防止同一条链路被拆成两条。
 */
function buildRequest<C extends AnyIpcChannel>(
  channel: C,
  input: unknown,
  traceId: string,
): Record<string, unknown> {
  const source = isRecord(input) ? input : {};
  const shape = (channel.request as unknown as { shape?: Record<string, unknown> }).shape;
  const request: Record<string, unknown> = {};
  if (shape !== undefined) {
    for (const key of Object.keys(shape)) {
      if (key === 'traceId') continue;
      const value = source[key];
      if (value !== undefined) request[key] = value;
    }
  }
  request['traceId'] = traceId;

  const body = request['request'];
  if (isRecord(body) && isRecord(body['metadata'])) {
    request['request'] = { ...body, metadata: { ...body['metadata'], traceId } };
  }
  return request;
}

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

export function createPreloadApi(
  invoke: PreloadInvoke,
  events: PreloadEventSource = NO_EVENTS,
): PreloadApi {
  return Object.freeze({
    app: Object.freeze({
      async getVersion(): Promise<IpcResult<AppVersion>> {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          appGetVersion.name,
          appGetVersion,
          buildRequest(appGetVersion, undefined, traceId),
          traceId,
        );
      },
      async health(): Promise<IpcResult<AppHealth>> {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          appHealth.name,
          appHealth,
          buildRequest(appHealth, undefined, traceId),
          traceId,
        );
      },
    }),
    automation: Object.freeze({
      async list() {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          automationList.name,
          automationList,
          buildRequest(automationList, undefined, traceId),
          traceId,
        );
      },
      async apply(input: InputOf<typeof automationApply>) {
        const traceId = createTraceId();
        // apply 的 request 是 discriminated union，buildRequest 取不到顶层 shape，显式展开
        return invokeChecked(
          invoke,
          automationApply.name,
          automationApply,
          { ...input, traceId },
          traceId,
        );
      },
      async run(input: Omit<InputOf<typeof automationRun>, 'traceId'>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          automationRun.name,
          automationRun,
          { ...input, traceId },
          traceId,
        );
      },
      async runs(input: Omit<InputOf<typeof automationRuns>, 'traceId'>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          automationRuns.name,
          automationRuns,
          { ...input, traceId },
          traceId,
        );
      },
    }),
    project: Object.freeze({
      async list() {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          projectList.name,
          projectList,
          buildRequest(projectList, undefined, traceId),
          traceId,
        );
      },
    }),
    session: Object.freeze({
      async list() {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          sessionList.name,
          sessionList,
          buildRequest(sessionList, undefined, traceId),
          traceId,
        );
      },
      async load(input: InputOf<typeof sessionLoad>): Promise<IpcResult<TaskView>> {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          sessionLoad.name,
          sessionLoad,
          buildRequest(sessionLoad, input, traceId),
          traceId,
        );
      },
      async create(input?: InputOf<typeof sessionCreate>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          sessionCreate.name,
          sessionCreate,
          buildRequest(sessionCreate, input, traceId),
          traceId,
        );
      },
      async rename(input: InputOf<typeof sessionRename>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          sessionRename.name,
          sessionRename,
          buildRequest(sessionRename, input, traceId),
          traceId,
        );
      },
      async update(input: InputOf<typeof sessionUpdate>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          sessionUpdate.name,
          sessionUpdate,
          buildRequest(sessionUpdate, input, traceId),
          traceId,
        );
      },
    }),
    agent: Object.freeze({
      async ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>> {
        const traceId = createTraceId();
        // 健康检查没有真实任务上下文，使用固定伪任务 ID 满足协议必填约束
        return invokeChecked(
          invoke,
          agentPing.name,
          agentPing,
          buildRequest(agentPing, { taskId: input?.taskId ?? 'health-check' }, traceId),
          traceId,
        );
      },
      async send(input: InputOf<typeof agentSend>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentSend.name,
          agentSend,
          buildRequest(agentSend, input, traceId),
          traceId,
        );
      },
      async cancel(input: InputOf<typeof agentCancel>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentCancel.name,
          agentCancel,
          buildRequest(agentCancel, input, traceId),
          traceId,
        );
      },
      async approve(input: InputOf<typeof agentApprove>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentApprove.name,
          agentApprove,
          buildRequest(agentApprove, input, traceId),
          traceId,
        );
      },
      /**
       * 订阅 M→R 事件投影（对应通道 aster.v1.agent.subscribeEvents）。
       * 先建立本地监听再向 main 注册订阅 ID；取消时先摘本地监听，再向 main 注销，
       * 确保断开后 main 侧不再推送。返回取消函数。
       */
      subscribeEvents(listener: (event: AgentPushEvent) => void): () => void {
        let disposed = false;
        const detach = events.subscribe(AGENT_EVENTS_CHANNEL, (payload: unknown) => {
          const parsed = AgentPushEventSchema.safeParse(payload);
          // 主进程已做一次校验；preload 侧再校验一次，避免坏结构进入渲染进程
          if (parsed.success && !disposed) listener(parsed.data);
        });

        const subscribeTraceId = createTraceId();
        const pending = invokeChecked(
          invoke,
          agentSubscribeEvents.name,
          agentSubscribeEvents,
          buildRequest(agentSubscribeEvents, undefined, subscribeTraceId),
          subscribeTraceId,
        );

        return (): void => {
          if (disposed) return;
          disposed = true;
          detach();
          void pending.then((result) => {
            if (!result.ok) return;
            const traceId = createTraceId();
            void invokeChecked(
              invoke,
              agentUnsubscribeEvents.name,
              agentUnsubscribeEvents,
              buildRequest(
                agentUnsubscribeEvents,
                { subscriptionId: result.value.subscriptionId },
                traceId,
              ),
              traceId,
            );
          });
        };
      },
      async unsubscribeEvents(input: InputOf<typeof agentUnsubscribeEvents>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentUnsubscribeEvents.name,
          agentUnsubscribeEvents,
          buildRequest(agentUnsubscribeEvents, input, traceId),
          traceId,
        );
      },
      async runStep(input: InputOf<typeof agentRunStep>): Promise<IpcResult<StepOutcome>> {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentRunStep.name,
          agentRunStep,
          buildRequest(agentRunStep, input, traceId),
          traceId,
        );
      },
      async applyDiff(input: InputOf<typeof agentApplyDiff>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentApplyDiff.name,
          agentApplyDiff,
          buildRequest(agentApplyDiff, input, traceId),
          traceId,
        );
      },
      async revertDiff(input: InputOf<typeof agentRevertDiff>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          agentRevertDiff.name,
          agentRevertDiff,
          buildRequest(agentRevertDiff, input, traceId),
          traceId,
        );
      },
    }),
    account: Object.freeze({
      async get() {
        const traceId = createTraceId();
        return invokeChecked(invoke, accountGet.name, accountGet, { traceId }, traceId);
      },
    }),
    auth: Object.freeze({
      // login 保持可调用，并挂载 cancel 子方法：window.aster.v1.auth.login.cancel()
      login: Object.freeze(
        Object.assign(
          async () => {
            const traceId = createTraceId();
            return invokeChecked(invoke, authLogin.name, authLogin, { traceId }, traceId);
          },
          {
            async cancel() {
              const traceId = createTraceId();
              return invokeChecked(
                invoke,
                authLoginCancel.name,
                authLoginCancel,
                { traceId },
                traceId,
              );
            },
          },
        ),
      ),
      async logout() {
        const traceId = createTraceId();
        return invokeChecked(invoke, authLogout.name, authLogout, { traceId }, traceId);
      },
      async me() {
        const traceId = createTraceId();
        return invokeChecked(invoke, authMe.name, authMe, { traceId }, traceId);
      },
      async startupState() {
        const traceId = createTraceId();
        return invokeChecked(invoke, authStartupState.name, authStartupState, { traceId }, traceId);
      },
    }),
    workspace: Object.freeze({
      async open(input: InputOf<typeof workspaceOpen>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceOpen.name,
          workspaceOpen,
          buildRequest(workspaceOpen, input, traceId),
          traceId,
        );
      },
      async create(input: InputOf<typeof workspaceCreate>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceCreate.name,
          workspaceCreate,
          buildRequest(workspaceCreate, input, traceId),
          traceId,
        );
      },
      async listRecent(input?: InputOf<typeof workspaceListRecent>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceListRecent.name,
          workspaceListRecent,
          buildRequest(workspaceListRecent, input, traceId),
          traceId,
        );
      },
      async removeRecent(input: InputOf<typeof workspaceRemoveRecent>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceRemoveRecent.name,
          workspaceRemoveRecent,
          buildRequest(workspaceRemoveRecent, input, traceId),
          traceId,
        );
      },
      async setTrust(input: InputOf<typeof workspaceSetTrust>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspaceSetTrust.name,
          workspaceSetTrust,
          buildRequest(workspaceSetTrust, input, traceId),
          traceId,
        );
      },
      async pickFolder() {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          workspacePickFolder.name,
          workspacePickFolder,
          buildRequest(workspacePickFolder, undefined, traceId),
          traceId,
        );
      },
    }),
    fs: Object.freeze({
      async readDir(input: InputOf<typeof fsReadDir>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          fsReadDir.name,
          fsReadDir,
          buildRequest(fsReadDir, input, traceId),
          traceId,
        );
      },
      async readFile(input: InputOf<typeof fsReadFile>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          fsReadFile.name,
          fsReadFile,
          buildRequest(fsReadFile, input, traceId),
          traceId,
        );
      },
      async save(input: InputOf<typeof fsSave>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          fsSave.name,
          fsSave,
          buildRequest(fsSave, input, traceId),
          traceId,
        );
      },
      async watch(input: InputOf<typeof fsWatch>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          fsWatch.name,
          fsWatch,
          buildRequest(fsWatch, input, traceId),
          traceId,
        );
      },
      async unwatch(input: InputOf<typeof fsUnwatch>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          fsUnwatch.name,
          fsUnwatch,
          buildRequest(fsUnwatch, input, traceId),
          traceId,
        );
      },
      /**
       * fs.events 订阅：先挂本地监听再向主进程注册，避免注册完成前的事件丢失。
       * 取消时先摘监听再解绑主进程 watcher，确保切换项目后旧项目不再推送。
       */
      subscribeEvents(
        workspaceId: string,
        listener: (payload: FsEventsPayload) => void,
      ): () => void {
        let disposed = false;
        const detach = events.subscribe(FS_EVENTS_CHANNEL, (payload: unknown) => {
          const parsed = FsEventsPayloadSchema.safeParse(payload);
          // 坏结构不进入渲染进程；跨工作区事件由渲染层按 workspaceId 再过滤
          if (parsed.success && !disposed) listener(parsed.data);
        });
        const subscribeTraceId = createTraceId();
        const pending = invokeChecked(
          invoke,
          fsSubscribeEvents.name,
          fsSubscribeEvents,
          buildRequest(fsSubscribeEvents, { workspaceId }, subscribeTraceId),
          subscribeTraceId,
        );

        return (): void => {
          if (disposed) return;
          disposed = true;
          detach();
          void pending.then((result) => {
            if (!result.ok) return;
            const traceId = createTraceId();
            void invokeChecked(
              invoke,
              fsUnsubscribeEvents.name,
              fsUnsubscribeEvents,
              buildRequest(
                fsUnsubscribeEvents,
                { subscriptionId: result.value.subscriptionId },
                traceId,
              ),
              traceId,
            );
          });
        };
      },
      async unsubscribeEvents(input: InputOf<typeof fsUnsubscribeEvents>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          fsUnsubscribeEvents.name,
          fsUnsubscribeEvents,
          buildRequest(fsUnsubscribeEvents, input, traceId),
          traceId,
        );
      },
    }),
    settings: Object.freeze({
      async get() {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          settingsGet.name,
          settingsGet,
          buildRequest(settingsGet, undefined, traceId),
          traceId,
        );
      },
      async set(input: InputOf<typeof settingsSet>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          settingsSet.name,
          settingsSet,
          buildRequest(settingsSet, input, traceId),
          traceId,
        );
      },
    }),
    model: Object.freeze({
      async chat(input: InputOf<typeof modelChat>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          modelChat.name,
          modelChat,
          buildRequest(modelChat, input, traceId),
          traceId,
        );
      },
      async list() {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          modelList.name,
          modelList,
          buildRequest(modelList, undefined, traceId),
          traceId,
        );
      },
      async save(input: InputOf<typeof modelSave>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          modelSave.name,
          modelSave,
          buildRequest(modelSave, input, traceId),
          traceId,
        );
      },
      async remove(input: InputOf<typeof modelRemove>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          modelRemove.name,
          modelRemove,
          buildRequest(modelRemove, input, traceId),
          traceId,
        );
      },
    }),
    terminal: Object.freeze({
      async run(input: InputOf<typeof terminalRun>): Promise<IpcResult<{ terminalId: string }>> {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          terminalRun.name,
          terminalRun,
          buildRequest(terminalRun, input, traceId),
          traceId,
        );
      },
      async cancel(
        input: InputOf<typeof terminalCancel>,
      ): Promise<IpcResult<{ cancelled: boolean }>> {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          terminalCancel.name,
          terminalCancel,
          buildRequest(terminalCancel, input, traceId),
          traceId,
        );
      },
      /**
       * 先建立本地监听再注册 main 订阅；取消时先摘本地监听再注销，
       * 与 agent 事件订阅保持同一语义。
       */
      subscribe(listener: (event: TerminalEvent) => void): () => void {
        let disposed = false;
        const detachLines = events.subscribe(TERMINAL_LINES_CHANNEL, (payload: unknown) => {
          const parsed = TerminalLineEventSchema.safeParse(payload);
          if (parsed.success && !disposed) listener(parsed.data);
        });
        const detachExit = events.subscribe(TERMINAL_EXIT_CHANNEL, (payload: unknown) => {
          const parsed = TerminalExitEventSchema.safeParse(payload);
          if (parsed.success && !disposed) listener(parsed.data);
        });

        const subscribeTraceId = createTraceId();
        const pending = invokeChecked(
          invoke,
          terminalSubscribe.name,
          terminalSubscribe,
          buildRequest(terminalSubscribe, undefined, subscribeTraceId),
          subscribeTraceId,
        );

        return (): void => {
          if (disposed) return;
          disposed = true;
          detachLines();
          detachExit();
          void pending.then((result) => {
            if (!result.ok) return;
            const traceId = createTraceId();
            void invokeChecked(
              invoke,
              terminalUnsubscribe.name,
              terminalUnsubscribe,
              buildRequest(
                terminalUnsubscribe,
                { subscriptionId: result.value.subscriptionId },
                traceId,
              ),
              traceId,
            );
          });
        };
      },
      async unsubscribe(input: InputOf<typeof terminalUnsubscribe>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          terminalUnsubscribe.name,
          terminalUnsubscribe,
          buildRequest(terminalUnsubscribe, input, traceId),
          traceId,
        );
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
    market: Object.freeze({
      async list() {
        const traceId = createTraceId();
        return invokeChecked(invoke, marketList.name, marketList, { traceId }, traceId);
      },
      async install(packageId: string) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketInstall.name,
          marketInstall,
          { traceId, packageId },
          traceId,
        );
      },
      async invoke(input: Omit<InputOf<typeof marketInvoke>, 'traceId'>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketInvoke.name,
          marketInvoke,
          { ...input, traceId },
          traceId,
        );
      },
      async detail(packageId: string) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketDetail.name,
          marketDetail,
          { traceId, packageId },
          traceId,
        );
      },
      async uninstall(packageId: string) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketUninstall.name,
          marketUninstall,
          { traceId, packageId },
          traceId,
        );
      },
      async update(packageId: string) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketUpdate.name,
          marketUpdate,
          { traceId, packageId },
          traceId,
        );
      },
      async setEnabled(input: Omit<InputOf<typeof marketSetEnabled>, 'traceId'>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketSetEnabled.name,
          marketSetEnabled,
          { ...input, traceId },
          traceId,
        );
      },
      async download(packageId: string) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          marketDownload.name,
          marketDownload,
          { traceId, packageId },
          traceId,
        );
      },
      /**
       * 订阅市场变化（对应通道 aster.v1.market.events）。
       * 推送与订阅共用同一通道名：invoke 建立订阅，send 下发事件；页面据此刷新，不轮询。
       */
      events(listener: (event: MarketChangeEvent) => void): () => void {
        let disposed = false;
        const detach = events.subscribe(marketEvents.name, (payload: unknown) => {
          const parsed = MarketChangeEventSchema.safeParse(payload);
          if (parsed.success && !disposed) listener(parsed.data);
        });
        const traceId = createTraceId();
        void invokeChecked(
          invoke,
          marketEvents.name,
          marketEvents,
          buildRequest(marketEvents, undefined, traceId),
          traceId,
        );
        return (): void => {
          if (disposed) return;
          disposed = true;
          detach();
        };
      },
    }),
    // 主 Agent selector 的唯一读取面；renderer 仅消费返回结果
    skills: Object.freeze({
      async load(input: Omit<InputOf<typeof skillsLoad>, 'traceId'>) {
        const traceId = createTraceId();
        return invokeChecked(invoke, skillsLoad.name, skillsLoad, { ...input, traceId }, traceId);
      },
    }),
    // P7 二期：预览通道；traceId 由 preload 生成，渲染层无法伪造
    preview: Object.freeze({
      async navigate(input: InputOf<typeof previewNavigate>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          previewNavigate.name,
          previewNavigate,
          buildRequest(previewNavigate, input, traceId),
          traceId,
        );
      },
      async screenshot(input: InputOf<typeof previewScreenshot>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          previewScreenshot.name,
          previewScreenshot,
          buildRequest(previewScreenshot, input, traceId),
          traceId,
        );
      },
      async console(input: InputOf<typeof previewConsole>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          previewConsole.name,
          previewConsole,
          buildRequest(previewConsole, input, traceId),
          traceId,
        );
      },
      async openArtifact(input: InputOf<typeof previewOpenArtifact>) {
        const traceId = createTraceId();
        return invokeChecked(
          invoke,
          previewOpenArtifact.name,
          previewOpenArtifact,
          buildRequest(previewOpenArtifact, input, traceId),
          traceId,
        );
      },
    }),
  });
}
