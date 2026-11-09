/**
 * 会话存储端口（K1 真实实现）。
 *
 * 事实：本分支 `packages/storage` 为空（只有 `.gitkeep`），K3 尚未提供会话表。
 * 因此这里基于 `agent-state-store` 的真实 JSON 落盘实现四个会话方法，而不是留空接口：
 * - `create` 同时写入会话索引与初始 TaskView（taskId 暂等于 sessionId）；；
 * - `load` 真实读取任务记录并用 `TaskViewSchema` 校验，缺失返回 ASTER-SESSION-NOT-FOUND；
 * - 存储损坏返回 ASTER-INTERNAL（不降级成“空视图”）。
 * K3 合体后可用其存储实现替换本端口，通道契约保持不变。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import {
  createAppError,
  type SessionInitialState,
  type SessionStatus,
  type SessionSummary,
  type TaskView,
} from '@aster/contracts';
import {
  AgentStateStoreError,
  type AgentStateStore,
  type SessionRecord,
} from './agent-state-store.js';

export interface SessionListResult {
  readonly sessions: readonly SessionSummary[];
}

export interface SessionCreateInput {
  readonly name?: string;
  /** 项目归属：渲染层下发并持久化；缺省取活动工作区的 projectId（spec/54 §8） */
  readonly projectId?: string;
  /** 会话级技能选择；缺省沿用用户级默认，空数组显式关闭 */
  readonly skillPackageIds?: readonly string[];
  readonly traceId: string;
}

export interface SessionCreateResult {
  readonly sessionId: string;
  readonly state: SessionInitialState;
}

export interface SessionRenameInput {
  readonly sessionId: string;
  readonly name: string;
  readonly traceId: string;
}

export interface SessionRenameResult {
  readonly sessionId: string;
  readonly name: string;
}

/** 会话元数据白名单更新：只写技能选择，改名必须走 rename */
export interface SessionUpdateInput {
  readonly sessionId: string;
  readonly skillPackageIds: readonly string[];
  readonly traceId: string;
}

export interface SessionUpdateResult {
  readonly sessionId: string;
  readonly skillPackageIds: readonly string[];
}

/** 恢复会话：taskId 是会话内任务的唯一标识，视图结构由契约 TaskViewSchema 固定。 */
export interface SessionLoadInput {
  readonly taskId: string;
  readonly traceId: string;
}

export interface SessionPort {
  list(signal: AbortSignal): Promise<SessionListResult>;
  create(input: SessionCreateInput, signal: AbortSignal): Promise<SessionCreateResult>;
  rename(input: SessionRenameInput, signal: AbortSignal): Promise<SessionRenameResult>;
  update(input: SessionUpdateInput, signal: AbortSignal): Promise<SessionUpdateResult>;
  load(input: SessionLoadInput, signal: AbortSignal): Promise<TaskView>;
}

export interface SessionHostOptions {
  readonly store: AgentStateStore;
  readonly now?: () => number;
  readonly createId?: () => string;
  /** 新建会话未显式传 projectId 时的默认值（活动工作区）；无工作区返回 null */
  readonly defaultProjectId?: () => string | null;
}

/**
 * 任务视图 runtimeStatus → 会话状态（单点映射，列表与详情共用同一口径）。
 * 口径：turn.done 的两种收尾（completed / cancelled）都归 settled；
 * 只有彻底失败的回合归 failed；其余进行中的停点归 running。可重新发送即“重开”。
 *
 * 作者：Sam（@sam）
 */
export function sessionStatusOf(runtimeStatus: TaskView['runtimeStatus']): SessionStatus {
  if (runtimeStatus === 'created' || runtimeStatus === 'planning') return 'draft';
  if (runtimeStatus === 'completed' || runtimeStatus === 'cancelled') return 'settled';
  if (runtimeStatus === 'failed') return 'failed';
  return 'running';
}

/** 新的空任务视图：未产生计划，也无任何消息与审批 */
function createInitialTaskView(taskId: string, title: string, at: number): TaskView {
  return {
    taskId,
    title,
    goal: '',
    createdAt: at,
    updatedAt: at,
    runtimeStatus: 'created',
    plan: null,
    messages: [],
    activities: [],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: null,
    pendingApproval: null,
    artifacts: [],
  };
}

function mapStoreError(error: unknown, traceId: string, channel: string): unknown {
  if (error instanceof AgentStateStoreError) {
    // 非法 id 归参数错误；JSON/结构损坏归内部错误，二者都不能伪装成“会话不存在”
    return createAppError(
      error.kind === 'invalid_id' ? 'ASTER-IPC-INVALID-ARGS' : 'ASTER-INTERNAL',
      traceId,
      { channel, reason: error.reason },
    );
  }
  return error;
}

