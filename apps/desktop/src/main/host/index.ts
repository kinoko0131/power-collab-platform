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
import { createAppError, createTraceId, type ErrorCode } from '@aster/contracts';
import {
  AgentRuntimeError,
  CheckpointStore,
  RUNTIME_ERROR_CODES,
  type MarketToolPort,
  type RuntimeErrorCode,
} from '@aster/agent-runtime';
import {
  createWorkspaceId,
  refreshRecentProjectAvailability,
  type WatchFactory,
} from '@aster/workspace-fs';
import { realpath, stat } from 'node:fs/promises';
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
  type SessionWorkspaceResolution,
  type SkillUsageSummary,
  type WritePatchInput,
} from './agent-turn-host.js';
import {
  buildSkillInjection,
  type PreviewToolPort,
  type SkillPromptLoader,
} from '@aster/agent-runtime';
import type { PlanProposalPort } from './plan-proposal.js';
import { buildTurnContext, DEFAULT_WINDOW_TOKENS } from './context-pipeline.js';
import { expandFileRefs } from './file-ref-expander.js';
import {
  createModelHost,
  type ModelChatRequest,
  type ModelHost,
  type ModelHostOptions,
} from './model-host.js';
import { createToolLoop } from './tool-loop.js';
import { createModelDiffRegistry, publishModelDiffProposal } from './model-diff-registry.js';
import { createChainedJsonlAuditSink } from '../audit/local-audit.js';
import { agentAuditFile } from '../audit/paths.js';
import type { ApprovalGateway } from '../agent/approval-service.js';
import { createJsonRecentProjectStore, type RecentProjectStore } from './recent-store.js';
import { createSessionHost, type SessionPort } from './session-host.js';
import type { SettingsPort } from './settings-host.js';
import { createSettingsHost } from './settings-host.js';
import { createWorkspaceHost, projectIdForPath, type WatchEventSink } from './workspace-host.js';
import type { WorkspaceHost } from './workspace-host.js';
import {
  createJsonWorkspaceDescriptorStore,
  type WorkspaceDescriptorStore,
} from './workspace-descriptor-store.js';

