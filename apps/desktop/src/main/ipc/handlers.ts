/**
 * IPC 业务处理器：M0 的 3 个通道 + M1 workspace/file 与 M3 settings/model 的接线。
 *
 * 处理器不直接接触 ipcMain，也不做来源校验；参数校验、超时、错误映射
 * 统一由 router 负责，这里只关心业务返回值。
 *
 * 宿主通道只做接线，不含业务逻辑：真实实现由各模块分支经 `HostServiceAdapters`
 * 注入；未注入时返回 `ASTER-IPC-UNIMPLEMENTED`（已登记错误码），
 * 绝不在契约层偷偷写一份临时实现。
 *
 * 作者：Sam（@sam）
 */
import {
  AgentPingResultSchema,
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
  fsReadDir,
  fsReadFile,
  fsSave,
  fsSubscribeEvents,
  fsUnsubscribeEvents,
  fsUnwatch,
  fsWatch,
  modelChat,
  modelList,
  modelRemove,
  modelSave,
  marketDetail,
  marketEvents,
  marketDownload,
  marketInstall,
  marketInvoke,
  marketList,
  marketSetEnabled,
  marketUninstall,
  marketUpdate,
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
  terminalCancel,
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
} from '@aster/contracts';
import type { z } from 'zod';
import type { ApprovalGateway } from '../agent/approval-service.js';
import type { AgentEventHub, IpcEventSender } from '../agent/event-hub.js';
import type { MarketEventHub } from '../host/market-events.js';
import type { AgentTurnPort } from '../host/agent-turn-host.js';
import type { SessionPort } from '../host/session-host.js';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import { isDomainError } from '../services/auth/auth-errors.js';
import type { TaskGate } from '../services/auth/task-gate.js';

export interface IpcHandlerDeps {
  readonly version: string;
  readonly buildId: string;
  readonly startedAt: number;
  readonly agent: AgentSupervisor;
  /** 宿主服务适配器；缺省时所有宿主通道返回 UNIMPLEMENTED */
  readonly host?: HostServiceAdapters;
  /** 审批应答服务；未装配时审批通道返回 ASTER-AGENT-UNAVAILABLE */
  readonly approvals?: ApprovalGateway;
  /** M→R 事件订阅中心；未装配时订阅通道返回 ASTER-AGENT-UNAVAILABLE */
  readonly events?: AgentEventHub;
  /** 市场变化推送中心；未装配时 market.events 返回 ASTER-INTERNAL */
  readonly marketEvents?: MarketEventHub;
  /** 会话存储端口（K3 注入）；未装配时返回 ASTER-SESSION-UNAVAILABLE */
  readonly sessions?: SessionPort;
  /** Agent 回合端口（M2 注入）；未装配时返回 ASTER-AGENT-UNAVAILABLE */
  readonly turns?: AgentTurnPort;
  /** 原生目录选择器（主进程外壳注入 dialog 实现） */
  readonly pickFolder?: () => Promise<string | null>;
  /** 发起任务的统一鉴权门禁；缺省时不拦截（仅测试/无身份装配） */
  readonly taskGate?: TaskGate;
  /** 便于测试注入固定时钟；生产默认 Date.now */
  readonly now?: () => number;
}

export interface IpcHandlerContext {
  readonly traceId: string;
  /** 通道超时后会 abort，处理器应把该信号继续传给下游 */
  readonly signal: AbortSignal;
  /** 事件订阅需要按发送端登记；非事件通道可缺省 */
  readonly sender?: IpcEventSender;
}

export type IpcChannelHandler = (request: unknown, context: IpcHandlerContext) => Promise<unknown>;

/** 适配器只接收已通过通道 schema 校验的请求；返回值再由 router 用 response schema 校验 */
export type HostCall<Req> = (request: Req, signal: AbortSignal) => Promise<unknown>;

/**
 * 宿主服务适配器集合。每个方法由对应模块分支实现并注入，
 * 契约分支不提供默认实现，避免形成第二套业务逻辑。
 */
