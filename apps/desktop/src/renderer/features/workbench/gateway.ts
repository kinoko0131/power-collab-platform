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
import type { AgentPushEvent } from '@aster/contracts';
import type {
  AgentUiEvent,
  AppGateway,
  ChatMessage,
  GatewayResult,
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
}

/** preload 暴露的最小消费侧契约（与 packages/contracts 对齐） */
interface AsterV1Bridge {
  readonly project?: {
    list?(): Promise<unknown>;
  };
  readonly session?: {
    list?(): Promise<unknown>;
    create?(input?: { readonly name?: string }): Promise<unknown>;
    load?(input: { readonly taskId: string }): Promise<unknown>;
  };
  readonly workspace?: {
    pickFolder?(): Promise<unknown>;
  };
  readonly model?: {
    list?(): Promise<unknown>;
    chat?(input: {
      readonly sessionId: string;
      readonly turnId: string;
      readonly modelId: string;
      readonly messages: readonly {
        readonly role: 'system' | 'user' | 'assistant';
        readonly content: readonly { readonly type: 'text'; readonly text: string }[];
      }[];
    }): Promise<unknown>;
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
  };
}

export function getAsterV1(): AsterV1Bridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: AsterV1Bridge } }).aster;
  return api?.v1 ?? null;
}

const UNREACHABLE = '本地服务未连接';

/** 面向用户的错误文案：任何内部符号（aster.v1./preload/window.aster）都在此截断 */
function userMessage(message: unknown): string {
  if (typeof message !== 'string' || message.trim().length === 0) return UNREACHABLE;
  if (/aster\.v1\.|\bpreload\b|window\.aster/i.test(message)) return UNREACHABLE;
  return message;
}

function failFrom<T>(error: unknown, fallback: string): GatewayResult<T> {
  const record = error as IpcErrorLike | null;
  return {
    ok: false,
    error: {
      code: typeof record?.code === 'string' ? record.code : 'ASTER-INTERNAL',
      message: userMessage(record?.message ?? fallback),
      recoverAction: 'retry',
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

interface HostSession {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: number;
  readonly projectId?: string | null;
}

interface HostModel {
  readonly id: string;
  readonly displayName: string;
  readonly provider: string;
}

/** 推送事件 → 界面事件。一个宿主事件可能同时结束重试行与回合。 */
function toUiEvents(event: AgentPushEvent): AgentUiEvent[] {
  const taskId = event.sessionId;
  switch (event.type) {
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
      const code = event.payload['code'];
      // 取消会先推一条 ASTER-MODEL-CANCELLED，真正终态由 turn.done(cancelled) 承载
      if (code === 'ASTER-MODEL-CANCELLED') return [];
      return [
        { type: 'retry.clear', taskId },
        {
          type: 'turn.error',
          taskId,
          error: {
            code: typeof code === 'string' ? code : 'ASTER-INTERNAL',
            message: userMessage(event.payload['message']),
            recoverAction: 'retry',
          },
        },
      ];
    }
    default:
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

  const api = (): AsterV1Bridge | null => getAsterV1();

  const ensureSession = async (
    preferred: string | null,
    goal: string,
  ): Promise<GatewayResult<string>> => {
    if (preferred !== null) {
      currentSessionId = preferred;
      return { ok: true, value: preferred };
    }
    if (currentSessionId !== null) return { ok: true, value: currentSessionId };
    const create = api()?.session?.create;
    if (create === undefined) return unreachable<string>();
    try {
      const result = unwrap<{ sessionId: string }>(
        await create({ name: goal.slice(0, 24) }),
        '新建会话',
      );
      if (!result.ok) return result;
      currentSessionId = result.value.sessionId;
      return { ok: true, value: result.value.sessionId };
    } catch (error) {
      return failFrom<string>(error, '新建会话失败，请稍后重试。');
    }
  };

  /** 模型流：经 model.chat 触发；增量由 subscribeEvents 投递 */
  const streamTurn = async (
    sessionId: string,
    turnId: string,
    modelId: string,
    history: readonly ChatMessage[],
    goal: string,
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
    const messages = [
      ...history.map((message) => ({
        role: message.role,
        content: [{ type: 'text' as const, text: message.text }],
      })),
      { role: 'user' as const, content: [{ type: 'text' as const, text: goal }] },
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

  return {
    available: api() !== null,
    source: 'host',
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
            // 会话归属以主进程回传为准，缺失时才按当前选中项目回落
            projectId: session.projectId ?? projectId,
            title: session.name,
            // 会话列表不携带运行时状态：以“草稿”投影，真实状态由打开后的 TaskView 决定
            state: 'W-DRAFT',
            updatedAt: session.updatedAt,
            pendingDecision: 0,
          })),
        };
      } catch (error) {
        return failFrom<readonly SessionSummary[]>(error, '会话列表读取失败。');
      }
    },
    async createSession(projectId, title) {
      const create = api()?.session?.create;
      if (create === undefined) return unreachable<SessionSummary>();
      try {
        const result = unwrap<{ sessionId: string }>(
          await create({ name: title }),
          '新建会话失败。',
        );
        if (!result.ok) return result;
        currentSessionId = result.value.sessionId;
        return {
          ok: true,
          value: {
            taskId: result.value.sessionId,
            projectId: projectId ?? '',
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
      const load = api()?.session?.load;
      if (load === undefined) return unreachable<TaskView>();
      try {
        const result = unwrap<TaskView>(await load({ taskId }), '会话内容恢复失败。');
        currentSessionId = taskId;
        return result;
      } catch (error) {
        return failFrom<TaskView>(error, '会话内容恢复失败。');
      }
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
      const session = await ensureSession(context.sessionId, goal);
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
        // 同一会话续聊时保留既有消息，避免每次发送都把对话清成一轮
        const task: TaskView =
          context.history.length === 0
            ? fresh
            : { ...fresh, messages: [...context.history, ...fresh.messages] };
        // 回合开始事件：busy 的唯一启动源，视图据此展示停止按钮
        for (const listener of listened) listener({ type: 'turn.start', taskId: sessionId });
        // 让 task.created 先落地，再启动模型流，避免瞬时失败先于任务创建清掉 busy
        setTimeout(() => {
          void streamTurn(sessionId, turnId, context.modelId, context.history, goal);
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
    runStep: () => Promise.resolve(unreachable<StepOutcome>()),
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
    applyDiff: () => Promise.resolve(unreachable<null>()),
    revertDiff: () => Promise.resolve(unreachable<null>()),
  };
}