export interface HostAdapterOptions {
  /** 最近项目 JSON 的绝对路径（生产由 app.getPath('userData') 推导） */
  readonly recentStorePath: string;
  readonly settings?: SettingsPort;
  /** 模型宿主选项：settings/resolveSecret 端口 + 事件出口（生产注入 AgentEventHub.publish） */
  readonly model?: ModelHostOptions;
  readonly now?: () => number;
  readonly onWatchEvent?: WatchEventSink;
  /** fs.events 推送出口（生产由 main 注入 webContents.send） */
  readonly onFsEvent?: WatchEventSink;
  /** fs.events 去抖窗口（默认 250ms） */
  readonly fsDebounceMs?: number;
  readonly watchFactory?: WatchFactory;
  readonly onStoreCorrupt?: () => void;
  /** 测试可注入替身；生产使用 JSON 文件实现 */
  readonly store?: RecentProjectStore;
  /** descriptor 根路径持久化；默认与最近项目同目录下的 workspace-descriptors.json */
  readonly descriptorStore?: WorkspaceDescriptorStore;
  /** 会话/任务状态目录；默认沿用最近项目文件所在目录下的 agent-state */
  readonly agentStateRoot?: string;
  /** checkpoint 目录；默认沿用最近项目文件所在目录下的 checkpoints */
  readonly checkpointRoot?: string;
  /** diff 审阅审计 JSONL 路径；缺省时只保留记录内的 hunk 决策，不额外落审计文件 */
  readonly diffAuditFile?: string;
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
  /**
   * skill 注入：用户级选择与总开关。
   * 会话记录里的 `skillPackageIds` 优先于这里的 `packageIds`；`enabled: false` 全局关闭。
   */
  readonly skillInjection?: {
    readonly enabled?: boolean;
    readonly packageIds?: readonly string[];
  };
  /**
   * P7 二期预览端口：由组合根注入（依赖 guest 登记表与产物目录），
   * 同时用于 IPC 四条预览通道与 agent 浏览器工具。
   */
  readonly preview?: HostServiceAdapters['preview'];
  /** 浏览器工具使用的同一份预览端口（与 IPC 共用实现） */
  readonly previewToolPort?: PreviewToolPort;
  /** 市场状态变化出口；由主进程注入 MarketEventHub.publish */
  readonly onMarketChange?: (draft: MarketChangeDraft) => void;
  /** 用户审批网关；注入后 R2 工具调用才有"批准"来源（缺失时按拒绝回灌） */
  readonly approvals?: ApprovalGateway;
  /**
   * 文本回答步骤等待模型回合收尾的上限（毫秒）。只有组合根（真的按回合驱动
   * `model.chat`）才应开启；缺省不开启，runStep 保持"进入即无产出就失败"的老判定，
   * 让不带模型流的集成调用方不会等满超时。取值必须小于 runStep 通道的 120s 超时。
   */
  readonly turnAnswerWaitMs?: number;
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
  /** 项目 ID → 已打开工作区（终端命令的工作目录与信任度来源） */
  workspaceForProject(projectId: string): {
    readonly root: { readonly rootPath: string; readonly realRootPath: string };
    readonly readOnly: boolean;
    readonly trustState: 'trusted' | 'restricted';
  } | null;
  /** 会话/任务状态存储：组合根写入预览产物投影时复用同一实例 */
  readonly agentStore: AgentStateStore;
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
export interface SkillInjectionPatchOptions {
  readonly enabled?: boolean;
  /** 用户级默认选择；会话记录里的选择优先 */
  readonly packageIds?: readonly string[];
  /** 生产由 `ExtensionHost.loadSkill` 提供；缺省时不注入 */
  readonly loadSkill?: SkillPromptLoader;
}

/**
 * 无会话时的系统提示：仅按用户级选择注入；加载失败只跳过，不阻断提案。
 * 会话路径走 `buildTurnContext`，那里会把失败原因随结果返回。
 */
async function buildSessionlessBase(
  input: Parameters<ProposePatchPort>[0],
  skillOptions?: SkillInjectionPatchOptions,
): Promise<ModelChatRequest['messages']> {
  let systemText = '你是代码编辑助手。只返回修改后的完整文件内容，不要解释，不要 Markdown 代码块。';
  const packageIds = skillOptions?.packageIds ?? [];
  if (
    skillOptions?.enabled !== false &&
    skillOptions?.loadSkill !== undefined &&
    packageIds.length > 0
  ) {
    const injection = await buildSkillInjection({
      packageIds,
      load: skillOptions.loadSkill,
    });
    if (injection.section !== '') systemText = `${systemText}\n\n${injection.section}`;
  }
  return [
    {
      role: 'system',
      content: [{ type: 'text', text: systemText }],
    },
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `任务 ${input.taskId}，步骤 ${input.stepId}，目标文件 ${input.target}。`,
        },
      ],
    },
  ];
}

