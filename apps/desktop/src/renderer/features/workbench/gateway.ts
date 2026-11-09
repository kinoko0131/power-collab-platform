/**
 * 宿主网关：只走 preload 真实暴露的 aster.v1.* 通道，不自造 IPC 名。
 *
 * 真实链路：
 * - agent.send 落库用户消息并返回 turnId；
 * - model.chat 触发模型流式生成，增量经 agent.subscribeEvents 的 text.delta 到达；
 * - agent.cancel 中止当前回合，宿主随后推送 turn.done(finishReason=cancelled)。
 *
 * 未接通时返回面向用户的中性错误，不把内部通道名暴露到 Toast。
 *
 * 作者：Sam（@sam）
 */
import {
  createTraceId,
  PlanSchema,
  type AgentPushEvent,
  type DirectoryPageResult,
  type OpenedTextFileResult,
  type SavedTextFileResult,
  type TerminalEvent,
} from '@aster/contracts';
import type {
  AgentUiEvent,
  AppGateway,
  ChatMessage,
  DiffHunk,
  DiffLine,
  DiffPreviewFile,
  FsEventsBatch,
  GatewayResult,
  HunkDecisionInput,
  ModelOption,
  ProjectSummary,
  SessionSummary,
  StepOutcome,
  TaskStart,
  TaskView,
} from './types.js';

interface IpcResultLike {
  readonly ok?: unknown;
  readonly value?: unknown;
  readonly error?: unknown;
}

interface IpcErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  /** 契约错误详情：plan_missing 等真实原因只在这里，界面据此给出可读失败态 */
  readonly details?: unknown;
}

/** preload 暴露的最小消费侧契约（与 packages/contracts 对齐） */
interface AsterV1Bridge {
  readonly project?: {
    list?(): Promise<unknown>;
  };
  readonly session?: {
    list?(): Promise<unknown>;
    create?(input?: { readonly name?: string; readonly projectId?: string }): Promise<unknown>;
    load?(input: { readonly taskId: string }): Promise<unknown>;
  };
  readonly workspace?: {
    pickFolder?(): Promise<unknown>;
    /** rebindProjectId：目录移动/改名后的重新绑定（复用同一通道，不新增 IPC） */
    open?(input: { readonly path: string; readonly rebindProjectId?: string }): Promise<unknown>;
    /** 契约已暴露的信任通道：用户确认后由渲染层真实调用 */
    setTrust?(input: {
      readonly workspaceId: string;
      readonly trust: 'trusted' | 'restricted';
    }): Promise<unknown>;
  };
  readonly model?: {
    list?(): Promise<unknown>;
    chat?(input: {
      readonly sessionId: string;
      readonly turnId: string;
      readonly modelId: string;
      readonly messages: readonly {
        readonly role: 'system' | 'user' | 'assistant';
        readonly content: readonly (
          | { readonly type: 'text'; readonly text: string }
          /** 只传引用路径；正文由主进程 file-ref-expander 展开 */
          | {
              readonly type: 'file_ref';
              readonly path: string;
              readonly startLine?: number;
              readonly endLine?: number;
            }
        )[];
      }[];
    }): Promise<unknown>;
  };
  readonly fs?: {
    readDir?(input: {
      readonly traceId: string;
      readonly workspaceId: string;
      readonly path: string;
      readonly pageSize?: number;
      readonly cursor?: string;
    }): Promise<unknown>;
    readFile?(input: {
      readonly traceId: string;
      readonly workspaceId: string;
      readonly path: string;
    }): Promise<unknown>;
    save?(input: {
      readonly traceId: string;
      readonly workspaceId: string;
      readonly path: string;
      readonly content: string;
      readonly expectedSha256?: string;
      readonly overwrite?: boolean;
    }): Promise<unknown>;
    subscribeEvents?(
      workspaceId: string,
      listener: (payload: FsEventsBatch & { readonly subscriptionId: string }) => void,
    ): () => void;
  };
  readonly agent?: {
    send?(input: { readonly sessionId: string; readonly content: string }): Promise<unknown>;
    cancel?(input: { readonly sessionId: string; readonly turnId: string }): Promise<unknown>;
    approve?(input: {
      readonly approvalId: string;
      readonly decision: 'approved' | 'denied';
      readonly scope: 'once' | 'task';
    }): Promise<unknown>;
    /** 真实 preload 推送通道：原始 AgentPushEvent */
    subscribeEvents?(handler: (event: AgentPushEvent) => void): () => void;
    /** 执行单个计划步骤：宿主返回 StepOutcome（done/approval/diff/failed） */
    runStep?(input: { readonly taskId: string; readonly stepId: string }): Promise<unknown>;
    applyDiff?(input: {
      readonly taskId: string;
      readonly diffId: string;
      readonly checkpointId: string;
      readonly hunks?: readonly HunkDecisionInput[];
    }): Promise<unknown>;
    revertDiff?(input: {
      readonly taskId: string;
      readonly diffId: string;
      readonly checkpointId: string;
    }): Promise<unknown>;
  };
  /** P1 终端：只透传白名单命令；事件订阅由 preload 校验后再下发 */
  readonly terminal?: {
    run?(input: {
      readonly sessionId: string;
      readonly command: string;
      readonly args?: readonly string[];
    }): Promise<unknown>;
    cancel?(input: { readonly terminalId: string }): Promise<unknown>;
    subscribe?(handler: (event: TerminalEvent) => void): () => void;
  };
  readonly preview?: {
    openArtifact?(input: {
      readonly sessionId: string;
      readonly artifactId: string;
    }): Promise<unknown>;
  };
}