export interface HostServiceAdapters {
  /** 项目列表读取（recent-projects 持久化 + 可用性刷新） */
  readonly project?: {
    readonly list?: HostCall<z.infer<typeof projectList.request>>;
  };
  /** K3 身份端口：由组合根注入同一个 AuthService 实例，缺省时登录通道 UNIMPLEMENTED */
  readonly account?: {
    readonly get?: HostCall<z.infer<typeof accountGet.request>>;
  };
  readonly auth?: {
    readonly login?: HostCall<z.infer<typeof authLogin.request>>;
    readonly cancelLogin?: HostCall<z.infer<typeof authLoginCancel.request>>;
    readonly logout?: HostCall<z.infer<typeof authLogout.request>>;
    readonly me?: HostCall<z.infer<typeof authMe.request>>;
    /** 启动恢复状态只读视图（契约版通道 auth.startupState）；cancelLogin 已在同组按契约声明 */
    readonly startupState?: HostCall<z.infer<typeof authStartupState.request>>;
  };
  readonly workspace?: {
    readonly open?: HostCall<z.infer<typeof workspaceOpen.request>>;
    readonly create?: HostCall<z.infer<typeof workspaceCreate.request>>;
    readonly listRecent?: HostCall<z.infer<typeof workspaceListRecent.request>>;
    readonly removeRecent?: HostCall<z.infer<typeof workspaceRemoveRecent.request>>;
    readonly setTrust?: HostCall<z.infer<typeof workspaceSetTrust.request>>;
  };
  readonly fs?: {
    readonly readDir?: HostCall<z.infer<typeof fsReadDir.request>>;
    readonly readFile?: HostCall<z.infer<typeof fsReadFile.request>>;
    readonly save?: HostCall<z.infer<typeof fsSave.request>>;
    readonly watch?: HostCall<z.infer<typeof fsWatch.request>>;
    readonly unwatch?: HostCall<z.infer<typeof fsUnwatch.request>>;
    /** fs.events：订阅/解绑工作区增量推送（推送由主进程 webContents.send 落地） */
    readonly subscribeEvents?: HostCall<z.infer<typeof fsSubscribeEvents.request>>;
    readonly unsubscribeEvents?: HostCall<z.infer<typeof fsUnsubscribeEvents.request>>;
  };
  /** P1 终端：run/cancel 走终端服务；hub 负责输出订阅（缺省时执行通道 UNIMPLEMENTED） */
  readonly terminal?: {
    readonly run?: HostCall<z.infer<typeof terminalRun.request>>;
    readonly cancel?: HostCall<z.infer<typeof terminalCancel.request>>;
    readonly events?: {
      subscribe(sender: IpcEventSender): string;
      unsubscribe(subscriptionId: string): void;
    };
  };
  readonly settings?: {
    readonly get?: HostCall<z.infer<typeof settingsGet.request>>;
    readonly set?: HostCall<z.infer<typeof settingsSet.request>>;
  };
  readonly model?: {
    readonly chat?: HostCall<z.infer<typeof modelChat.request>>;
    readonly list?: HostCall<z.infer<typeof modelList.request>>;
    /** 自定义模型写入面：与 settings.set 分离，未装配时对应通道 UNIMPLEMENTED */
    readonly save?: HostCall<z.infer<typeof modelSave.request>>;
    readonly remove?: HostCall<z.infer<typeof modelRemove.request>>;
  };
  /** K8 更新服务适配器；未注入时四个更新通道返回 UNIMPLEMENTED */
  readonly update?: {
    readonly check?: HostCall<z.infer<typeof updateCheck.request>>;
    readonly status?: HostCall<z.infer<typeof updateStatus.request>>;
    readonly download?: HostCall<z.infer<typeof updateDownload.request>>;
    readonly install?: HostCall<z.infer<typeof updateInstall.request>>;
  };
  /** M1 市场端口：列表/安装/调用；未注入时三条市场通道返回 UNIMPLEMENTED */
  readonly market?: {
    readonly list?: HostCall<z.infer<typeof marketList.request>>;
    readonly install?: HostCall<z.infer<typeof marketInstall.request>>;
    readonly invoke?: HostCall<z.infer<typeof marketInvoke.request>>;
    readonly detail?: HostCall<z.infer<typeof marketDetail.request>>;
    readonly uninstall?: HostCall<z.infer<typeof marketUninstall.request>>;
    readonly update?: HostCall<z.infer<typeof marketUpdate.request>>;
    readonly setEnabled?: HostCall<z.infer<typeof marketSetEnabled.request>>;
    readonly download?: HostCall<z.infer<typeof marketDownload.request>>;
    /** skill 数据资产读取；由 main 内 selector 调用，renderer 只消费结果 */
    readonly loadSkill?: HostCall<z.infer<typeof skillsLoad.request>>;
  };
  /** 自动化端口：定义 CRUD、手动运行与运行历史；未注入时四条通道 UNIMPLEMENTED */
  readonly automation?: {
    readonly list?: HostCall<z.infer<typeof automationList.request>>;
    readonly apply?: HostCall<z.infer<typeof automationApply.request>>;
    readonly run?: HostCall<z.infer<typeof automationRun.request>>;
    readonly runs?: HostCall<z.infer<typeof automationRuns.request>>;
  };
  /**
   * P7 二期内置预览：三条 Agent 面通道 + 一条打开产物通道。
   * 未注入时按 UNIMPLEMENTED 失败；面板缺失由实现层抛 ASTER-PREVIEW-NO-PANEL。
   */
  readonly preview?: {
    readonly navigate?: HostCall<z.infer<typeof previewNavigate.request>>;
    readonly screenshot?: HostCall<z.infer<typeof previewScreenshot.request>>;
    readonly console?: HostCall<z.infer<typeof previewConsole.request>>;
    readonly openArtifact?: HostCall<z.infer<typeof previewOpenArtifact.request>>;
  };
}