export function createModelProposePatch(
  modelHost: ModelHost,
  store: AgentStateStore,
  skillOptions?: SkillInjectionPatchOptions,
): ProposePatchPort {
  return async (input) => {
    // 主进程自建上下文：系统提示 + 会话历史 + 本轮目标；超预算由流水线先压缩
    let base: ModelChatRequest['messages'];
    let skillUsage: SkillUsageSummary | undefined;
    if (input.sessionId === undefined) {
      base = await buildSessionlessBase(input, skillOptions);
    } else {
      const context = await buildTurnContext({
        store,
        sessionId: input.sessionId,
        instruction: input.instruction ?? '',
        windowTokens: (await modelHost.contextWindow?.()) ?? DEFAULT_WINDOW_TOKENS,
        target: input.target,
        ...(skillOptions?.loadSkill === undefined
          ? {}
          : {
              skillInjection: {
                ...(skillOptions.enabled === undefined ? {} : { enabled: skillOptions.enabled }),
                packageIds: skillOptions.packageIds ?? [],
                load: skillOptions.loadSkill,
              },
            }),
      });
      base = context.messages;
      // 回合级追溯：把实际注入与失败原因带回 turn-host，写入任务活动流
      if (context.injectedSkills.length > 0 || context.skillFailures.length > 0) {
        skillUsage = {
          injected: context.injectedSkills.map((skill) => ({
            packageId: skill.packageId,
            version: skill.version,
            name: skill.name,
          })),
          failures: context.skillFailures.map((failure) => ({
            packageId: failure.packageId,
            code: failure.code,
            reason: failure.reason,
          })),
        };
      }
    }
    try {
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
      return { content: result.text, ...(skillUsage === undefined ? {} : { skillUsage }) };
    } catch (error) {
      // 模型失败时仍保留技能使用情况，供上层写入活动流后继续失败路径
      if (skillUsage !== undefined && typeof error === 'object' && error !== null) {
        Object.defineProperty(error, 'skillUsage', {
          value: skillUsage,
          enumerable: false,
          configurable: true,
        });
      }
      throw error;
    }
  };
}

