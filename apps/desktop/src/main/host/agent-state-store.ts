/**
 * 会话/任务的运行时投影存储（K1，真实落盘）。
 *
 * 事实前提：本分支 `packages/storage` 只有 `.gitkeep`（K3 尚未落地），因此
 * `session.load` / `agent.runStep` 无法从 K3 存储读取。这里提供一个**真实**的
 * JSON 状态存储（位于 userData 下，不写工作区），作为当前唯一可用的真实读源：
 *   agent-state/sessions.json      会话索引（name/createdAt/updatedAt/taskId）
 *   agent-state/tasks/<taskId>.json { sessionId, turnId, view: TaskView }
 *
 * 字段归属（与验收报告一致，不用占位值糊过去）：
 * - TaskView 全部字段由本存储按契约原样读写，K3 合体后可直接替换存储实现；
 * - 会话与工作区绑定、归档、迁移等字段当前不存在，归属 K3；
 * - 任务与回合的对应关系放在记录外层（sessionId/turnId），不污染 TaskView 契约。
 *
 * 所有写入走「临时文件 + rename」，避免 kill -9 产生半写 JSON。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TaskViewSchema, type TaskView } from '@aster/contracts';

/** 任务记录：TaskView 是契约投影，sessionId/turnId 只作为事件信封的归属信息 */
export interface TaskRecord {
  readonly sessionId: string;
  readonly turnId: string;
  readonly view: TaskView;
}

/** 会话索引条目：仅承载 session.* 通道需要的字段 */
export interface SessionRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly taskId: string;
  /** 项目归属（工作区路径哈希）；无活动工作区时显式为 null，不写空串 */
  readonly projectId?: string | null;
  /** 会话级 skill 选择（packageId 列表）；缺省回落到用户级选择，空数组表示显式不注入 */
  readonly skillPackageIds?: readonly string[];
}

export interface AgentStateStore {
  readTask(taskId: string): Promise<TaskRecord | null>;
  writeTask(record: TaskRecord): Promise<void>;
  readSessions(): Promise<SessionRecord[]>;
  writeSessions(records: readonly SessionRecord[]): Promise<void>;
}

/** 存储损坏与非法 id 的显式错误，由端口层映射为契约错误码 */
export class AgentStateStoreError extends Error {
  constructor(
    readonly reason: string,
    readonly kind: 'corrupt' | 'invalid_id',
  ) {
    super(reason);
    this.name = 'AgentStateStoreError';
  }
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function assertSafeId(id: string, kind: 'task' | 'session'): void {
  if (!SAFE_ID.test(id)) {
    // taskId/sessionId 直接参与文件路径，必须先于任何 IO 拒绝路径穿越
    throw new AgentStateStoreError(`${kind}_id_unsafe`, 'invalid_id');
  }
}

async function readJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    if (error instanceof SyntaxError) {
      throw new AgentStateStoreError('json_invalid', 'corrupt');
    }
    throw error;
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  const temp = `${path}.${Date.now()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), 'utf8');
  await rename(temp, path);
}

/**
 * 创建状态存储。`rootDir` 是应用状态目录（生产为 userData/agent-state）。
 */
export function createAgentStateStore(rootDir: string): AgentStateStore {
  const taskDir = join(rootDir, 'tasks');
  const sessionPath = join(rootDir, 'sessions.json');

  return {
    async readTask(taskId) {
      assertSafeId(taskId, 'task');
      const raw = await readJson(join(taskDir, `${taskId}.json`));
      if (raw === null) return null;
      if (typeof raw !== 'object' || raw === null) {
        throw new AgentStateStoreError('task_record_shape', 'corrupt');
      }
      const record = raw as { sessionId?: unknown; turnId?: unknown; view?: unknown };
      if (typeof record.sessionId !== 'string' || typeof record.turnId !== 'string') {
        throw new AgentStateStoreError('task_meta_missing', 'corrupt');
      }
      // 读侧强制契约校验：损坏的任务视图不允许以“空视图”或部分字段返回
      const parsed = TaskViewSchema.safeParse(record.view);
      if (!parsed.success) {
        throw new AgentStateStoreError('task_view_schema', 'corrupt');
      }
      return { sessionId: record.sessionId, turnId: record.turnId, view: parsed.data };
    },

    async writeTask(record) {
      assertSafeId(record.view.taskId, 'task');
      await mkdir(taskDir, { recursive: true });
      // 写前再校验一次，避免把非法视图写进磁盘后污染后续读取
      const parsed = TaskViewSchema.safeParse(record.view);
      if (!parsed.success) {
        throw new AgentStateStoreError('task_view_schema', 'invalid_id');
      }
      await writeJsonAtomic(join(taskDir, `${record.view.taskId}.json`), {
        sessionId: record.sessionId,
        turnId: record.turnId,
        view: parsed.data,
      });
    },

    async readSessions() {
      const raw = await readJson(sessionPath);
      if (raw === null) return [];
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new AgentStateStoreError('sessions_shape', 'corrupt');
      }
      const list = (raw as { sessions?: unknown }).sessions;
      if (!Array.isArray(list)) {
        throw new AgentStateStoreError('sessions_missing', 'corrupt');
      }
      return list as SessionRecord[];
    },

    async writeSessions(records) {
      await writeJsonAtomic(sessionPath, { sessions: records });
    },
  };
}