/** 已登记但模块尚未装配：抛出已登记错误码，由 router 映射成失败信封 */
function unbound(
  channelName: string,
  traceId: string,
  code: 'ASTER-IPC-UNIMPLEMENTED' | 'ASTER-MODEL-UNAVAILABLE' = 'ASTER-IPC-UNIMPLEMENTED',
): never {
  throw createAppError(code, traceId, { channel: channelName });
}

/**
 * 生成「解析请求 → 取适配器 → 调用」的接线函数。
 * 适配器缺失时不执行任何业务动作，直接以对应错误码失败：
 * 模型通道缺端口 = 网关未装配（ASTER-MODEL-UNAVAILABLE），其余通道仍为 UNIMPLEMENTED。
 */
function bindHostChannel<C extends { readonly name: string; readonly request: z.ZodTypeAny }>(
  channel: C,
  host: HostServiceAdapters,
  pick: (host: HostServiceAdapters) => HostCall<z.infer<C['request']>> | undefined,
  missingCode: 'ASTER-IPC-UNIMPLEMENTED' | 'ASTER-MODEL-UNAVAILABLE' = 'ASTER-IPC-UNIMPLEMENTED',
): IpcChannelHandler {
  return async (rawRequest, context) => {
    const request = channel.request.parse(rawRequest);
    const call = pick(host);
    if (call === undefined) {
      return unbound(channel.name, context.traceId, missingCode);
    }
    return call(request, context.signal);
  };
}