/** 创建真实会话端口；生产在装配根注入，K3 可用同接口替换 */
export function createSessionHost(options: SessionHostOptions): SessionPort {
  const now = options.now ?? Date.now;
  const createId = options.createId ?? randomUUID;

  async function loadSessions(traceId: string): Promise<SessionRecord[]> {
    try {
      return await options.store.readSessions();
    } catch (error) {
      throw mapStoreError(error, traceId, 'aster.v1.session.list');
    }
  }

  /**
   * 列表状态读源：任务视图 runtimeStatus。
   * 任务缺失（历史台账）按草稿；读取失败按 failed，不把损坏伪装成“未开始”。
   */
  async function statusFor(record: SessionRecord): Promise<SessionStatus> {
    try {
      const task = await options.store.readTask(record.taskId);
      return task === null ? 'draft' : sessionStatusOf(task.view.runtimeStatus);
    } catch {
      return 'failed';
    }
  }

  return {
    async list(signal) {
      signal.throwIfAborted();
      const sessions = await loadSessions('session-list');
      const sorted = [...sessions].sort((left, right) => right.updatedAt - left.updatedAt);
      return {
        sessions: await Promise.all(
          sorted.map(
            async (record): Promise<SessionSummary> => ({
              id: record.id,
              name: record.name,
              createdAt: record.createdAt,
              updatedAt: record.updatedAt,
              projectId: record.projectId ?? null,
              status: await statusFor(record),
            }),
          ),
        ),
      };
    },

    async create(input, signal) {
      signal.throwIfAborted();
      const at = now();
      const sessionId = `sess_${createId()}`;
      const taskId = sessionId;
      const turnId = `turn_${createId()}`;
      const name = input.name ?? '新会话';
      // 缺省不允许空串：显式传值优先，其次活动工作区，最后落 null（spec/54 §8）
      const projectId =
        input.projectId !== undefined && input.projectId !== ''
          ? input.projectId
          : (options.defaultProjectId?.() ?? null);
      try {
        const sessions = await options.store.readSessions();
        await options.store.writeTask({
          sessionId,
          turnId,
          view: createInitialTaskView(taskId, name, at),
        });
        await options.store.writeSessions([
          ...sessions,
          {
            id: sessionId,
            name,
            createdAt: at,
            updatedAt: at,
            taskId,
            projectId,
            ...(input.skillPackageIds === undefined
              ? {}
              : { skillPackageIds: [...input.skillPackageIds] }),
          },
        ]);
      } catch (error) {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.create');
      }
      return { sessionId, state: { status: 'idle', lastTurnId: null } };
    },

    async rename(input, signal) {
      signal.throwIfAborted();
      const sessions = await loadSessions(input.traceId).catch((error: unknown) => {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.rename');
      });
      const target = sessions.find((record) => record.id === input.sessionId);
      if (target === undefined) {
        throw createAppError('ASTER-SESSION-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.session.rename',
          sessionId: input.sessionId,
        });
      }
      const at = now();
      try {
        await options.store.writeSessions(
          sessions.map((record) =>
            record.id === input.sessionId ? { ...record, name: input.name, updatedAt: at } : record,
          ),
        );
      } catch (error) {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.rename');
      }
      return { sessionId: input.sessionId, name: input.name };
    },

    async update(input, signal) {
      signal.throwIfAborted();
      const sessions = await loadSessions(input.traceId).catch((error: unknown) => {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.update');
      });
      const target = sessions.find((record) => record.id === input.sessionId);
      if (target === undefined) {
        throw createAppError('ASTER-SESSION-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.session.update',
          sessionId: input.sessionId,
        });
      }
      const at = now();
      const skillPackageIds = [...input.skillPackageIds];
      try {
        await options.store.writeSessions(
          sessions.map((record) =>
            record.id === input.sessionId ? { ...record, skillPackageIds, updatedAt: at } : record,
          ),
        );
      } catch (error) {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.update');
      }
      return { sessionId: input.sessionId, skillPackageIds };
    },

    async load(input, signal) {
      signal.throwIfAborted();
      let record;
      try {
        record = await options.store.readTask(input.taskId);
      } catch (error) {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.load');
      }
      if (record === null) {
        throw createAppError('ASTER-SESSION-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.session.load',
          taskId: input.taskId,
        });
      }
      // 技能选择存于会话索引而非任务视图：load 时回填为只读投影，保证重启后仍可读
      const sessions = await loadSessions(input.traceId).catch((error: unknown) => {
        throw mapStoreError(error, input.traceId, 'aster.v1.session.load');
      });
      const session = sessions.find((item) => item.id === record.sessionId);
      if (session?.skillPackageIds === undefined) return record.view;
      return { ...record.view, skillPackageIds: [...session.skillPackageIds] };
    },
  };
}