export function getAsterV1(): AsterV1Bridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: AsterV1Bridge } }).aster;
  return api?.v1 ?? null;
}

const UNREACHABLE = '本地服务未连接';
/** 主进程在 plan 尚未写入时会返回 plan_missing；界面如实说明缺失原因 */
const PLAN_MISSING = '计划缺失：当前会话还没有可执行计划（plan_missing）。';

/** 面向用户的错误文案：任何内部符号（aster.v1./preload/window.aster）都在此截断 */
function userMessage(message: unknown): string {
  if (typeof message !== 'string' || message.trim().length === 0) return UNREACHABLE;
  if (/aster\.v1\.|\bpreload\b|window\.aster/i.test(message)) return UNREACHABLE;
  return message;
}

/** 从错误详情里读出契约 reason（仅用于选择可读文案，不改写错误码） */
function errorReason(details: unknown): string | null {
  if (typeof details !== 'object' || details === null) return null;
  const reason = (details as { readonly reason?: unknown }).reason;
  return typeof reason === 'string' ? reason : null;
}

/**
 * 可行动出口的唯一映射：错误码 + 契约 reason + 宿主 recoverAction → 界面按钮。
 * 事件路径、runStep 失败停点与 IPC 错误信封都走这里，避免同一错误出现两种按钮。
 * - 根不可还原 / 重新绑定校验失败 → 重新绑定项目路径；
 * - 目录未信任（含宿主 fix_workspace）→ 允许写入（用户确认后再 setTrust）；
 * - 其余（含 retry_step 等宿主内部动作）→ 重试。
 *
 * 作者：Sam（@sam）
 */
function recoverActionOf(code: string, reason: string | null, hostAction = 'retry'): string {
  if (
    reason === 'project_workspace_unrestorable' ||
    reason === 'rebind_refs_not_found' ||
    reason === 'rebind_project_unknown'
  ) {
    return 'rebind-project';
  }
  if (code === 'ASTER-WORKSPACE-UNTRUSTED') return 'trust-workspace';
  // 宿主 fix_workspace + 会话根不可还原：只有重新绑定项目路径可解
  if (hostAction === 'fix_workspace' && code === 'ASTER-AGENT-UNAVAILABLE') return 'rebind-project';
  return 'retry';
}

function failFrom<T>(error: unknown, fallback: string): GatewayResult<T> {
  const record = error as IpcErrorLike | null;
  const code = typeof record?.code === 'string' ? record.code : 'ASTER-INTERNAL';
  const reason = errorReason(record?.details);
  const isPlanMissing = code === 'ASTER-TASK-STATE-INVALID' && reason === 'plan_missing';
  return {
    ok: false,
    error: {
      code,
      message: isPlanMissing ? PLAN_MISSING : userMessage(record?.message ?? fallback),
      recoverAction: recoverActionOf(code, reason),
    },
  };
}

function unreachable<T>(): GatewayResult<T> {
  return {
    ok: false,
    error: { code: 'ASTER-IPC-UNIMPLEMENTED', message: UNREACHABLE, recoverAction: 'retry' },
  };
}

/** 解包 preload 的 IpcResult；直接把数据透传时按成功处理 */
function unwrap<T>(value: unknown, fallback: string): GatewayResult<T> {
  if (typeof value !== 'object' || value === null) return failFrom<T>(null, fallback);
  const record = value as IpcResultLike;
  if (record.ok === false) return failFrom<T>(record.error, fallback);
  if (record.ok === true) return { ok: true, value: record.value as T };
  return { ok: true, value: value as T };
}

