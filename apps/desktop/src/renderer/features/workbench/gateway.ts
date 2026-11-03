/**
 * 宿主网关：只用 K1 公布的 aster.v1.* 通道名，不自造 IPC 名。
 *
 * 探测顺序：`window.aster.v1`（K1 的命名空间）→ 不存在即视为未装配。
 * 任何未装配能力都返回 ASTER-IPC-UNIMPLEMENTED 并附带可读原因，
 * 视图显示「该功能尚未接通」，不静默吞掉、不伪造成功。
 *
 * 作者：Sam（@sam）
 */
import type { AgentPushEvent } from '@aster/contracts';
import type {
  AgentUiEvent,
  AppGateway,
  ApprovalDecision,
  ApprovalScope,
  AttachmentChip,
  GatewayResult,
  ModelOption,
  PermissionMode,
  ProjectSummary,
  SessionSummary,
  StepOutcome,
  TaskStart,
  TaskView,
  UiError,
} from './types.js';

/** K1 消费侧契约：字段为界面所需最小集，真实 schema 由 K1 落定 */
interface AsterV1Bridge {
  readonly project?: {
    list?(): Promise<unknown>;
  };
  readonly session?: {
    list?(input: { readonly projectId: string }): Promise<unknown>;
    create?(input: { readonly projectId: string | null; readonly title: string }): Promise<unknown>;
    rename?(input: { readonly taskId: string; readonly title: string }): Promise<unknown>;
  };
  readonly workspace?: {
    pickFolder?(): Promise<unknown>;
  };
  readonly model?: {
    list?(): Promise<unknown>;
  };
  readonly agent?: {
    send?(input: {
      readonly goal: string;
      readonly permission: PermissionMode;
      readonly modelId: string;
      readonly workspacePath: string | null;
      readonly attachments: readonly AttachmentChip[];
    }): Promise<unknown>;
    cancel?(input: { readonly taskId: string }): Promise<unknown>;
    approve?(input: {
      readonly taskId: string;
      readonly approvalRequestId: string;
      readonly decision: ApprovalDecision;
      readonly scope: ApprovalScope;
    }): Promise<unknown>;
    events?(handler: (event: AgentUiEvent) => void): () => void;
    /** K1 真实推送通道（aster.v1.agent.events）：原始 AgentPushEvent，需在适配层收窄 */
    subscribeEvents?(handler: (event: AgentPushEvent) => void): () => void;
  };
}

export function getAsterV1(): AsterV1Bridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: AsterV1Bridge } }).aster;
  return api?.v1 ?? null;
}

export function unimplemented<T>(channel: string, reason: string): GatewayResult<T> {
  return {
    ok: false,
    error: {
      code: 'ASTER-IPC-UNIMPLEMENTED',
      message: `${reason}（通道 ${channel} 尚未装配）`,
      recoverAction: 'retry',
    },
  };
}

function failFrom<T>(error: unknown, channel: string): GatewayResult<T> {
  const record = error as { code?: unknown; message?: unknown } | null;
  return {
    ok: false,
    error: {
      code: typeof record?.code === 'string' ? record.code : 'ASTER-INTERNAL',
      message:
        typeof record?.message === 'string' ? record.message : `调用 ${channel} 失败，请稍后重试。`,
      recoverAction: 'retry',
    },
  };
}

/** 宿主返回 IpcResult 包装时解包；直接返回数据时原样使用 */
function unwrap<T>(value: unknown, channel: string): GatewayResult<T> {
  if (typeof value !== 'object' || value === null) {
    return failFrom<T>(null, channel);
  }
  const record = value as { ok?: unknown; value?: unknown; error?: unknown };
  if (record.ok === false) {
    return failFrom<T>(record.error, channel);
  }
  if (record.ok === true) {
    return { ok: true, value: record.value as T };
  }
  return { ok: true, value: value as T };
}