export function createIpcHandlers(deps: IpcHandlerDeps): ReadonlyMap<string, IpcChannelHandler> {
  const now = deps.now ?? Date.now;
  const host = deps.host ?? {};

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
    // 唯一 agent 任务入口：未登录/过期/锁定一律在此拒绝，错误码复用 AUTH 既有码。
    // 门禁只读本地会话，断网但会话有效仍会放行（离线不等于未登录）。
    try {
      deps.taskGate?.assertCanStartTask();
    } catch (error) {
      if (isDomainError(error)) throw createAppError(error.code, request.traceId);
      throw error;
    }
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

  const bind = bindHostChannel;

  const handleProjectList: IpcChannelHandler = async (rawRequest, context) => {
    const request = projectList.request.parse(rawRequest);
    return bindHostChannel(projectList, host, (h) => h.project?.list)(request, context);
  };

  const handlePickFolder: IpcChannelHandler = async (rawRequest) => {
    const request = workspacePickFolder.request.parse(rawRequest);
    if (deps.pickFolder === undefined) {
      throw createAppError('ASTER-WORKSPACE-PICKER-UNAVAILABLE', request.traceId, {
        channel: workspacePickFolder.name,
      });
    }
    return { path: await deps.pickFolder() };
  };

  // 会话端口由 K3 注入；缺失时返回可区分的不可用码，而不是统一 UNIMPLEMENTED
  const requireSessions = (traceId: string): SessionPort => {
    if (deps.sessions === undefined) {
      throw createAppError('ASTER-SESSION-UNAVAILABLE', traceId, { channel: sessionList.name });
    }
    return deps.sessions;
  };

  const handleSessionList: IpcChannelHandler = async (rawRequest, context) => {
    // 解析即校验；列表请求没有业务字段
    sessionList.request.parse(rawRequest);
    return requireSessions(context.traceId).list(context.signal);
  };

  const handleSessionLoad: IpcChannelHandler = async (rawRequest, context) => {
    const request = sessionLoad.request.parse(rawRequest);
    return requireSessions(context.traceId).load(
      { taskId: request.taskId, traceId: request.traceId },
      context.signal,
    );
  };

  const handleSessionCreate: IpcChannelHandler = async (rawRequest, context) => {
    const request = sessionCreate.request.parse(rawRequest);
    return requireSessions(context.traceId).create(
      {
        ...(request.name === undefined ? {} : { name: request.name }),
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        ...(request.skillPackageIds === undefined
          ? {}
          : { skillPackageIds: request.skillPackageIds }),
        traceId: request.traceId,
      },
      context.signal,
    );
  };

  const handleSessionRename: IpcChannelHandler = async (rawRequest, context) => {
    const request = sessionRename.request.parse(rawRequest);
    return requireSessions(context.traceId).rename(
      {
        sessionId: request.sessionId,
        name: request.name,
        traceId: request.traceId,
      },
      context.signal,
    );
  };

  const handleSessionUpdate: IpcChannelHandler = async (rawRequest, context) => {
    const request = sessionUpdate.request.parse(rawRequest);
    return requireSessions(context.traceId).update(
      {
        sessionId: request.sessionId,
        skillPackageIds: request.skillPackageIds,
        traceId: request.traceId,
      },
      context.signal,
    );
  };

  const requireTurns = (traceId: string): AgentTurnPort => {
    if (deps.turns === undefined) {
      throw createAppError('ASTER-AGENT-UNAVAILABLE', traceId, { channel: agentSend.name });
    }
    return deps.turns;
  };

  const handleAgentSend: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentSend.request.parse(rawRequest);
    return requireTurns(context.traceId).send(
      { sessionId: request.sessionId, content: request.content, traceId: request.traceId },
      context.signal,
    );
  };

  const handleAgentCancel: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentCancel.request.parse(rawRequest);
    return requireTurns(context.traceId).cancel(
      { sessionId: request.sessionId, turnId: request.turnId, traceId: request.traceId },
      context.signal,
    );
  };

  /** 推进一步直到下一个停点；停点语义由端口返回的 StepOutcome 表达（spec/12 §3.2）。 */
  const handleAgentRunStep: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentRunStep.request.parse(rawRequest);
    return requireTurns(context.traceId).runStep(
      { taskId: request.taskId, stepId: request.stepId, traceId: request.traceId },
      context.signal,
    );
  };

  const handleAgentApplyDiff: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentApplyDiff.request.parse(rawRequest);
    return requireTurns(context.traceId).applyDiff(
      {
        taskId: request.taskId,
        diffId: request.diffId,
        checkpointId: request.checkpointId,
        traceId: request.traceId,
        ...(request.hunks === undefined ? {} : { hunks: request.hunks }),
      },
      context.signal,
    );
  };

  const handleAgentRevertDiff: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentRevertDiff.request.parse(rawRequest);
    return requireTurns(context.traceId).revertDiff(
      {
        taskId: request.taskId,
        diffId: request.diffId,
        checkpointId: request.checkpointId,
        traceId: request.traceId,
      },
      context.signal,
    );
  };

  const handleApprove: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentApprove.request.parse(rawRequest);
    if (deps.approvals === undefined) {
      throw createAppError('ASTER-AGENT-UNAVAILABLE', context.traceId, {
        channel: agentApprove.name,
      });
    }
    return deps.approvals.decide(request, context.traceId);
  };

  const requireEventHub = (traceId: string): AgentEventHub => {
    if (deps.events === undefined) {
      throw createAppError('ASTER-AGENT-UNAVAILABLE', traceId, {
        channel: agentSubscribeEvents.name,
      });
    }
    return deps.events;
  };

  const handleSubscribeEvents: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentSubscribeEvents.request.parse(rawRequest);
    if (context.sender === undefined) {
      // 正常路由一定带 sender；缺失说明装配错误，不能静默吞掉
      throw createAppError('ASTER-INTERNAL', request.traceId, {
        channel: agentSubscribeEvents.name,
      });
    }
    return { subscriptionId: requireEventHub(context.traceId).subscribe(context.sender) };
  };

  const handleUnsubscribeEvents: IpcChannelHandler = async (rawRequest, context) => {
    const request = agentUnsubscribeEvents.request.parse(rawRequest);
    requireEventHub(context.traceId).unsubscribe(request.subscriptionId);
    return { ok: true };
  };

  const handleTerminalSubscribe: IpcChannelHandler = async (rawRequest, context) => {
    const request = terminalSubscribe.request.parse(rawRequest);
    if (context.sender === undefined || deps.host?.terminal?.events === undefined) {
      throw createAppError('ASTER-IPC-UNIMPLEMENTED', request.traceId, {
        channel: terminalSubscribe.name,
      });
    }
    return {
      subscriptionId: deps.host.terminal.events.subscribe(context.sender),
    };
  };

  const handleTerminalUnsubscribe: IpcChannelHandler = async (rawRequest) => {
    const request = terminalUnsubscribe.request.parse(rawRequest);
    deps.host?.terminal?.events?.unsubscribe(request.subscriptionId);
    return { ok: true };
  };

  /**
   * market.events：订阅通道。与 agent 事件不同，市场变化不要求按回合排队，
   * 因此只登记发送端；推送由 MarketEventHub 在状态变更后统一发出。
   */
  const handleMarketEvents: IpcChannelHandler = async (rawRequest, context) => {
    const request = marketEvents.request.parse(rawRequest);
    const hub = deps.marketEvents;
    if (context.sender === undefined || hub === undefined) {
      throw createAppError('ASTER-INTERNAL', request.traceId, {
        channel: marketEvents.name,
      });
    }
    return { subscriptionId: hub.subscribe(context.sender) };
  };

  // 顺序与 IPC_CHANNELS 一致。
  // 注释不得写进 Map 条目之间，否则 gate:ipc-ledger 会把注释并进相邻条目而漏判。
  // 模型通道缺端口 = M3 网关未装配，必须与“通道未实现”区分；该码在两通道契约中已声明。
  return new Map<string, IpcChannelHandler>([
    [appGetVersion.name, handleGetVersion],
    [appHealth.name, handleHealth],
    [agentPing.name, handlePing],
    [accountGet.name, bind(accountGet, host, (h) => h.account?.get)],
    [authLogin.name, bind(authLogin, host, (h) => h.auth?.login)],
    [authLoginCancel.name, bind(authLoginCancel, host, (h) => h.auth?.cancelLogin)],
    [authLogout.name, bind(authLogout, host, (h) => h.auth?.logout)],
    [authMe.name, bind(authMe, host, (h) => h.auth?.me)],
    [authStartupState.name, bind(authStartupState, host, (h) => h.auth?.startupState)],
    [projectList.name, handleProjectList],
    [sessionList.name, handleSessionList],
    [sessionCreate.name, handleSessionCreate],
    [sessionRename.name, handleSessionRename],
    [sessionUpdate.name, handleSessionUpdate],
    [sessionLoad.name, handleSessionLoad],
    [workspaceOpen.name, bind(workspaceOpen, host, (h) => h.workspace?.open)],
    [workspaceCreate.name, bind(workspaceCreate, host, (h) => h.workspace?.create)],
    [workspaceListRecent.name, bind(workspaceListRecent, host, (h) => h.workspace?.listRecent)],
    [
      workspaceRemoveRecent.name,
      bind(workspaceRemoveRecent, host, (h) => h.workspace?.removeRecent),
    ],
    [workspaceSetTrust.name, bind(workspaceSetTrust, host, (h) => h.workspace?.setTrust)],
    [workspacePickFolder.name, handlePickFolder],
    [fsReadDir.name, bind(fsReadDir, host, (h) => h.fs?.readDir)],
    [fsReadFile.name, bind(fsReadFile, host, (h) => h.fs?.readFile)],
    [fsSave.name, bind(fsSave, host, (h) => h.fs?.save)],
    [fsWatch.name, bind(fsWatch, host, (h) => h.fs?.watch)],
    [fsUnwatch.name, bind(fsUnwatch, host, (h) => h.fs?.unwatch)],
    [fsSubscribeEvents.name, bind(fsSubscribeEvents, host, (h) => h.fs?.subscribeEvents)],
    [fsUnsubscribeEvents.name, bind(fsUnsubscribeEvents, host, (h) => h.fs?.unsubscribeEvents)],
    [settingsGet.name, bind(settingsGet, host, (h) => h.settings?.get)],
    [settingsSet.name, bind(settingsSet, host, (h) => h.settings?.set)],
    [modelChat.name, bind(modelChat, host, (h) => h.model?.chat, 'ASTER-MODEL-UNAVAILABLE')],
    [modelList.name, bind(modelList, host, (h) => h.model?.list, 'ASTER-MODEL-UNAVAILABLE')],
    [modelSave.name, bind(modelSave, host, (h) => h.model?.save)],
    [modelRemove.name, bind(modelRemove, host, (h) => h.model?.remove)],
    [agentSend.name, handleAgentSend],
    [agentCancel.name, handleAgentCancel],
    [agentApprove.name, handleApprove],
    [agentSubscribeEvents.name, handleSubscribeEvents],
    [agentUnsubscribeEvents.name, handleUnsubscribeEvents],
    [agentRunStep.name, handleAgentRunStep],
    [agentApplyDiff.name, handleAgentApplyDiff],
    [agentRevertDiff.name, handleAgentRevertDiff],
    [updateCheck.name, bind(updateCheck, host, (h) => h.update?.check)],
    [updateStatus.name, bind(updateStatus, host, (h) => h.update?.status)],
    [updateDownload.name, bind(updateDownload, host, (h) => h.update?.download)],
    [updateInstall.name, bind(updateInstall, host, (h) => h.update?.install)],
    [marketList.name, bind(marketList, host, (h) => h.market?.list)],
    [marketInstall.name, bind(marketInstall, host, (h) => h.market?.install)],
    [marketInvoke.name, bind(marketInvoke, host, (h) => h.market?.invoke)],
    [marketDetail.name, bind(marketDetail, host, (h) => h.market?.detail)],
    [marketUninstall.name, bind(marketUninstall, host, (h) => h.market?.uninstall)],
    [marketUpdate.name, bind(marketUpdate, host, (h) => h.market?.update)],
    [marketSetEnabled.name, bind(marketSetEnabled, host, (h) => h.market?.setEnabled)],
    [marketDownload.name, bind(marketDownload, host, (h) => h.market?.download)],
    [marketEvents.name, handleMarketEvents],
    [skillsLoad.name, bind(skillsLoad, host, (h) => h.market?.loadSkill)],
    [terminalRun.name, bind(terminalRun, host, (h) => h.terminal?.run)],
    [terminalCancel.name, bind(terminalCancel, host, (h) => h.terminal?.cancel)],
    [terminalSubscribe.name, handleTerminalSubscribe],
    [terminalUnsubscribe.name, handleTerminalUnsubscribe],
    [automationList.name, bind(automationList, host, (h) => h.automation?.list)],
    [automationApply.name, bind(automationApply, host, (h) => h.automation?.apply)],
    [automationRun.name, bind(automationRun, host, (h) => h.automation?.run)],
    [automationRuns.name, bind(automationRuns, host, (h) => h.automation?.runs)],
    [previewNavigate.name, bind(previewNavigate, host, (h) => h.preview?.navigate)],
    [previewScreenshot.name, bind(previewScreenshot, host, (h) => h.preview?.screenshot)],
    [previewConsole.name, bind(previewConsole, host, (h) => h.preview?.console)],
    [previewOpenArtifact.name, bind(previewOpenArtifact, host, (h) => h.preview?.openArtifact)],
  ]);
}