function emptyTask(now: number, goal: string, taskId: string): TaskView {
  return {
    taskId,
    title: goal.length > 24 ? `${goal.slice(0, 24)}…` : goal,
    goal,
    createdAt: now,
    updatedAt: now,
    runtimeStatus: 'planning',
    plan: null,
    messages: [{ id: `${taskId}-m1-user`, role: 'user', text: goal, at: now }],
    activities: [],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: null,
    pendingApproval: null,
  };
}

interface HostProject {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

/**
 * 会话状态 → 列表工作态（与 machine.ts 的 runtimeStatus 投影同口径）。
 * failed 归 W-SETTLED：该工作态本就覆盖 completed/cancelled/failed 三种终态；
 * 失败的可读原因保留在详情 TaskView，不在列表里伪造第二条状态。
 *
 * 作者：Sam（@sam）
 */
const SESSION_LIST_STATE: Record<
  NonNullable<HostSession['status']>,
  'W-DRAFT' | 'W-RUN' | 'W-SETTLED'
> = {
  draft: 'W-DRAFT',
  running: 'W-RUN',
  settled: 'W-SETTLED',
  failed: 'W-SETTLED',
};

interface HostSession {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: number;
  /** 项目归属：主进程回传；显式 null 表示未归属，渲染层不得自造 */
  readonly projectId?: string | null;
  /** 会话状态：由主进程按任务视图 runtimeStatus 派生；旧宿主缺省时按草稿 */
  readonly status?: 'draft' | 'running' | 'settled' | 'failed';
}

interface HostModel {
  readonly id: string;
  readonly displayName: string;
  readonly provider: string;
}

/** 校验宿主下发的逐 hunk 数据；形状不合法返回 null（整条预览丢弃，不造伪 hunk） */
function previewHunks(value: unknown): readonly DiffHunk[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const hunks: DiffHunk[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return null;
    const record = item as Record<string, unknown>;
    const hunkId = record['hunkId'];
    const header = record['header'];
    const decision = record['decision'];
    const lines = record['lines'];
    if (typeof hunkId !== 'string' || hunkId.length === 0 || typeof header !== 'string')
      return null;
    if (decision !== 'pending' && decision !== 'accepted' && decision !== 'rejected') return null;
    if (!Array.isArray(lines)) return null;
    const parsed: DiffLine[] = [];
    for (const line of lines) {
      if (typeof line !== 'object' || line === null) return null;
      const row = line as Record<string, unknown>;
      const kind = row['kind'];
      const oldLine = row['oldLine'];
      const newLine = row['newLine'];
      const text = row['text'];
      if (kind !== 'context' && kind !== 'add' && kind !== 'del') return null;
      if (oldLine !== null && typeof oldLine !== 'number') return null;
      if (newLine !== null && typeof newLine !== 'number') return null;
      if (typeof text !== 'string') return null;
      parsed.push({ kind, oldLine, newLine, text });
    }
    hunks.push({ hunkId, header, lines: parsed, decision });
  }
  return hunks;
}

/** 读取宿主给出的变更文件统计；形状不合法即丢弃，不补造正文字段 */
function previewFiles(value: unknown): DiffPreviewFile[] | null {
  if (!Array.isArray(value)) return null;
  const files: DiffPreviewFile[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return null;
    const record = item as Record<string, unknown>;
    const path = record['path'];
    const status = record['status'];
    const additions = record['additions'];
    const deletions = record['deletions'];
    const unified = record['unified'];
    const hunks = previewHunks(record['hunks']);
    if (typeof path !== 'string' || path.length === 0) return null;
    if (status !== 'added' && status !== 'modified' && status !== 'deleted') return null;
    if (typeof additions !== 'number' || typeof deletions !== 'number') return null;
    if (unified !== undefined && typeof unified !== 'string') return null;
    if (hunks === null) return null;
    files.push({
      path,
      status,
      additions,
      deletions,
      ...(typeof unified === 'string' ? { unified } : {}),
      ...(hunks === undefined ? {} : { hunks }),
    });
  }
  return files;
}

/** 推送事件 → 界面事件。一个宿主事件可能同时结束重试行与回合。 */
function toUiEvents(event: AgentPushEvent): AgentUiEvent[] {
  const taskId = event.sessionId;
  switch (event.type) {
    case 'plan.proposed': {
      // 计划唯一入口：用契约 PlanSchema 校验宿主下发形状，不合格不落 UI（不本地造计划）
      const parsed = PlanSchema.safeParse(event.payload['plan']);
      return parsed.success ? [{ type: 'plan', taskId, plan: parsed.data }] : [];
    }
    case 'text.delta': {
      const delta = event.payload['text'];
      return typeof delta === 'string' ? [{ type: 'text', taskId, delta }] : [];
    }
    case 'turn.status': {
      const attempt = event.payload['attempt'];
      return event.payload['status'] === 'retrying' && typeof attempt === 'number'
        ? [{ type: 'retrying', taskId, attempt }]
        : [];
    }
    case 'turn.done': {
      // retry.clear 同时承担“回合终态”信号：重试行与流式状态一起收口
      if (event.payload['finishReason'] === 'cancelled') {
        return [
          { type: 'retry.clear', taskId },
          { type: 'turn.cancelled', taskId },
        ];
      }
      return [{ type: 'retry.clear', taskId }];
    }
    case 'error': {
      const code =
        typeof event.payload['code'] === 'string' ? event.payload['code'] : 'ASTER-INTERNAL';
      // 取消会先推一条 ASTER-MODEL-CANCELLED，真正终态由 turn.done(cancelled) 承载
      if (code === 'ASTER-MODEL-CANCELLED') return [];
      // 宿主可能带 recoverAction（如 fix_workspace）；与 IPC 返回路径共用同一套映射
      const hostAction =
        typeof event.payload['recoverAction'] === 'string'
          ? event.payload['recoverAction']
          : 'retry';
      return [
        { type: 'retry.clear', taskId },
        {
          type: 'turn.error',
          taskId,
          error: {
            code,
            message: userMessage(event.payload['message']),
            recoverAction: recoverActionOf(code, errorReason(event.payload['details']), hostAction),
          },
        },
      ];
    }
    case 'tool.result': {
      // diff.proposed 被投影为 tool.result(fs.propose_patch)：只取宿主真实给出的
      // diffId/checkpointId 与文件统计，绝不补造 before/after/unified
      if (event.payload['toolName'] !== 'fs.propose_patch') return [];
      const files = previewFiles(event.payload['files']);
      if (files === null || files.length === 0) return [];
      const diffId = event.payload['diffId'];
      const checkpointId = event.payload['checkpointId'];
      return [
        {
          type: 'diff',
          taskId,
          diffId: typeof diffId === 'string' ? diffId : null,
          checkpointId: typeof checkpointId === 'string' ? checkpointId : null,
          files,
        },
      ];
    }
    default:
      // 其余推送（step.*/approval.*/terminal.*）尚无可达 UI 入口，按忽略处理。
      // TODO(spec/54)：主进程计划线与上下文流水线落地后，在此补齐对应事件映射。
      return [];
  }
}

/** 生产网关：全部能力以 preload 真实通道为准；缺通道即明确返回未连接 */
export function createHostGateway(): AppGateway {
  const listened = new Set<(event: AgentUiEvent) => void>();
  /** taskId(=sessionId) → 当前 turnId，cancel 需要两者同时命中 */
  const turns = new Map<string, string>();
  /** 未选中会话时，新建的草稿会话在此暂存 */
  let currentSessionId: string | null = null;
  /** 最近一次 workspace.open 得到的稳定项目 ID，新建会话时作为 projectId 关联 */
  let currentProjectId: string | null = null;

  const api = (): AsterV1Bridge | null => getAsterV1();

  const ensureSession = async (
    preferred: string | null,
    goal: string,
    projectId: string | null,
  ): Promise<GatewayResult<string>> => {
    if (preferred !== null) {
      currentSessionId = preferred;
      return { ok: true, value: preferred };
    }
    if (currentSessionId !== null) return { ok: true, value: currentSessionId };
    const create = api()?.session?.create;
    if (create === undefined) return unreachable<string>();
    // 项目归属必须真实下发；没有可用项目时不贴空标签（由宿主忽略未知字段/留空）
    const owner = projectId ?? currentProjectId;
    const input = {
      name: goal.slice(0, 24),
      ...(owner === null ? {} : { projectId: owner }),
    };
    try {
      const result = unwrap<{ sessionId: string }>(await create(input), '新建会话');
      if (!result.ok) return result;
      currentSessionId = result.value.sessionId;
      return { ok: true, value: result.value.sessionId };
    } catch (error) {
      return failFrom<string>(error, '新建会话失败，请稍后重试。');
    }
  };

  /** 读取宿主落库视图：plan/消息的唯一真实来源，读取失败不伪造 */
  const readTask = async (taskId: string): Promise<GatewayResult<TaskView>> => {
    const load = api()?.session?.load;
    if (load === undefined) return unreachable<TaskView>();
    try {
      const result = unwrap<TaskView>(await load({ taskId }), '会话内容恢复失败。');
      if (result.ok) currentSessionId = taskId;
      return result;
    } catch (error) {
      return failFrom<TaskView>(error, '会话内容恢复失败。');
    }
  };

  /** 模型流：经 model.chat 触发；增量由 subscribeEvents 投递 */
  const streamTurn = async (
    sessionId: string,
    turnId: string,
    modelId: string,
    history: readonly ChatMessage[],
    goal: string,
    fileRefs: readonly string[] = [],
  ): Promise<void> => {
    const chat = api()?.model?.chat;
    if (chat === undefined) {
      listened.forEach((listener) =>
        listener({
          type: 'turn.error',
          taskId: sessionId,
          error: { code: 'ASTER-IPC-UNIMPLEMENTED', message: UNREACHABLE, recoverAction: 'retry' },
        }),
      );
      return;
    }
    // TODO(上下文流水线)：messages 目前由渲染层手拼（仅 role+text），
    // 待主进程上下文组装与压缩落地后收口，本轮保持现状不改。
    // @引用只在此追加 `file_ref` 路径段，正文由主进程展开（渲染层不读文件）。
    const messages = [
      ...history.map((message) => ({
        role: message.role,
        content: [{ type: 'text' as const, text: message.text }],
      })),
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: goal },
          ...fileRefs.map((path) => ({ type: 'file_ref' as const, path })),
        ],
      },
    ];
    try {
      const result = unwrap<unknown>(
        await chat({ sessionId, turnId, modelId, messages }),
        '模型请求失败，请稍后重试。',
      );
      if (!result.ok && result.error.code !== 'ASTER-MODEL-CANCELLED') {
        listened.forEach((listener) =>
          listener({ type: 'turn.error', taskId: sessionId, error: result.error }),
        );
      }
    } catch (error) {
      const failed = failFrom<unknown>(error, '模型请求失败，请稍后重试。');
      if (!failed.ok) {
        listened.forEach((listener) =>
          listener({ type: 'turn.error', taskId: sessionId, error: failed.error }),
        );
      }
    }
  };

  const bridge = api();
  return {
    available: bridge !== null,
    source: 'host',
    // 三个真实通道齐备才算接通：缺一个就隐藏终端入口，避免空壳
    terminalAvailable:
      bridge?.terminal?.run !== undefined &&
      bridge?.terminal?.cancel !== undefined &&
      bridge?.terminal?.subscribe !== undefined,
    async listProjects() {
      const list = api()?.project?.list;
      if (list === undefined) return unreachable<readonly ProjectSummary[]>();
      try {
        const result = unwrap<{ projects: readonly HostProject[] }>(
          await list(),
          '项目列表读取失败。',
        );
        if (!result.ok) return result;
        return {
          ok: true,
          value: result.value.projects.map((project) => ({
            projectId: project.id,
            name: project.name,
            path: project.path,
          })),
        };
      } catch (error) {
        return failFrom<readonly ProjectSummary[]>(error, '项目列表读取失败。');
      }
    },
    async listSessions(projectId) {
      const list = api()?.session?.list;
      if (list === undefined) return unreachable<readonly SessionSummary[]>();
      try {
        const result = unwrap<{ sessions: readonly HostSession[] }>(
          await list(),
          '会话列表读取失败。',
        );
        if (!result.ok) return result;
        return {
          ok: true,
          value: result.value.sessions.map((session) => ({
            taskId: session.id,
            // 会话归属以主进程回传为准；宿主一次回传全部会话，缺省 projectId 时按当前查询项目归类
            projectId: session.projectId ?? projectId,
            title: session.name,
            // 主进程回传真实状态映射到工作态；settled/failed 都是终态（失败原因在详情 TaskView）
            state: SESSION_LIST_STATE[session.status ?? 'draft'],
            updatedAt: session.updatedAt,
            pendingDecision: 0,
            // 失败仅做展示区分，不新增工作态；未回传 status 的旧宿主不算失败
            failed: session.status === 'failed',
          })),
        };
      } catch (error) {
        return failFrom<readonly SessionSummary[]>(error, '会话列表读取失败。');
      }
    },
    async createSession(projectId, title) {
      const create = api()?.session?.create;
      if (create === undefined) return unreachable<SessionSummary>();
      const owner = projectId ?? currentProjectId;
      const input = {
        name: title,
        ...(owner === null ? {} : { projectId: owner }),
      };
      try {
        const result = unwrap<{ sessionId: string }>(await create(input), '新建会话失败。');
        if (!result.ok) return result;
        currentSessionId = result.value.sessionId;
        return {
          ok: true,
          value: {
            taskId: result.value.sessionId,
            // 与下发值一致：宿主未持久化时列表按 host 回传为准，这里不虚构归属
            projectId: owner ?? '',
            title,
            state: 'W-DRAFT',
            updatedAt: Date.now(),
            pendingDecision: 0,
          },
        };
      } catch (error) {
        return failFrom<SessionSummary>(error, '新建会话失败，请稍后重试。');
      }
    },
    async loadTask(taskId) {
      return readTask(taskId);
    },
    async pickFolder() {
      const pick = api()?.workspace?.pickFolder;
      if (pick === undefined) return unreachable<string>();
      try {
        const result = unwrap<{ path: string | null }>(await pick(), '目录选择失败。');
        if (!result.ok) return result;
        const path = result.value.path;
        if (typeof path !== 'string') {
          return {
            ok: false,
            error: { code: 'ASTER-IPC-DENIED', message: '未选择目录', recoverAction: 'retry' },
          };
        }
        return { ok: true, value: path };
      } catch (error) {
        return failFrom<string>(error, '目录选择失败。');
      }
    },
    async openWorkspace(path, rebindProjectId) {
      const open = api()?.workspace?.open;
      if (open === undefined) return unreachable<string>();
      try {
        // 真实打开目录：返回 workspaceId，同时作为 project.list 的稳定项目 ID；
        // 重新绑定时由宿主校验引用文件并迁移会话归属（失败不改旧记录）
        const result = unwrap<{ workspaceId: string }>(
          await open(rebindProjectId === undefined ? { path } : { path, rebindProjectId }),
          '工作区打开失败。',
        );
        if (!result.ok) return result;
        currentProjectId = result.value.workspaceId;
        return { ok: true, value: result.value.workspaceId };
      } catch (error) {
        return failFrom<string>(error, '工作区打开失败。');
      }
    },
    async setWorkspaceTrust(workspaceId, trust) {
      const setTrust = api()?.workspace?.setTrust;
      if (setTrust === undefined) return unreachable<null>();
      try {
        // 只透传用户确认结果；信任范围由宿主决定（进程内），渲染层不落盘
        const result = unwrap<{ workspaceId: string }>(
          await setTrust({ workspaceId, trust }),
          '目录信任设置失败。',
        );
        return result.ok ? { ok: true, value: null } : result;
      } catch (error) {
        return failFrom<null>(error, '目录信任设置失败。');
      }
    },
    fs: {
      async readDir(workspaceId, path, cursor) {
        const readDir = api()?.fs?.readDir;
        if (readDir === undefined) return unreachable<DirectoryPageResult>();
        try {
          return unwrap<DirectoryPageResult>(
            await readDir({
              traceId: createTraceId(),
              workspaceId,
              path,
              pageSize: 1000,
              ...(cursor === undefined || cursor === null ? {} : { cursor }),
            }),
            '目录读取失败。',
          );
        } catch (error) {
          return failFrom<DirectoryPageResult>(error, '目录读取失败。');
        }
      },
      async readFile(workspaceId, path) {
        const readFile = api()?.fs?.readFile;
        if (readFile === undefined) return unreachable<OpenedTextFileResult>();
        try {
          return unwrap<OpenedTextFileResult>(
            await readFile({ traceId: createTraceId(), workspaceId, path }),
            '文件读取失败。',
          );
        } catch (error) {
          return failFrom<OpenedTextFileResult>(error, '文件读取失败。');
        }
      },
      async saveFile(workspaceId, path, content, options) {
        const save = api()?.fs?.save;
        if (save === undefined) return unreachable<SavedTextFileResult>();
        try {
          return unwrap<SavedTextFileResult>(
            await save({
              traceId: createTraceId(),
              workspaceId,
              path,
              content,
              ...(options?.expectedSha256 === undefined
                ? {}
                : { expectedSha256: options.expectedSha256 }),
              ...(options?.overwrite === undefined ? {} : { overwrite: options.overwrite }),
            }),
            '保存失败，请稍后重试。',
          );
        } catch (error) {
          return failFrom<SavedTextFileResult>(error, '保存失败，请稍后重试。');
        }
      },
      subscribeEvents(workspaceId, listener) {
        const subscribe = api()?.fs?.subscribeEvents;
        // 预览网关没有 watcher：返回空取消函数，UI 仍可手动刷新
        if (subscribe === undefined) return () => {};
        return subscribe(workspaceId, listener);
      },
    },
    async runTerminal(sessionId, command) {
      const run = api()?.terminal?.run;
      if (run === undefined) return unreachable<{ terminalId: string }>();
      try {
        const tokens = tokenizeCommand(command);
        const executable = tokens[0];
        if (executable === undefined) {
          return {
            ok: false,
            error: {
              code: 'ASTER-IPC-INVALID-ARGS',
              message: '请输入命令。',
              recoverAction: 'retry',
            },
          };
        }
        // 渲染层不解析 shell：只做空白/引号切分，命令与参数原样交给主进程白名单
        return unwrap<{ terminalId: string }>(
          await run({ sessionId, command: executable, args: tokens.slice(1) }),
          '终端启动失败。',
        );
      } catch (error) {
        return failFrom<{ terminalId: string }>(error, '终端启动失败。');
      }
    },
    async cancelTerminal(terminalId) {
      const cancel = api()?.terminal?.cancel;
      if (cancel === undefined) return unreachable<{ cancelled: boolean }>();
      try {
        return unwrap<{ cancelled: boolean }>(await cancel({ terminalId }), '终止命令失败。');
      } catch (error) {
        return failFrom<{ cancelled: boolean }>(error, '终止命令失败。');
      }
    },
    subscribeTerminal(listener) {
      const subscribe = api()?.terminal?.subscribe;
      // preload 未接终端时保持空订阅，界面据此隐藏入口
      return subscribe === undefined ? () => undefined : subscribe(listener);
    },
    async listModels() {
      const list = api()?.model?.list;
      if (list === undefined) return unreachable<readonly ModelOption[]>();
      try {
        const result = unwrap<{ models: readonly HostModel[] }>(await list(), '模型列表读取失败。');
        if (!result.ok) return result;
        return {
          ok: true,
          value: result.value.models.map((model) => ({
            id: model.id,
            label: model.displayName,
            detail: model.provider,
          })),
        };
      } catch (error) {
        return failFrom<readonly ModelOption[]>(error, '模型列表读取失败。');
      }
    },
    subscribe(listener) {
      listened.add(listener);
      const subscribeRaw = api()?.agent?.subscribeEvents;
      if (subscribeRaw === undefined) {
        return () => {
          listened.delete(listener);
        };
      }
      const off = subscribeRaw((event) => {
        // 终态到达后释放 turnId，避免对已结束回合重复 cancel
        if (event.type === 'turn.done' || event.type === 'error') {
          turns.delete(event.sessionId);
        }
        for (const mapped of toUiEvents(event)) {
          if (listened.has(listener)) listener(mapped);
        }
      });
      return () => {
        listened.delete(listener);
        off();
      };
    },
    async startTask(goal, context, now) {
      const send = api()?.agent?.send;
      if (send === undefined) return unreachable<TaskStart>();
      const session = await ensureSession(context.sessionId, goal, context.projectId ?? null);
      if (!session.ok) return { ok: false, error: session.error };
      const sessionId = session.value;
      try {
        const result = unwrap<{ turnId: string }>(
          await send({ sessionId, content: goal }),
          '发送失败，请稍后重试。',
        );
        if (!result.ok) return result;
        const turnId = result.value.turnId;
        turns.set(sessionId, turnId);
        const fresh = emptyTask(now, goal, sessionId);
        // 发送后以宿主落库视图为准（plan/消息/runtimeStatus 有真实来源）；
        // 读取失败不阻断已发出的回合，退回本地占位并保留既有对话
        const loaded = await readTask(sessionId);
        const task: TaskView = loaded.ok
          ? loaded.value
          : context.history.length === 0
            ? fresh
            : { ...fresh, messages: [...context.history, ...fresh.messages] };
        // 回合开始事件：busy 的唯一启动源，视图据此展示停止按钮
        for (const listener of listened) listener({ type: 'turn.start', taskId: sessionId });
        // 让 task.created 先落地，再启动模型流，避免瞬时失败先于任务创建清掉 busy
        setTimeout(() => {
          void streamTurn(
            sessionId,
            turnId,
            context.modelId,
            context.history,
            goal,
            context.fileRefs ?? [],
          );
        }, 0);
        return { ok: true, value: { task } satisfies TaskStart };
      } catch (error) {
        return failFrom<TaskStart>(error, '发送失败，请稍后重试。');
      }
    },
    async cancelTurn(taskId) {
      const cancel = api()?.agent?.cancel;
      if (cancel === undefined) return unreachable<null>();
      const turnId = turns.get(taskId);
      if (turnId === undefined) return { ok: true, value: null };
      try {
        const result = unwrap<{ cancelled: boolean }>(
          await cancel({ sessionId: taskId, turnId }),
          '停止失败，请稍后重试。',
        );
        if (!result.ok) return result;
        // 终态由宿主 turn.done(cancelled) 推送，渲染层不在本地伪造
        return { ok: true, value: null };
      } catch (error) {
        return failFrom<null>(error, '停止失败，请稍后重试。');
      }
    },
    async approvePlan(_taskId, planId) {
      const approve = api()?.agent?.approve;
      if (approve === undefined) return unreachable<null>();
      try {
        return unwrap<null>(
          await approve({ approvalId: planId, decision: 'approved', scope: 'once' }),
          '计划批准失败。',
        );
      } catch (error) {
        return failFrom<null>(error, '计划批准失败。');
      }
    },
    async rejectPlan(_taskId, planId) {
      const approve = api()?.agent?.approve;
      if (approve === undefined) return unreachable<null>();
      try {
        return unwrap<null>(
          await approve({ approvalId: planId, decision: 'denied', scope: 'once' }),
          '计划取消失败。',
        );
      } catch (error) {
        return failFrom<null>(error, '计划取消失败。');
      }
    },
    async runStep(taskId, stepId) {
      const run = api()?.agent?.runStep;
      if (run === undefined) return unreachable<StepOutcome>();
      try {
        // 真实执行步骤：宿主返回 StepOutcome，plan 缺失时以契约错误上报
        const result = unwrap<StepOutcome>(
          await run({ taskId, stepId }),
          '执行步骤失败，请稍后重试。',
        );
        if (!result.ok || result.value.kind !== 'failed') return result;
        // 失败停点同样过统一映射：宿主 fix_workspace 的未信任判定必须是「允许写入」
        return {
          ok: true,
          value: {
            ...result.value,
            error: {
              ...result.value.error,
              recoverAction: recoverActionOf(
                result.value.error.code,
                null,
                result.value.error.recoverAction,
              ),
            },
          },
        };
      } catch (error) {
        return failFrom<StepOutcome>(error, '执行步骤失败，请稍后重试。');
      }
    },
    async decideApproval(_taskId, approvalRequestId, decision, scope) {
      const approve = api()?.agent?.approve;
      if (approve === undefined) return unreachable<null>();
      try {
        // UI 用 allowed/denied，IPC 契约用 approved/denied
        return unwrap<null>(
          await approve({
            approvalId: approvalRequestId,
            decision: decision === 'allowed' ? 'approved' : 'denied',
            scope,
          }),
          '审批提交失败。',
        );
      } catch (error) {
        return failFrom<null>(error, '审批提交失败。');
      }
    },
    async applyDiff(taskId, diffId, checkpointId, _now, decisions) {
      const apply = api()?.agent?.applyDiff;
      if (apply === undefined) return unreachable<null>();
      try {
        const result = unwrap<{ ok: true }>(
          await apply({
            taskId,
            diffId,
            checkpointId,
            // 只传用户显式表态的 hunk；未表态项留空由宿主按整体应用处理
            ...(decisions === undefined || decisions.length === 0 ? {} : { hunks: decisions }),
          }),
          '应用变更失败，请稍后重试。',
        );
        if (!result.ok) return result;
        return { ok: true, value: null };
      } catch (error) {
        return failFrom<null>(error, '应用变更失败，请稍后重试。');
      }
    },
    async revertDiff(taskId, diffId, checkpointId) {
      const revert = api()?.agent?.revertDiff;
      if (revert === undefined) return unreachable<null>();
      try {
        const result = unwrap<{ ok: true }>(
          await revert({ taskId, diffId, checkpointId }),
          '回滚变更失败，请稍后重试。',
        );
        if (!result.ok) return result;
        return { ok: true, value: null };
      } catch (error) {
        return failFrom<null>(error, '回滚变更失败，请稍后重试。');
      }
    },
    async openPreviewArtifact(taskId, artifactId) {
      const open = api()?.preview?.openArtifact;
      if (open === undefined) return unreachable<null>();
      try {
        const result = unwrap<{ ok: true }>(
          // 任务即会话：taskId 直接作为 sessionId 解析产物归属
          await open({ sessionId: taskId, artifactId }),
          '打开产物失败，请稍后重试。',
        );
        if (!result.ok) return result;
        return { ok: true, value: null };
      } catch (error) {
        return failFrom<null>(error, '打开产物失败，请稍后重试。');
      }
    },
  };
}

/**
 * 终端输入切分：支持成对单/双引号与反斜杠转义，不做变量展开、管道或重定向。
 * 这与主进程「不过 shell」的安全边界一致。
 */
function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (escaped) current += '\\';
  if (current.length > 0) tokens.push(current);
  return tokens;
}
