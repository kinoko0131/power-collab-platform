/**
 * 宿主装配入口（K1）。
 *
 * 把「已验收但未接线」的内核库装进产品：
 * - workspace / fs → @aster/workspace-fs + @aster/editor-host（真实调用链）；
 * - project / settings → 最近项目持久化 + 设置端口（K3 负责密钥加密，这里只保留接口）；
 * - model → M3 `@aster/model-provider` + `services/model-gateway`（真实 `streamChat`）；
 *   设置/密钥端口由 K3 注入，未接线时 `model.chat` 如实返回 ASTER-SECRET-UNAVAILABLE。
 *
 * 会话与回合在本文件实例化：`packages/storage` 当前为空（K3 未落地），因此使用
 * `agent-state-store` 的真实 JSON 落盘作为会话/任务读源，回合端口基于
 * checkpoint + workspace-fs 真实推进。K3 合体后可用同接口替换，契约不变。
 *
 * 作者：Sam（@sam）
 */
import { createTraceId, type ErrorCode } from '@aster/contracts';
import {
  AgentRuntimeError,
  CheckpointStore,
  RUNTIME_ERROR_CODES,
  type MarketToolPort,
  type RuntimeErrorCode,
} from '@aster/agent-runtime';
import { refreshRecentProjectAvailability, type WatchFactory } from '@aster/workspace-fs';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** 工具结果可能带契约层错误码，收敛到运行时集合，未登记统一 INTERNAL */
function toRuntimeCode(code: ErrorCode | undefined): RuntimeErrorCode {
  if (code !== undefined && (RUNTIME_ERROR_CODES as readonly string[]).includes(code)) {
    return code as RuntimeErrorCode;
  }
  return 'ASTER-INTERNAL';
}
import type { HostServiceAdapters } from '../ipc/handlers.js';
import type { AgentEventHub } from '../agent/event-hub.js';
import { createAgentStateStore, type AgentStateStore } from './agent-state-store.js';
import { createTaskToolRuntime } from './agent-tools.js';
import { createMarketHost, type MarketChangeDraft, type MarketHost } from './market-host.js';
import { createMarketAuditSink } from './market-audit.js';
import { ExtensionHost } from '@aster/extension-host';
import {
  createAgentTurnHost,
  type AgentTurnPort,
  type ProposePatchPort,
  type WritePatchInput,
} from './agent-turn-host.js';
import type { PlanProposalPort } from './plan-proposal.js';
import { buildTurnContext, DEFAULT_WINDOW_TOKENS } from './context-pipeline.js';
import { createModelHost, type ModelHost, type ModelHostOptions } from './model-host.js';
import { createToolLoop } from './tool-loop.js';
import {
  createModelDiffRegistry,
  publishModelDiffProposal,
} from './model-diff-registry.js';
import type { ApprovalGateway } from '../agent/approval-service.js';
import { createJsonRecentProjectStore, type RecentProjectStore } from './recent-store.js';
import { createSessionHost, type SessionPort } from './session-host.js';
import type { SettingsPort } from './settings-host.js';
import { createSettingsHost } from './settings-host.js';
import { createWorkspaceHost, projectIdForPath, type WatchEventSink } from './workspace-host.js';

export interface HostAdapterOptions {
  /** 最近项目 JSON 的绝对路径（生产由 app.getPath('userData') 推导） */
  readonly recentStorePath: string;
  readonly settings?: SettingsPort;
  /** 模型宿主选项：settings/resolveSecret 端口 + 事件出口（生产注入 AgentEventHub.publish） */
  readonly model?: ModelHostOptions;
  readonly now?: () => number;
  readonly onWatchEvent?: WatchEventSink;
  readonly watchFactory?: WatchFactory;
  readonly onStoreCorrupt?: () => void;
  /** 测试可注入替身；生产使用 JSON 文件实现 */
  readonly store?: RecentProjectStore;
  /** 会话/任务状态目录；默认沿用最近项目文件所在目录下的 agent-state */
  readonly agentStateRoot?: string;
  /** checkpoint 目录；默认沿用最近项目文件所在目录下的 checkpoints */
  readonly checkpointRoot?: string;
  /** 事件中心：回合停点事件与审批事件由此发射 */
  readonly events?: AgentEventHub;
  /** M2 提案生产者接入缝 */
  readonly proposePatch?: ProposePatchPort;
  /** 计划生产者接入缝；缺省用确定性计划器（spec/54 §6.1） */
  readonly planProposal?: PlanProposalPort;
  /** 测试可注入状态存储；生产使用真实 JSON 存储 */
  readonly agentStore?: AgentStateStore;
  /** M1 市场端口的装配参数；未配置时市场通道保持 UNIMPLEMENTED */
  readonly market?: MarketAdapterOptions;
  /** 市场状态变化出口；由主进程注入 MarketEventHub.publish */
  readonly onMarketChange?: (draft: MarketChangeDraft) => void;
  /** 用户审批网关；注入后 R2 工具调用才有"批准"来源（缺失时按拒绝回灌） */
  readonly approvals?: ApprovalGateway;
}

