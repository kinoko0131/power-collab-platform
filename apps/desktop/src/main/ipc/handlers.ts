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
  agentPing,
  appGetVersion,
  appHealth,
  authLogin,
  authLogout,
  authMe,
  createAppError,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsUnwatch,
  fsWatch,
  modelChat,
  settingsGet,
  settingsSet,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
} from '@aster/contracts';
import type { z } from 'zod';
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
  /** 发起任务的统一鉴权门禁；缺省时不拦截（仅测试/无身份装配） */
  readonly taskGate?: TaskGate;
  /** 便于测试注入固定时钟；生产默认 Date.now */
  readonly now?: () => number;
}

export interface IpcHandlerContext {
  readonly traceId: string;
  /** 通道超时后会 abort，处理器应把该信号继续传给下游 */
  readonly signal: AbortSignal;
}

export type IpcChannelHandler = (request: unknown, context: IpcHandlerContext) => Promise<unknown>;

/** 适配器只接收已通过通道 schema 校验的请求；返回值再由 router 用 response schema 校验 */
export type HostCall<Req> = (request: Req, signal: AbortSignal) => Promise<unknown>;

/**
 * 宿主服务适配器集合。每个方法由对应模块分支实现并注入，
 * 契约分支不提供默认实现，避免形成第二套业务逻辑。
 */
export interface HostServiceAdapters {
  /** K3 身份端口：由组合根注入同一个 AuthService 实例，缺省时登录通道 UNIMPLEMENTED */
  readonly auth?: {
    readonly login?: HostCall<z.infer<typeof authLogin.request>>;
    readonly logout?: HostCall<z.infer<typeof authLogout.request>>;
    readonly me?: HostCall<z.infer<typeof authMe.request>>;
    /** 取消进行中的登录（契约版通道 auth.login.cancel）；幂等 */
    readonly cancelLogin?: HostCall<{ readonly traceId: string }>;
    /** 启动恢复状态只读视图（契约版通道 auth.startupState） */
    readonly startupState?: HostCall<{ readonly traceId: string }>;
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
  };
  readonly settings?: {
    readonly get?: HostCall<z.infer<typeof settingsGet.request>>;
    readonly set?: HostCall<z.infer<typeof settingsSet.request>>;
  };
  readonly model?: {
    readonly chat?: HostCall<z.infer<typeof modelChat.request>>;
  };
}

/** 已登记但模块尚未装配：抛出已登记错误码，由 router 映射成失败信封 */
function unbound(channelName: string, traceId: string): never {
  throw createAppError('ASTER-IPC-UNIMPLEMENTED', traceId, { channel: channelName });
}

/**
 * 生成「解析请求 → 取适配器 → 调用」的接线函数。
 * 适配器缺失时不执行任何业务动作，直接以 UNIMPLEMENTED 失败。
 */
function bindHostChannel<C extends { readonly name: string; readonly request: z.ZodTypeAny }>(
  channel: C,
  host: HostServiceAdapters,
  pick: (host: HostServiceAdapters) => HostCall<z.infer<C['request']>> | undefined,
): IpcChannelHandler {
  return async (rawRequest, context) => {
    const request = channel.request.parse(rawRequest);
    const call = pick(host);
    if (call === undefined) {
      return unbound(channel.name, context.traceId);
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

  // 顺序与 IPC_CHANNELS 一致：M0 基座 → M1 workspace/file → M3 settings/model。
  // 注释不得写进 Map 条目之间，否则 gate:ipc-ledger 会把注释并进相邻条目而漏判。
  return new Map<string, IpcChannelHandler>([
    [appGetVersion.name, handleGetVersion],
    [appHealth.name, handleHealth],
    [agentPing.name, handlePing],
    [authLogin.name, bind(authLogin, host, (h) => h.auth?.login)],
    [authLogout.name, bind(authLogout, host, (h) => h.auth?.logout)],
    [authMe.name, bind(authMe, host, (h) => h.auth?.me)],
    [workspaceOpen.name, bind(workspaceOpen, host, (h) => h.workspace?.open)],
    [workspaceCreate.name, bind(workspaceCreate, host, (h) => h.workspace?.create)],
    [workspaceListRecent.name, bind(workspaceListRecent, host, (h) => h.workspace?.listRecent)],
    [
      workspaceRemoveRecent.name,
      bind(workspaceRemoveRecent, host, (h) => h.workspace?.removeRecent),
    ],
    [fsReadDir.name, bind(fsReadDir, host, (h) => h.fs?.readDir)],
    [fsReadFile.name, bind(fsReadFile, host, (h) => h.fs?.readFile)],
    [fsSave.name, bind(fsSave, host, (h) => h.fs?.save)],
    [fsWatch.name, bind(fsWatch, host, (h) => h.fs?.watch)],
    [fsUnwatch.name, bind(fsUnwatch, host, (h) => h.fs?.unwatch)],
    [workspaceSetTrust.name, bind(workspaceSetTrust, host, (h) => h.workspace?.setTrust)],
    [settingsGet.name, bind(settingsGet, host, (h) => h.settings?.get)],
    [settingsSet.name, bind(settingsSet, host, (h) => h.settings?.set)],
    [modelChat.name, bind(modelChat, host, (h) => h.model?.chat)],
  ]);
}
