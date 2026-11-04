/**
 * 产品面通道（K1 定义、K2 消费）：项目列表与会话 CRUD。
 *
 * 命名以 K2 已写代码为准（见 K1 任务说明），不得各自发明。
 * 会话真实存储由 K3 服务层注入；未装配时返回 ASTER-SESSION-UNAVAILABLE，
 * 不允许统一返回 UNIMPLEMENTED，否则前端无法区分“未接通”和“参数错误”。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';
import { TaskViewSchema, SkillPackageIdsSchema } from './task-view.js';

const IPC_BASE_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

export const ProjectSummarySchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(4096),
  lastActiveAt: z.number().int().min(0),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

/** 项目列表来源：最近项目存储（workspace-fs 的 recent-projects 纯函数 + 主进程持久化）。 */
export const projectList = defineIpcChannel({
  name: 'aster.v1.project.list',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ projects: z.array(ProjectSummarySchema).max(10) }),
  errorCodes: [...IPC_BASE_ERRORS, 'ASTER-WORKSPACE-STORE-CORRUPT'],
  timeoutMs: 3_000,
  permission: 'project.read',
  idempotent: true,
});

/**
 * 会话列表状态：由任务视图的 runtimeStatus 单点派生，不单独落库。
 * draft=尚未形成计划；running=回合进行中；settled=turn.done（完成/取消）；
 * failed=回合异常终止（可重新发送开启新回合）。
 *
 * 作者：Sam（@sam）
 */
export const SessionStatusSchema = z.enum(['draft', 'running', 'settled', 'failed']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSummarySchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  createdAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  // 项目归属：显式 null 表示无活动工作区；旧台账缺该字段时允许缺省（字段级扩展）
  projectId: z.string().min(1).max(128).nullable().optional(),
  // 旧宿主不回传状态时允许缺省；新版宿主必须按任务视图派生真实状态
  status: SessionStatusSchema.optional(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

/** create 返回的初始状态：未开始任何回合。 */
export const SessionInitialStateSchema = z.object({
  status: z.enum(['idle', 'running', 'failed']),
  lastTurnId: z.string().min(1).max(128).nullable(),
});
export type SessionInitialState = z.infer<typeof SessionInitialStateSchema>;

export const sessionList = defineIpcChannel({
  name: 'aster.v1.session.list',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ sessions: z.array(SessionSummarySchema).max(200) }),
  errorCodes: [...IPC_BASE_ERRORS, 'ASTER-SESSION-UNAVAILABLE'],
  timeoutMs: 3_000,
  permission: 'session.read',
  idempotent: true,
});

/**
 * 恢复会话的完整任务视图。宿主未注入会话存储时返回 ASTER-SESSION-UNAVAILABLE，
 * 任务不存在时返回 ASTER-SESSION-NOT-FOUND；不允许用空视图伪造成功。
 */
export const sessionLoad = defineIpcChannel({
  name: 'aster.v1.session.load',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    taskId: z.string().min(1).max(128),
  }),
  response: TaskViewSchema,
  errorCodes: [...IPC_BASE_ERRORS, 'ASTER-SESSION-UNAVAILABLE', 'ASTER-SESSION-NOT-FOUND'],
  timeoutMs: 5_000,
  permission: 'session.read',
  idempotent: true,
});

export const sessionCreate = defineIpcChannel({
  name: 'aster.v1.session.create',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    name: z.string().min(1).max(128).optional(),
    /** 项目归属（= workspace.open 的 workspaceId）；缺省由主进程取活动工作区 */
    projectId: z.string().min(1).max(128).optional(),
    /** 建立会话时即指定技能选择；缺省沿用用户级默认 */
    skillPackageIds: SkillPackageIdsSchema.optional(),
  }),
  response: z.object({
    sessionId: z.string().min(1).max(128),
    state: SessionInitialStateSchema,
  }),
  errorCodes: [...IPC_BASE_ERRORS, 'ASTER-SESSION-UNAVAILABLE'],
  timeoutMs: 3_000,
  permission: 'session.write',
  idempotent: false,
});

export const sessionRename = defineIpcChannel({
  name: 'aster.v1.session.rename',
  version: 1,
  // strict：改名通道只接受名字，携带技能等其他字段一律拒绝（ASTER-IPC-INVALID-ARGS）
  request: z
    .object({
      traceId: TraceIdSchema,
      sessionId: z.string().min(1).max(128),
      name: z.string().min(1).max(128),
    })
    .strict(),
  response: z.object({
    sessionId: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
  }),
  errorCodes: [...IPC_BASE_ERRORS, 'ASTER-SESSION-UNAVAILABLE', 'ASTER-SESSION-NOT-FOUND'],
  timeoutMs: 3_000,
  permission: 'session.write',
  idempotent: false,
});

/**
 * 会话元数据更新通道：只接受白名单字段，拒绝改名与未知字段。
 * 目前白名单仅 `skillPackageIds`（空数组 = 显式关闭注入），
 * 未来新增字段必须先在此登记并补语义测试，不允许借 rename 夹带。
 */
export const sessionUpdate = defineIpcChannel({
  name: 'aster.v1.session.update',
  version: 1,
  request: z
    .object({
      traceId: TraceIdSchema,
      sessionId: z.string().min(1).max(128),
      skillPackageIds: SkillPackageIdsSchema,
    })
    .strict(),
  response: z.object({
    sessionId: z.string().min(1).max(128),
    skillPackageIds: SkillPackageIdsSchema,
  }),
  errorCodes: [...IPC_BASE_ERRORS, 'ASTER-SESSION-UNAVAILABLE', 'ASTER-SESSION-NOT-FOUND'],
  timeoutMs: 3_000,
  permission: 'session.write',
  // 同一选择重复写入结果一致
  idempotent: true,
});

export type ProjectListRequest = z.infer<typeof projectList.request>;
export type SessionCreateRequest = z.infer<typeof sessionCreate.request>;
export type SessionRenameRequest = z.infer<typeof sessionRename.request>;
export type SessionUpdateRequest = z.infer<typeof sessionUpdate.request>;