export interface MarketAdapterOptions {
  readonly gatewayBaseUrl: string;
  /** 管理后台基址：市场三条审计由主进程带当前会话上报 */
  readonly adminBaseUrl: string;
  readonly tokenProvider: () => string | null;
  readonly installRoot: string;
  /** M1 安装源目录：当前仅支持目录型 hello-world 包 */
  readonly catalogSourceDir: string;
  readonly auditFile: string;
  readonly allowedFileRoots: readonly string[];
  readonly trustedKeys: Readonly<Record<string, string>>;
}

export interface HostAdapters extends Omit<HostServiceAdapters, 'model'> {
  /** 模型宿主：比 IPC 写入面多 expose `verify`（连通性测试复用同一 transport） */
  readonly model: ModelHost;
  readonly sessions: SessionPort;
  readonly turns: AgentTurnPort;
  dispose(): Promise<void>;
}

/**
 * diff 提案默认执行体：复用 model-gateway（`modelHost.chat`）。
 *
 * 装配根默认注入它，使 `agent.runStep` 的 diff 停点走**真实模型调用**：
 * - 已注入 K3 密钥端口时可真正产出文件内容；
 * - 未注入密钥端口时 chat 抛 `ASTER-SECRET-UNAVAILABLE`（真实调用后的明确失败码），
 *   不再退化成“永远 AGENT-UNAVAILABLE”。
 * 集成方可用 `options.proposePatch` 覆盖为 M2 的产出。
 */
export function createModelProposePatch(
  modelHost: ModelHost,
  store: AgentStateStore,
): ProposePatchPort {
  return async (input) => {
    // 主进程自建上下文：系统提示 + 会话历史 + 本轮目标；超预算由流水线先压缩
    const base =
      input.sessionId === undefined
        ? [
            {
              role: 'system' as const,
              content: [
                {
                  type: 'text' as const,
                  text: '你是代码编辑助手。只返回修改后的完整文件内容，不要解释，不要 Markdown 代码块。',
                },
              ],
            },
            {
              role: 'user' as const,
              content: [
                {
                  type: 'text' as const,
                  text: `任务 ${input.taskId}，步骤 ${input.stepId}，目标文件 ${input.target}。`,
                },
              ],
            },
          ]
        : (
            await buildTurnContext({
              store,
              sessionId: input.sessionId,
              instruction: input.instruction ?? '',
              windowTokens: (await modelHost.contextWindow?.()) ?? DEFAULT_WINDOW_TOKENS,
              target: input.target,
            })
          ).messages;
    const result = await modelHost.chat(
      {
        traceId: createTraceId(),
        messages: [
          ...base,
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `目标文件 ${input.target} 的当前内容：\n${input.baseline}`,
              },
            ],
          },
        ],
      },
      new AbortController().signal,
    );
    return { content: result.text };
  };
}