function emptyTask(now: number, goal: string, taskId: string): TaskView {
  return {
    taskId,
    title: goal.length > 24 ? `${goal.slice(0, 24)}…` : goal,
    goal,
    createdAt: now,
    updatedAt: now,
    runtimeStatus: 'created',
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

/** 推送事件 → 界面事件：只映射本次需要消费的瞬态状态，其余保持不处理 */
function toUiEvent(event: AgentPushEvent): AgentUiEvent | null {
  const taskId = event.sessionId;
  if (event.type === 'turn.status') {
    const attempt = event.payload['attempt'];
    if (event.payload['status'] === 'retrying' && typeof attempt === 'number') {
      return { type: 'retrying', taskId, attempt };
    }
    return null;
  }
  // 成功终态或最终失败都意味着重试行必须消失
  if (event.type === 'turn.done' || event.type === 'error') {
    return { type: 'retry.clear', taskId };
  }
  return null;
}

/** 生产网关：缺通道时逐项返回明确错误，控制器据此展示原因 */
export function createHostGateway(): AppGateway {
  const v1 = getAsterV1();
  const channel = (name: string): string => `aster.v1.${name}`;
  const missing = (name: string, what: string): GatewayResult<never> =>
    unimplemented(channel(name), what);

  return {
    available: v1 !== null,
    source: 'host',
    async listProjects() {
      const api = getAsterV1()?.project?.list;
      if (api === undefined) return missing('project.list', '项目列表读取');
      try {
        const raw = await api();
        const list = raw as { projects?: readonly ProjectSummary[] };
        return unwrap<readonly ProjectSummary[]>(list.projects ?? raw, channel('project.list'));
      } catch (error) {
        return failFrom(error, channel('project.list'));
      }
    },
    async listSessions(projectId) {
      const api = getAsterV1()?.session?.list;
      if (api === undefined) return missing('session.list', '会话列表读取');
      try {
        const raw = await api({ projectId });
        const list = raw as { sessions?: readonly SessionSummary[] };
        return unwrap<readonly SessionSummary[]>(list.sessions ?? raw, channel('session.list'));
      } catch (error) {
        return failFrom(error, channel('session.list'));
      }
    },
    async createSession(projectId, title) {
      const api = getAsterV1()?.session?.create;
      if (api === undefined) return missing('session.create', '新建会话');
      try {
        return unwrap<SessionSummary>(await api({ projectId, title }), channel('session.create'));
      } catch (error) {
        return failFrom(error, channel('session.create'));
      }
    },
    loadTask: () =>
      Promise.resolve(missing('session.list', '会话内容恢复需要 K1 提供会话读取通道')),
    async pickFolder() {
      const api = getAsterV1()?.workspace?.pickFolder;
      if (api === undefined) return missing('workspace.pickFolder', '原生目录选择');
      try {
        const raw = (await api()) as { path?: string };
        const path = raw?.path;
        if (typeof path !== 'string') return failFrom(null, channel('workspace.pickFolder'));
        return { ok: true, value: path };
      } catch (error) {
        return failFrom(error, channel('workspace.pickFolder'));
      }
    },
    async listModels() {
      const api = getAsterV1()?.model?.list;
      if (api === undefined) return missing('model.list', '模型列表读取');
      try {
        const raw = (await api()) as { models?: readonly ModelOption[] };
        return unwrap<readonly ModelOption[]>(raw.models ?? raw, channel('model.list'));
      } catch (error) {
        return failFrom(error, channel('model.list'));
      }
    },
    subscribe(listener) {
      const agent = getAsterV1()?.agent;
      // 兼容旧桥（events 直接给 AgentUiEvent）；真实 preload 暴露 subscribeEvents
      if (agent?.events !== undefined) return agent.events(listener);
      const subscribeRaw = agent?.subscribeEvents;
      if (subscribeRaw === undefined) return () => {};
      return subscribeRaw((event) => {
        const mapped = toUiEvent(event);
        if (mapped !== null) listener(mapped);
      });
    },
    async startTask(goal, context, now) {
      const api = getAsterV1()?.agent?.send;
      if (api === undefined) return missing('agent.send', '发送任务');
      try {
        const raw = (await api({
          goal,
          permission: context.permission,
          modelId: context.modelId,
          workspacePath: context.workspacePath,
          attachments: context.attachments,
        })) as { taskId?: string; title?: string };
        const taskId = raw?.taskId;
        if (typeof taskId !== 'string') return failFrom(null, channel('agent.send'));
        const task = {
          ...emptyTask(now, goal, taskId),
          title: typeof raw.title === 'string' ? raw.title : emptyTask(now, goal, taskId).title,
        };
        return { ok: true, value: { task } satisfies TaskStart };
      } catch (error) {
        return failFrom(error, channel('agent.send'));
      }
    },
    async cancelTurn(taskId) {
      const api = getAsterV1()?.agent?.cancel;
      if (api === undefined) return missing('agent.cancel', '中止当前回合');
      try {
        return unwrap<null>(await api({ taskId }), channel('agent.cancel'));
      } catch (error) {
        return failFrom(error, channel('agent.cancel'));
      }
    },
    async approvePlan(taskId, planId) {
      const api = getAsterV1()?.agent?.approve;
      if (api === undefined) return missing('agent.approve', '计划批准');
      try {
        return unwrap<null>(
          await api({ taskId, approvalRequestId: planId, decision: 'allowed', scope: 'once' }),
          channel('agent.approve'),
        );
      } catch (error) {
        return failFrom(error, channel('agent.approve'));
      }
    },
    async rejectPlan(taskId, planId) {
      const api = getAsterV1()?.agent?.approve;
      if (api === undefined) return missing('agent.approve', '计划取消');
      try {
        return unwrap<null>(
          await api({ taskId, approvalRequestId: planId, decision: 'denied', scope: 'once' }),
          channel('agent.approve'),
        );
      } catch (error) {
        return failFrom(error, channel('agent.approve'));
      }
    },
    runStep: () =>
      Promise.resolve(
        missing('agent.events', '步骤执行由 agent.events 事件流驱动') as GatewayResult<StepOutcome>,
      ),
    async decideApproval(taskId, approvalRequestId, decision, scope) {
      const api = getAsterV1()?.agent?.approve;
      if (api === undefined) return missing('agent.approve', '审批决策');
      try {
        return unwrap<null>(
          await api({ taskId, approvalRequestId, decision, scope }),
          channel('agent.approve'),
        );
      } catch (error) {
        return failFrom(error, channel('agent.approve'));
      }
    },
    applyDiff: () => Promise.resolve(missing('agent.approve', '变更应用')),
    revertDiff: () => Promise.resolve(missing('agent.approve', '变更回退')),
    cancelTerminal: () => Promise.resolve(missing('agent.cancel', '取消命令')),
  };
}

/** 生产环境兜底：没有 preload 时所有通道都不可用 */
export function createUnavailableGateway(): AppGateway {
  const reason = '宿主通道未装配（preload 未提供 window.aster）';
  const no = <T>(name: string): Promise<GatewayResult<T>> =>
    Promise.resolve(unimplemented<T>(`aster.v1.${name}`, reason));
  return {
    available: false,
    source: 'host',
    listProjects: () => no('project.list'),
    listSessions: () => no('session.list'),
    createSession: () => no('session.create'),
    loadTask: () => no('session.list'),
    pickFolder: () => no('workspace.pickFolder'),
    listModels: () => no('model.list'),
    subscribe: () => () => {},
    startTask: () => no('agent.send'),
    cancelTurn: () => no('agent.cancel'),
    approvePlan: () => no('agent.approve'),
    rejectPlan: () => no('agent.approve'),
    runStep: () => no<'step'>('agent.events') as Promise<GatewayResult<StepOutcome>>,
    decideApproval: () => no('agent.approve'),
    applyDiff: () => no('agent.approve'),
    revertDiff: () => no('agent.approve'),
    cancelTerminal: () => no('agent.cancel'),
  };
}

export function errorOf(error: UiError): UiError {
  return error;
}