export function createHostAdapters(options: HostAdapterOptions): HostAdapters {
  const store = options.store ?? createJsonRecentProjectStore(options.recentStorePath);
  const baseDir = dirname(options.recentStorePath);
  // 生产 recentStorePath 位于 userData；两条运行时入口必须续写菜单导出的同一条链。
  const agentAuditPath = agentAuditFile(baseDir);
  // descriptor 根路径与最近项目同目录落盘：用户删除“最近项目”不会让会话归属一起失效
  const descriptorStore =
    options.descriptorStore ??
    createJsonWorkspaceDescriptorStore(join(baseDir, 'workspace-descriptors.json'));
  const agentStore =
    options.agentStore ??
    createAgentStateStore(options.agentStateRoot ?? join(baseDir, 'agent-state'));
  /**
   * 会话引用的 projectId 集合：descriptor 淘汰时据此保命。
   * 读台账失败时抛出，workspace-host 会跳过本次淘汰（宁可超限也不误删）。
   */
  const referencedProjectIds = async (): Promise<readonly string[]> => {
    const records = await agentStore.readSessions();
    return records
      .map((record) => record.projectId)
      .filter((projectId): projectId is string => projectId !== null && projectId !== undefined);
  };
  const workspaceHost = createWorkspaceHost({
    store,
    descriptors: descriptorStore,
    referencedProjectIds,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.onWatchEvent === undefined ? {} : { onWatchEvent: options.onWatchEvent }),
    ...(options.onFsEvent === undefined ? {} : { onFsEvent: options.onFsEvent }),
    ...(options.fsDebounceMs === undefined ? {} : { fsDebounceMs: options.fsDebounceMs }),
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
   * 市场端口占位：真正的 marketHost 在本函数后段才装配，前面的 writePatch / buildTurnRuntime
   * 闭包必须先持有该变量，因此保留 `let`（显式初始化为 undefined 即"已初始化、后续赋值"）。
   */
  let marketPortRef: MarketToolPort | undefined = undefined;
  /**
   * diff 落盘端口：每次 apply 构造任务级 ToolBus（生命周期 = 一次 apply 批次）。
   * 写盘统一走 fs.write_file：checkpoint 覆盖校验 + 一次性审批令牌 + 原子替换。
   */
  const writePatch = async (input: WritePatchInput): Promise<void> => {
    const checkpoints = new CheckpointStore({
      workspaceRoot: input.workspace.root.realRootPath,
      checkpointRoot: input.checkpointRoot,
      now,
    });
    const runtime = createTaskToolRuntime({
      auditFile: agentAuditPath,
      workspace: input.workspace.root,
      checkpoints,
      taskId: input.taskId,
      sessionId: input.sessionId,
      now,
      ...(options.previewToolPort === undefined ? {} : { preview: options.previewToolPort }),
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
  /**
   * 会话级根（P8）：
   * - 无 projectId（历史会话）→ unattributed，允许沿用活动根回落；
   * - 有 projectId → 先查本进程，再按持久化路径重开；都失败则 unresolvable，回合端口拒绝写入。
   * 这里刻意不返回 null 代表“有归属但找不到”，避免回合端口把会话写到活动根。
   */
  const workspaceForSession = async (sessionId: string): Promise<SessionWorkspaceResolution> => {
    let sessions: Awaited<ReturnType<AgentStateStore['readSessions']>>;
    try {
      sessions = await agentStore.readSessions();
    } catch {
      // 台账不可读时无法确认归属，按不可还原处理（宁拒绝也不写活动根）
      return { kind: 'unresolvable', projectId: 'unknown' };
    }
    const projectId = sessions.find((item) => item.id === sessionId)?.projectId ?? null;
    if (projectId === null) return { kind: 'unattributed' };
    const restored = await workspaceHost.restoreProjectWorkspace(projectId);
    if (restored === null) return { kind: 'unresolvable', projectId };
    return { kind: 'resolved', workspace: restored };
  };
  /**
   * `model.chat` 对外端口：先把 `file_ref` 展开为真实文件正文再交给模型宿主。
   * 展开失败走 `ASTER-MODEL-BAD-REQUEST`，不把渲染层给的路径直接透传给上游。
   */
  // 是否暴露 contextWindow 由宿主实现决定；先取引用再判空，避免在闭包内用非空断言绕过收窄
  const contextWindowProbe = modelHost.contextWindow;
  const modelWithFileRefs: ModelHost = {
    chat: async (request, signal) =>
      modelHost.chat(
        await expandFileRefs(request, {
          // 适配层：@引用只认"已解析的根"；unresolved 返回 null，绝不回落活动根（fail-closed）
          resolveWorkspace: async (sessionId) => {
            const resolution = await workspaceForSession(sessionId);
            if (resolution.kind === 'resolved') return { root: resolution.workspace.root };
            if (resolution.kind === 'unattributed') {
              const active = workspaceHost.activeWorkspace();
              return active === null ? null : { root: active.root };
            }
            return null;
          },
          activeWorkspace: () => workspaceHost.activeWorkspace(),
        }),
        signal,
      ),
    list: () => modelHost.list(),
    cancel: (sessionId, turnId) => modelHost.cancel(sessionId, turnId),
    verify: (draft, traceId, signal) => modelHost.verify(draft, traceId, signal),
    ...(contextWindowProbe === undefined
      ? {}
      : { contextWindow: () => contextWindowProbe.call(modelHost) }),
  };
  // 先装配市场扩展宿主：回合的 skill 注入端口依赖它；未配置市场时为 undefined
  const marketExtensionHost: ExtensionHost | undefined =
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
  // 审阅审计出口：只写决策与路径，不写文件内容；写失败不阻断用户操作
  const diffAuditSink =
    options.diffAuditFile === undefined
      ? undefined
      : createChainedJsonlAuditSink(options.diffAuditFile);
  const auditDiff = (event: Readonly<Record<string, unknown>>): void => {
    try {
      diffAuditSink?.(event);
    } catch {
      // 审计写失败不影响已提交的变更；下次导出会如实反映缺失记录
    }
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
    proposePatch:
      options.proposePatch ??
      createModelProposePatch(modelHost, agentStore, {
        ...(options.skillInjection?.enabled === undefined
          ? {}
          : { enabled: options.skillInjection.enabled }),
        packageIds: options.skillInjection?.packageIds ?? [],
        // skill 加载失败由上下文流水线记录到 skillFailures，不阻断回合
        loadSkill: async (input) => {
          if (marketExtensionHost === undefined) {
            throw Object.assign(new Error('市场扩展宿主未装配'), {
              code: 'ASTER-MKT-SKILL-LOAD-FAILED',
            });
          }
          const skill = await marketExtensionHost.loadSkill(input);
          return {
            packageId: skill.packageId,
            version: skill.version,
            digest: skill.digest,
            body: skill.body,
            name: skill.metadata.name,
          };
        },
      }),
    ...(options.planProposal === undefined ? {} : { planProposal: options.planProposal }),
    modelDiffs,
    writePatch,
    ...(options.diffAuditFile === undefined ? {} : { auditDiff }),
    // 计划里的“打开/检查页面”步骤需要真实导航端口；缺省时该步骤显式失败
    ...(options.previewToolPort === undefined ? {} : { preview: options.previewToolPort }),
    // 只有装配根声明“本宿主按回合驱动 model.chat”时，文本步骤才可以等收尾
    ...(options.turnAnswerWaitMs === undefined
      ? {}
      : { turnAnswerWaitMs: options.turnAnswerWaitMs }),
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
    // project.list 与 workspace.open 必须同一 ID 算法：open 用真实路径取 ID，
    // 这里也按 realpath 归一，否则经符号链接打开的项目列表 ID 与会话归属不一致
    const projects = await Promise.all(
      refreshed.map(async (entry) => {
        let id: string;
        try {
          id = createWorkspaceId(await realpath(entry.path));
        } catch {
          id = projectIdForPath(entry.path);
        }
        return {
          id,
          name: entry.name,
          path: entry.path,
          lastActiveAt: entry.lastOpenedAt,
        };
      }),
    );
    return { projects };
  };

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
    const resolution = await workspaceForSession(sessionId);
    // 会话归属不可还原时拒绝装配工具：宁可退化为纯文本，也不把回合写到活动根（fail-closed）
    if (resolution.kind === 'unresolvable') return null;
    const workspace =
      resolution.kind === 'resolved'
        ? resolution.workspace.root
        : (workspaceHost.activeWorkspace()?.root ?? null);
    if (workspace === null) return null;
    const checkpoints = new CheckpointStore({
      workspaceRoot: workspace.realRootPath,
      checkpointRoot,
      now,
    });
    return createTaskToolRuntime({
      auditFile: agentAuditPath,
      workspace,
      checkpoints,
      taskId: turnId,
      sessionId,
      now,
      // 回合内浏览器工具与 IPC preview.* 共用同一份预览端口：
      // 注入后 browser.navigate/screenshot/console 才真正注册进本回合 ToolBus。
      ...(options.previewToolPort === undefined ? {} : { preview: options.previewToolPort }),
      ...(marketPortRef === undefined ? {} : { market: marketPortRef }),
    });
  };

  /**
   * 一次模型回合的真实执行：无会话上下文或无工具可装配时退化为纯文本回合。
   * 抽成函数是因为 IPC 端口要在它返回后统一做“回答落库”，两条分支都得走同一收尾。
   */
  const runTurnChat = async (input: ModelChatRequest, signal: AbortSignal) => {
    if (input.sessionId === undefined || input.turnId === undefined) {
      return modelHost.chat(input, signal);
    }
    const runtime = await buildTurnRuntime(input.sessionId, input.turnId);
    if (runtime === null) return modelHost.chat(input, signal);
    const loop = createToolLoop({
      // 每轮都先展开 @引用再交给模型宿主：既有文件引用能力不被工具循环绕过
      chat: (request, loopSignal) => modelWithFileRefs.chat(request, loopSignal),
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
  };

  const modelWithTools: ModelHost = {
    ...modelHost,
    chat: async (input, signal) => {
      const result = await runTurnChat(input, signal);
      // 正常收尾的文本必须交回回合端口落库：模型流只推事件，不落记录；
      // 缺这一步，重载会话只剩用户消息，且 runStep 的“可见产出”判据拿不到证据。
      // 取消与断流各自已落半截消息（truncated），它们以异常退出，不会走到这里。
      if (input.sessionId !== undefined && input.turnId !== undefined) {
        await turns.recordAssistantText?.({
          sessionId: input.sessionId,
          turnId: input.turnId,
          text: result.text,
        });
      }
      return result;
    },
  };

  /**
   * 重新绑定（P8 补）：复用 workspace.open 通道，不新增通道。
   * 顺序：先开新根 → 校验根内仍能命中会话引用文件 → 迁移会话 projectId → 清理旧 descriptor。
   * 任一步在迁移前失败，旧会话与旧 descriptor 都不动；校验失败连新 descriptor 一并清理。
   */
  const openWorkspaceRaw = workspaceHost.workspace.open.bind(workspaceHost.workspace);
  const openWorkspaceWithRebind = async (
    request: Parameters<WorkspaceHost['workspace']['open']>[0],
  ): Promise<unknown> => {
    const rebindProjectId = request.rebindProjectId;
    if (rebindProjectId === undefined) return openWorkspaceRaw(request);

    const sessions = await agentStore.readSessions();
    const affected = sessions.filter((record) => record.projectId === rebindProjectId);
    if (affected.length === 0) {
      throw createAppError('ASTER-FS-INVALID-ARGS', request.traceId, {
        channel: 'aster.v1.workspace.open',
        reason: 'rebind_project_unknown',
      });
    }

    // 1）先在候选根打开；此时尚未修改任何旧记录
    const opened = (await openWorkspaceRaw(request)) as {
      readonly workspaceId: string;
      readonly rootPath: string;
    };

    // 2）校验候选根仍能命中至少一个“会话引用文件”（计划 target / diff 文件）
    const referenced = new Set<string>();
    for (const record of affected) {
      try {
        const task = await agentStore.readTask(record.taskId);
        if (task === null) continue;
        for (const step of task.view.plan?.steps ?? []) {
          if (step.target !== '' && !step.target.startsWith('/') && !step.target.includes('..')) {
            referenced.add(step.target);
          }
        }
        for (const file of task.view.diff?.files ?? []) {
          if (!file.path.startsWith('/') && !file.path.includes('..')) referenced.add(file.path);
        }
      } catch {
        // 单个任务不可读不阻断绑定；其余引用仍参与校验
      }
    }
    let matched = referenced.size === 0;
    for (const relative of referenced) {
      try {
        if ((await stat(join(opened.rootPath, relative)).then((info) => info.isFile())) === true) {
          matched = true;
          break;
        }
      } catch {
        // 继续尝试下一个引用
      }
    }
    if (!matched) {
      await workspaceHost.forgetProjectWorkspace(opened.workspaceId);
      throw createAppError('ASTER-FS-INVALID-ARGS', request.traceId, {
        channel: 'aster.v1.workspace.open',
        reason: 'rebind_refs_not_found',
      });
    }

    // 3）迁移会话归属并清理旧 descriptor（写台账是原子的，失败则旧记录不变）
    await agentStore.writeSessions(
      sessions.map((record) =>
        record.projectId === rebindProjectId
          ? { ...record, projectId: opened.workspaceId }
          : record,
      ),
    );
    await workspaceHost.forgetProjectWorkspace(rebindProjectId);
    return opened;
  };

  const adapters = {
    project: { list: handleProjectList },
    workspace: { ...workspaceHost.workspace, open: openWorkspaceWithRebind },
    fs: workspaceHost.fs,
    settings: settingsHost,
    model: modelWithTools,
    sessions,
    turns,
    /** P1 终端：按 projectId 解析已打开工作区的根与信任度，渲染层不能指定路径 */
    workspaceForProject: workspaceHost.workspaceForProject,
    agentStore,
    ...(options.preview === undefined ? {} : { preview: options.preview }),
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