export function createHostAdapters(options: HostAdapterOptions): HostAdapters {
  const store = options.store ?? createJsonRecentProjectStore(options.recentStorePath);
  const workspaceHost = createWorkspaceHost({
    store,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.onWatchEvent === undefined ? {} : { onWatchEvent: options.onWatchEvent }),
    ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
    ...(options.onStoreCorrupt === undefined ? {} : { onStoreCorrupt: options.onStoreCorrupt }),
  });
  const settingsHost = createSettingsHost(options.settings);
  // 回合端口尚未创建时先留引用：模型断流回调需要写回同一份任务台账
  const turnsRef: { current?: AgentTurnPort } = {};
  const modelHost = createModelHost({
    ...(options.model ?? {}),
    ...(options.now === undefined ? {} : { now: options.now }),
    onStreamFailure: (input) => turnsRef.current?.recordStreamFailure?.(input),
  });

  const baseDir = dirname(options.recentStorePath);
  const agentStore =
    options.agentStore ??
    createAgentStateStore(options.agentStateRoot ?? join(baseDir, 'agent-state'));
  const now = options.now ?? Date.now;
  // 会话归属：未显式传 projectId 时取活动工作区的稳定 ID（spec/54 §8）
  const sessions = createSessionHost({
    store: agentStore,
    now,
    defaultProjectId: () => workspaceHost.activeProjectId(),
  });
  const checkpointRoot = options.checkpointRoot ?? join(baseDir, 'checkpoints');
  // 模型循环提案登记：applyDiff/revertDiff 在任务记录缺失时按 diffId 回退查找
  const modelDiffs = createModelDiffRegistry();
  /**
   * diff 落盘端口：每次 apply 构造任务级 ToolBus（生命周期 = 一次 apply 批次）。
   * 写盘统一走 fs.write_file：checkpoint 覆盖校验 + 一次性审批令牌 + 原子替换。
   */
  let marketPortRef: MarketToolPort | undefined;
  const writePatch = async (input: WritePatchInput): Promise<void> => {
    const checkpoints = new CheckpointStore({
      workspaceRoot: input.workspace.root.realRootPath,
      checkpointRoot: input.checkpointRoot,
      now,
    });
    const runtime = createTaskToolRuntime({
      workspace: input.workspace.root,
      checkpoints,
      taskId: input.taskId,
      sessionId: input.sessionId,
      now,
      ...(marketPortRef === undefined ? {} : { market: marketPortRef }),
    });
    const result = await runtime.writeFile({
      path: input.path,
      content: input.content,
      baselineSha256: input.baselineSha256,
      checkpointId: input.checkpointId,
      plan: input.plan,
      stepId: input.stepId,
      traceId: input.traceId,
      signal: input.signal,
    });
    if (result.status !== 'ok') {
      throw new AgentRuntimeError(toRuntimeCode(result.error?.code), {
        path: input.path,
        callId: result.callId,
        reason: 'write_file_failed',
      });
    }
  };
  // 会话级根：projectId → 本进程已打开 descriptor；缺失/未打开返回 null 由回合端口回落活动根
  const workspaceForSession = async (
    sessionId: string,
  ): Promise<ReturnType<typeof workspaceHost.activeWorkspace>> => {
    const sessions = await agentStore.readSessions();
    const projectId = sessions.find((item) => item.id === sessionId)?.projectId ?? null;
    if (projectId === null) return null;
    return workspaceHost.workspaceForProject(projectId);
  };
  const turns = createAgentTurnHost({
    store: agentStore,
    workspace: () => workspaceHost.activeWorkspace(),
    workspaceForSession,
    checkpointRoot,
    now,
    ...(options.events === undefined ? {} : { events: options.events }),
    // 用户中断必须先停流再落库：把 model-host 的在飞流登记接到回合取消端口
    cancelStream: async ({ sessionId, turnId }) => modelHost.cancel(sessionId, turnId),
    // 装配根默认接线 model-gateway；测试/集成方可用 options.proposePatch 覆盖
    proposePatch: options.proposePatch ?? createModelProposePatch(modelHost, agentStore),
    ...(options.planProposal === undefined ? {} : { planProposal: options.planProposal }),
    modelDiffs,
    writePatch,
  });
  // 延迟绑定：model-host 构造时回合端口还不存在，这里补上断流落库通路
  turnsRef.current = turns;

  const handleProjectList = async (): Promise<unknown> => {
    const loaded = await store.load();
    if (loaded.corrupt) {
      options.onStoreCorrupt?.();
    }
    const refreshed = await refreshRecentProjectAvailability(loaded.entries, async (itemPath) => {
      try {
        return (await stat(itemPath)).isDirectory();
      } catch {
        return false;
      }
    });
    return {
      projects: refreshed.map((entry) => ({
        id: projectIdForPath(entry.path),
        name: entry.name,
        path: entry.path,
        lastActiveAt: entry.lastOpenedAt,
      })),
    };
  };

  const marketExtensionHost =
    options.market === undefined
      ? undefined
      : new ExtensionHost({
          installRoot: options.market.installRoot,
          allowedFileRoots: options.market.allowedFileRoots,
          trustedKeys: options.market.trustedKeys,
          // 沙箱子进程入口与 main bundle 同目录（构建时复制，见 scripts/build.mjs）
          sandboxWorkerPath: join(__dirname, 'sandbox-worker.cjs'),
          auditSink: createMarketAuditSink({
            auditFile: options.market.auditFile,
            adminBaseUrl: options.market.adminBaseUrl,
            tokenProvider: options.market.tokenProvider,
          }),
        });
  const marketHost: MarketHost | undefined =
    options.market === undefined || marketExtensionHost === undefined
      ? undefined
      : createMarketHost({
          gatewayBaseUrl: options.market.gatewayBaseUrl,
          tokenProvider: options.market.tokenProvider,
          catalogSourceDir: options.market.catalogSourceDir,
          extensionHost: marketExtensionHost,
          ...(options.onMarketChange === undefined ? {} : { emitChange: options.onMarketChange }),
        });
  // 市场端口只在这里落地：Agent 工具层不直接持有 ExtensionHost，许可与审计仍走 market-host
  marketPortRef = marketHost === undefined ? undefined : createMarketToolPort(marketHost);

  /**
   * 回合工具循环（spec/57 §3）。
   * 每个回合现建任务级 ToolBus（不跨回合共享状态）；无工作区或无会话上下文时退化为纯文本。
   */
  const buildTurnRuntime = async (
    sessionId: string,
    turnId: string,
  ): Promise<Awaited<ReturnType<typeof createTaskToolRuntime>> | null> => {
    const workspace =
      (await workspaceForSession(sessionId)) ?? workspaceHost.activeWorkspace();
    if (workspace === null) return null;
    const checkpoints = new CheckpointStore({
      workspaceRoot: workspace.root.realRootPath,
      checkpointRoot,
      now,
    });
    return createTaskToolRuntime({
      workspace: workspace.root,
      checkpoints,
      taskId: turnId,
      sessionId,
      now,
      ...(marketPortRef === undefined ? {} : { market: marketPortRef }),
    });
  };

  const modelWithTools: ModelHost = {
    ...modelHost,
    chat: async (input, signal) => {
      // 纯文本回合（无 sessionId/turnId 或无可装配工具）不进入循环
      if (input.sessionId === undefined || input.turnId === undefined) {
        return modelHost.chat(input, signal);
      }
      const runtime = await buildTurnRuntime(input.sessionId, input.turnId);
      if (runtime === null) return modelHost.chat(input, signal);
      const loop = createToolLoop({
        chat: (request, loopSignal) => modelHost.chat(request, loopSignal),
        runtime,
        ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
        now,
        // 模型自主提议 → 登记提案 + 推送 tool.result（渲染层复用既有 diff 卡片）
        onDiffProposed: (proposal) => {
          publishModelDiffProposal(
            { ...proposal, now: now() },
            {
              registry: modelDiffs,
              ...(options.events === undefined ? {} : { events: options.events }),
            },
          );
        },
      });
      const outcome = await loop.run(input, signal);
      return outcome.result;
    },
  };

  const adapters = {
    project: { list: handleProjectList },
    workspace: workspaceHost.workspace,
    fs: workspaceHost.fs,
    settings: settingsHost,
    model: modelWithTools,
    sessions,
    turns,
    async dispose() {
      // 同时回收工作区 watcher 与插件沙箱 worker 池，避免宿主进程退不掉
      await Promise.all([workspaceHost.dispose(), marketExtensionHost?.dispose()]);
    },
  };
  // exactOptionalPropertyTypes 下不能把 market: undefined 塞进可选字段，分两支返回
  return marketHost === undefined ? adapters : { ...adapters, market: marketHost };
}

/**
 * 把 MarketHost 收窄成 Agent 工具可用的端口。
 * Agent 只能"安装/调用/列出"，拿不到包目录与审计句柄；许可校验仍在 market-host 内。
 */
function createMarketToolPort(host: MarketHost): MarketToolPort {
  // 工具调用不共享取消信号；超时由宿主内部 AbortSignal.timeout 兜底
  const signal = new AbortController().signal;
  return {
    async list() {
      const listed = await host.list({ traceId: createTraceId() }, signal);
      return {
        items: listed.items.map((item) => ({
          packageId: item.packageId,
          name: item.name,
          version: item.version,
          installed: item.installed,
          installedVersion: item.installedVersion,
        })),
      };
    },
    async install(packageId) {
      const result = await host.install({ traceId: createTraceId(), packageId }, signal);
      return {
        packageId: result.packageId,
        version: result.version,
        digest: result.digest,
        keyId: result.keyId,
      };
    },
    async invoke(input) {
      const result = await host.invoke(
        {
          traceId: createTraceId(),
          packageId: input.packageId,
          commandId: input.commandId,
          ...(input.files === undefined ? {} : { files: input.files }),
        },
        signal,
      );
      return { invokeId: result.invokeId, result: result.result, durationMs: result.durationMs };
    },
  };
}
