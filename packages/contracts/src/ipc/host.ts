/**
 * M1 workspace/file 与 M3 gateway/settings 的宿主通道契约（集成方落地）。
 *
 * 本文件只定义契约：请求/响应 schema、错误码、超时、权限、版本。
 * 业务实现由各模块分支提供（`packages/workspace-fs`、`packages/settings`、
 * `packages/model-provider`），主进程仅通过适配器注入接线，不在契约层写逻辑。
 *
 * 与契约申请的已知差异（以实现为准，申请中未同步）：
 * - `trustState` 取 `trusted | restricted`（M1 实现），而非申请中的 `untrusted`；
 * - `fs.readFile` 返回 `readOnlyReasons[]` 数组（M1 允许多重只读原因）；
 * - `fs.readDir` 返回 `returned` / `ignored`，与 `DirectoryPage` 字段一致。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

/** 工作区 ID：M1 `createWorkspaceId` 产出的 32 位小写十六进制 */
const WorkspaceIdSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, 'workspaceId 必须是 32 位小写十六进制');

/**
 * 目录相对路径：`fs.readDir` 需要能读取工作区根目录，空串表示根；
 * 其余规则与文件路径一致（拒绝绝对路径、反斜杠、空段与 `.`/`..` 段）。
 */
const RelativeDirPathSchema = z
  .string()
  .max(4096)
  .refine(
    (value) =>
      value === '' ||
      (!value.startsWith('/') &&
        !value.includes('\\') &&
        value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')),
    '必须是工作区内规范化的相对目录路径（空串表示根目录）',
  );

/** 工作区相对路径：拒绝绝对路径、反斜杠、空段与 `.`/`..` 段 */
const RelativePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
    '必须是工作区内规范化的相对路径',
  );

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, 'sha256 必须是 64 位小写十六进制');

/** 所有宿主通道都至少可能返回这三种 IPC 级失败 */
const IPC_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

const FS_READ_ERRORS = [
  ...IPC_ERRORS,
  'ASTER-FS-NOT-FOUND',
  'ASTER-FS-PERMISSION',
  'ASTER-FS-OUTSIDE-WORKSPACE',
  'ASTER-FS-INVALID-ARGS',
] as const;

const RecentProjectEntrySchema = z.object({
  path: z.string().min(1).max(4096),
  name: z.string().min(1).max(256),
  lastOpenedAt: z.number().int().min(0),
  indexStatus: z.enum(['idle', 'indexing', 'ready', 'partial']),
  available: z.boolean(),
});

export const workspaceOpen = defineIpcChannel({
  name: 'aster.v1.workspace.open',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    path: z.string().min(1).max(4096),
    /**
     * 重新绑定：把该旧 projectId 的会话迁移到本次打开的新根。
     * 复用 open 通道而非新增通道（契约通道数保持不变）；迁移前校验根内仍能命中会话引用文件，
     * 校验失败不改旧会话与旧 descriptor。
     */
    rebindProjectId: WorkspaceIdSchema.optional(),
  }),
  response: z.object({
    workspaceId: WorkspaceIdSchema,
    rootPath: z.string().min(1).max(4096),
    trustState: z.enum(['trusted', 'restricted']),
    readOnly: z.boolean(),
    hasGitDir: z.boolean(),
    openedAt: z.number().int().min(0),
  }),
  errorCodes: [
    ...IPC_ERRORS,
    'ASTER-FS-NOT-FOUND',
    'ASTER-FS-PERMISSION',
    'ASTER-FS-NOT-DIRECTORY',
    'ASTER-FS-INVALID-ARGS',
    'ASTER-WORKSPACE-UNTRUSTED',
  ],
  timeoutMs: 10_000,
  permission: 'workspace.read',
  idempotent: false,
});

export const workspaceCreate = defineIpcChannel({
  name: 'aster.v1.workspace.create',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    parentPath: z.string().min(1).max(4096),
    name: z.string().min(1).max(256),
  }),
  response: z.object({
    workspaceId: WorkspaceIdSchema,
    rootPath: z.string().min(1).max(4096),
  }),
  errorCodes: [
    ...IPC_ERRORS,
    'ASTER-FS-INVALID-ARGS',
    'ASTER-FS-PERMISSION',
    // 父目录不存在时由 workspace-fs 返回 NOT-FOUND，宿主层不伪装成参数错误
    'ASTER-FS-NOT-FOUND',
    'ASTER-WORKSPACE-EXISTS',
  ],
  timeoutMs: 10_000,
  permission: 'workspace.write',
  idempotent: false,
});

export const workspaceListRecent = defineIpcChannel({
  name: 'aster.v1.workspace.listRecent',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    // 默认与上限均为 10，与 M1 MAX_RECENT_PROJECTS 对齐
    limit: z.number().int().min(1).max(10).optional(),
  }),
  response: z.object({ items: z.array(RecentProjectEntrySchema) }),
  errorCodes: [...IPC_ERRORS, 'ASTER-WORKSPACE-STORE-CORRUPT'],
  timeoutMs: 5_000,
  permission: 'workspace.read',
  idempotent: true,
});

export const workspaceRemoveRecent = defineIpcChannel({
  name: 'aster.v1.workspace.removeRecent',
  version: 1,
  request: z.object({ traceId: TraceIdSchema, path: z.string().min(1).max(4096) }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: [...IPC_ERRORS, 'ASTER-FS-INVALID-ARGS'],
  timeoutMs: 5_000,
  permission: 'workspace.write',
  idempotent: true,
});

/**
 * 原生目录选择（K2 打开项目入口）。取消返回 path=null，不当作错误。
 * 主进程未注入 dialog 实现时返回 ASTER-WORKSPACE-PICKER-UNAVAILABLE。
 */
export const workspacePickFolder = defineIpcChannel({
  name: 'aster.v1.workspace.pickFolder',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ path: z.string().min(1).max(4096).nullable() }),
  errorCodes: [...IPC_ERRORS, 'ASTER-WORKSPACE-PICKER-UNAVAILABLE'],
  timeoutMs: 300_000,
  permission: 'workspace.read',
  idempotent: false,
});

export const fsReadDir = defineIpcChannel({
  name: 'aster.v1.fs.readDir',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    workspaceId: WorkspaceIdSchema,
    path: RelativeDirPathSchema,
    cursor: z.string().min(1).max(256).optional(),
    pageSize: z.number().int().min(1).max(1000).optional(),
  }),
  response: z.object({
    entries: z.array(
      z.object({
        path: RelativePathSchema,
        name: z.string().min(1).max(256),
        kind: z.enum(['file', 'dir', 'symlink']),
        sizeBytes: z.number().int().min(0),
        mtimeMs: z.number().min(0),
      }),
    ),
    total: z.number().int().min(0),
    returned: z.number().int().min(0),
    nextCursor: z.string().min(1).max(256).nullable(),
    virtualized: z.boolean(),
    ignored: z.boolean(),
  }),
  errorCodes: [...FS_READ_ERRORS, 'ASTER-FS-READ-ONLY'],
  timeoutMs: 10_000,
  permission: 'fs.read',
  idempotent: true,
});

export const fsReadFile = defineIpcChannel({
  name: 'aster.v1.fs.readFile',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    workspaceId: WorkspaceIdSchema,
    path: RelativePathSchema,
  }),
  response: z.object({
    path: RelativePathSchema,
    encoding: z.enum(['utf-8', 'utf-16le', 'utf-16be', 'gbk', 'unknown']),
    content: z.string(),
    sizeBytes: z.number().int().min(0),
    sha256: Sha256Schema,
    readOnly: z.boolean(),
    readOnlyReasons: z.array(
      z.enum(['too-large', 'binary', 'encoding-unknown', 'save-unsupported-encoding']),
    ),
    warnings: z.array(
      z.enum([
        'encoding-detected-gbk',
        'encoding-detection-failed',
        'file-too-large',
        'binary-preview-skipped',
      ]),
    ),
    truncated: z.boolean(),
  }),
  errorCodes: [...FS_READ_ERRORS, 'ASTER-FS-BINARY', 'ASTER-FS-ENCODING', 'ASTER-FS-TOO-LARGE'],
  timeoutMs: 10_000,
  permission: 'fs.read',
  idempotent: true,
});

export const fsSave = defineIpcChannel({
  name: 'aster.v1.fs.save',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    workspaceId: WorkspaceIdSchema,
    path: RelativePathSchema,
    content: z.string(),
    /** 打开时记录的 sha256；提供时作为外部改动冲突基线 */
    expectedSha256: Sha256Schema.optional(),
    /** 用户确认覆盖后为 true，跳过基线校验 */
    overwrite: z.boolean().optional(),
  }),
  response: z.object({
    path: RelativePathSchema,
    sha256: Sha256Schema,
    sizeBytes: z.number().int().min(0),
    created: z.boolean(),
  }),
  errorCodes: [
    ...IPC_ERRORS,
    'ASTER-FS-CHANGED',
    'ASTER-FS-READ-ONLY',
    'ASTER-FS-DISK-FULL',
    'ASTER-FS-PERMISSION',
    'ASTER-FS-OUTSIDE-WORKSPACE',
    // 目标或父目录不存在（原子写前检查）
    'ASTER-FS-NOT-FOUND',
    // 未知 workspaceId 时宿主适配层返回该码（避免把装配错误伪装成内部错误）
    'ASTER-FS-INVALID-ARGS',
    'ASTER-WORKSPACE-UNTRUSTED',
  ],
  timeoutMs: 15_000,
  permission: 'fs.write',
  idempotent: false,
});

/**
 * v1 边界：只建立/关闭 watcher，**不推送文件变更事件**。
 * 没有 `aster.v1.fs.events` 通道；渲染进程需在需要时重新 `fs.readDir` / `fs.readFile`。
 */
export const fsWatch = defineIpcChannel({
  name: 'aster.v1.fs.watch',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    workspaceId: WorkspaceIdSchema,
    paths: z.array(RelativePathSchema).max(256).optional(),
  }),
  response: z.object({ subscriptionId: z.string().min(1).max(128) }),
  errorCodes: [...FS_READ_ERRORS],
  timeoutMs: 5_000,
  permission: 'fs.read',
  idempotent: false,
});

export const workspaceSetTrust = defineIpcChannel({
  name: 'aster.v1.workspace.setTrust',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    workspaceId: WorkspaceIdSchema,
    // CR 写的是 trusted|untrusted，M1 实现为 trusted|restricted；以实现为准
    trust: z.enum(['trusted', 'restricted']),
  }),
  response: z.object({
    workspaceId: WorkspaceIdSchema,
    trustState: z.enum(['trusted', 'restricted']),
  }),
  errorCodes: [...IPC_ERRORS, 'ASTER-FS-INVALID-ARGS', 'ASTER-WORKSPACE-UNTRUSTED'],
  timeoutMs: 3_000,
  permission: 'workspace.write',
  idempotent: true,
});

/** 用户侧设置只暴露选择与密钥引用，运维字段（baseUrl/provider/model/上下文）不在响应中 */
const UserSettingsSelectionSchema = z.object({
  endpointId: z.string().min(1).max(64).nullable(),
  keyRef: z.string().min(1).max(256).optional(),
});

/**
 * 应用级偏好（K2 设置面板读取/写入）：
 * - `modelId`：当前选择的模型端点（null 表示未选择）；
 * - `permissionTier`：权限档位闭集 `standard`（标准）/ `trusted`（信任）；
 * - `theme`：与 spec/21 §1.9 的 `data-theme` 取值一致（light/dark/auto）。
 */
const AppThemeSchema = z.enum(['light', 'dark', 'auto']);
/**
 * 权限档位闭集（K1 与 K2 约定）：`standard` 标准档、`trusted` 信任档。
 * 不再允许自由字符串，避免前端各自发明取值。
 */
export const PermissionTierSchema = z.enum(['standard', 'trusted']);
export const AppPreferencesSchema = z.object({
  modelId: z.string().min(1).max(128).nullable(),
  permissionTier: PermissionTierSchema,
  theme: AppThemeSchema,
});
export const AppPreferencesPatchSchema = AppPreferencesSchema.partial();
/** 偏好补丁：严格模式，未知字段直接拒绝，防止用户侧夹带运维参数 */
const StrictPreferencesPatchSchema = AppPreferencesSchema.partial().strict();
export type AppPreferences = z.infer<typeof AppPreferencesSchema>;

const SETTINGS_ERRORS = [
  ...IPC_ERRORS,
  'ASTER-SETTINGS-INVALID',
  'ASTER-SETTINGS-STORE',
  // K1：设置端口未注入（K3 合入前），与 UNIMPLEMENTED 区分
  'ASTER-SETTINGS-UNAVAILABLE',
] as const;
const SECRET_ERRORS = ['ASTER-SECRET-UNAVAILABLE', 'ASTER-SECRET-DECRYPT'] as const;

export const settingsGet = defineIpcChannel({
  name: 'aster.v1.settings.get',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    preferences: AppPreferencesSchema,
    ...UserSettingsSelectionSchema.shape,
  }),
  errorCodes: [...SETTINGS_ERRORS, ...SECRET_ERRORS],
  timeoutMs: 10_000,
  permission: 'settings.read',
  idempotent: true,
});

export const settingsSet = defineIpcChannel({
  name: 'aster.v1.settings.set',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    /**
     * 用户侧只允许三类写入：偏好、端点选择、密钥。
     * 严格模式：baseUrl/provider/model/contextWindowLimit 等运维字段一律拒绝。
     */
    input: z
      .object({
        preferences: StrictPreferencesPatchSchema.optional(),
        endpointId: z.string().min(1).max(64).optional(),
        /** 仅开发构建可写，主进程直接进钥匙串，不落库、不入审计 */
        apiKey: z.string().min(1).max(4096).optional(),
      })
      .strict()
      .refine(
        (value) => value.preferences !== undefined || value.endpointId !== undefined,
        '必须提供 preferences 或 endpointId',
      )
      .refine(
        (value) => value.apiKey === undefined || value.endpointId !== undefined,
        '写入密钥必须指定 endpointId',
      ),
  }),
  response: z.object({
    preferences: AppPreferencesSchema,
    ...UserSettingsSelectionSchema.shape,
    changedFields: z.array(z.string().min(1).max(128)),
    auditId: z.string().min(1).max(128),
  }),
  errorCodes: [...SETTINGS_ERRORS, ...SECRET_ERRORS],
  timeoutMs: 15_000,
  permission: 'settings.write',
  idempotent: false,
});

const ContentPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image'),
    artifactRef: z.string().min(1).max(256),
    mime: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal('file_ref'),
    path: z.string().min(1).max(4096),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  }),
]);

const ToolCallSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()),
});

const ChatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.array(ContentPartSchema),
  name: z.string().min(1).max(128).optional(),
  toolCallId: z.string().min(1).max(128).optional(),
  toolCalls: z.array(ToolCallSchema).optional(),
});

/**
 * 模型可见工具清单（spec/57 单一事实源）。
 * name/description/parameters 三件套直接进请求体 `tools`，模型据此产生 tool_call；
 * 风险级与审批语义不在请求体里（属主进程执行侧口径），由 spec/57 全表登记。
 */
const ModelToolSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(2_000),
  parameters: z.record(z.string(), z.unknown()),
});

export const modelChat = defineIpcChannel({
  name: 'aster.v1.model.chat',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    /** 带 sessionId+turnId 时，主进程会把增量通过 agent.events 推给渲染进程 */
    sessionId: z.string().min(1).max(128).optional(),
    turnId: z.string().min(1).max(128).optional(),
    /** 缺省时取 settings.preferences.modelId，再退回内置 DeepSeek */
    modelId: z.string().min(1).max(128).optional(),
    messages: z.array(ChatMessageSchema).min(1),
    /** 回合工具清单；缺省表示本轮不开放工具（纯文本回合） */
    tools: z.array(ModelToolSchema).max(64).optional(),
  }),
  response: z.object({
    text: z.string(),
    finishReason: z.enum(['stop', 'length', 'tool_calls', 'content_filter']),
    usage: z.object({
      promptTokens: z.number().int().min(0),
      completionTokens: z.number().int().min(0),
    }),
    modelId: z.string().min(1).max(128),
    /** 模型本轮产生的工具调用；主进程循环执行并回灌后才继续下一轮 */
    toolCalls: z.array(ToolCallSchema).optional(),
  }),
  /**
   * `ASTER-MODEL-UNAVAILABLE` 仅保留给“网关装配缺失”等异常场景；
   * 无密钥时必须返回 `ASTER-SECRET-UNAVAILABLE`，不得用 UNIMPLEMENTED 伪装。
   */
  errorCodes: [
    ...IPC_ERRORS,
    'ASTER-MODEL-UNAVAILABLE',
    'ASTER-SECRET-UNAVAILABLE',
    'ASTER-MODEL-BAD-REQUEST',
    'ASTER-MODEL-AUTH',
    'ASTER-MODEL-QUOTA',
    'ASTER-MODEL-RATE-LIMIT',
    'ASTER-MODEL-CONTEXT',
    'ASTER-MODEL-SERVER',
    'ASTER-MODEL-NETWORK',
    'ASTER-MODEL-TIMEOUT',
    'ASTER-MODEL-STREAM-STALLED',
    'ASTER-MODEL-CONTENT-FILTER',
    'ASTER-MODEL-CANCELLED',
    'ASTER-MODEL-TOOL-ARGS-INVALID',
    'ASTER-MODEL-STREAM-MALFORMED',
    'ASTER-MODEL-UNKNOWN',
    'ASTER-MODEL-EGRESS-DENIED',
    'ASTER-MODEL-ENDPOINT-UNKNOWN',
    'ASTER-MODEL-CASSETTE-MISS',
    'ASTER-DEP-CREDENTIAL-MISSING',
  ],
  /** 交给网关自身的 30s 首字节 / 60s 空闲计时器治理，避免路由层提前截断长回答 */
  timeoutMs: 300_000,
  permission: 'model.invoke',
  idempotent: false,
});

/** 可用模型列表：来自设置记录并叠加内置 DeepSeek 默认项，不再返回 UNAVAILABLE。 */
export const modelList = defineIpcChannel({
  name: 'aster.v1.model.list',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    models: z.array(
      z.object({
        id: z.string().min(1).max(128),
        displayName: z.string().min(1).max(128),
        provider: z.enum(['deepseek', 'openai-compatible']),
        isDefault: z.boolean(),
        /** 只读能力值：模型与上下文窗口，来自授权端点清单 */
        model: z.string().min(1).max(128),
        contextWindowLimit: z.number().int().positive().optional(),
        /** 来源：预置（部署下发）或用户自定义；老客户端可缺省 */
        source: z.enum(['preset', 'user']).optional(),
        /** 密钥状态：自定义模型才有意义；预置端点的密钥由部署管理 */
        keyState: z.enum(['none', 'set']).optional(),
        /** 自定义模型的地址与“完整 URL”开关：编辑表单需要回显；预置端点不下发 */
        baseUrl: z.string().min(1).max(2048).optional(),
        fullUrl: z.boolean().optional(),
      }),
    ),
  }),
  errorCodes: [...IPC_ERRORS, 'ASTER-MODEL-UNAVAILABLE'],
  timeoutMs: 3_000,
  permission: 'model.read',
  idempotent: true,
});

/**
 * 自定义模型（BYO）保存：create / update 一条用户端点记录。
 * 与 `settings.set` 分离——写端点与写偏好是两类语义，错误码与测试边界不同。
 * `verify: true` 表示先发一次真实请求，成功后才落盘（失败不写文件、不写密钥、不写审计）。
 */
const UserModelSummarySchema = z.object({
  id: z.string().min(1).max(64),
  displayName: z.string().min(1).max(128),
  provider: z.literal('openai-compatible'),
  model: z.string().min(1).max(128),
  isDefault: z.boolean(),
  contextWindowLimit: z.number().int().positive().optional(),
  source: z.literal('user'),
  keyState: z.enum(['none', 'set']),
});

/** verify 走同一条网关链路，失败码与 `model.chat` 同域，避免设置页另造一套文案 */
const MODEL_VERIFY_ERRORS = [
  'ASTER-MODEL-BAD-REQUEST',
  'ASTER-MODEL-AUTH',
  'ASTER-MODEL-QUOTA',
  'ASTER-MODEL-RATE-LIMIT',
  'ASTER-MODEL-CONTEXT',
  'ASTER-MODEL-SERVER',
  'ASTER-MODEL-NETWORK',
  'ASTER-MODEL-TIMEOUT',
  'ASTER-MODEL-EGRESS-DENIED',
  'ASTER-MODEL-UNKNOWN',
] as const;

export const modelSave = defineIpcChannel({
  name: 'aster.v1.model.save',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    input: z
      .object({
        mode: z.enum(['create', 'update']),
        /** update 必填且只接受 `user-` 前缀；create 由主进程生成，禁止传入 */
        endpointId: z.string().min(1).max(64).optional(),
        /** 展示名：≤64，空串回落 model */
        label: z.string().max(64),
        /** V1 仅 OpenAI Chat Completions 兼容协议 */
        provider: z.literal('openai-compatible'),
        baseUrl: z.string().min(1).max(2048),
        /** true=按完整地址请求；false=追加 `/chat/completions` */
        fullUrl: z.boolean().optional(),
        model: z.string().min(1).max(128),
        /** 可缺省（先建后填）；提供则写入 SecretStore，明文不进响应 */
        apiKey: z.string().min(8).max(4096).optional(),
        contextWindowLimit: z.number().int().min(1024).max(1_048_576).optional(),
        maxOutputTokens: z.number().int().min(1).max(1_048_576).optional(),
        verify: z.boolean().optional(),
      })
      .strict()
      .refine(
        (value) => (value.mode === 'update' ? value.endpointId !== undefined : true),
        'update 必须提供 endpointId',
      )
      .refine(
        (value) => (value.mode === 'create' ? value.endpointId === undefined : true),
        'create 不接受 endpointId（由主进程生成）',
      )
      .refine(
        (value) =>
          value.maxOutputTokens === undefined ||
          value.contextWindowLimit === undefined ||
          value.maxOutputTokens <= value.contextWindowLimit / 2,
        '输出上限不得超过上下文窗口的一半',
      ),
  }),
  response: z.object({
    model: UserModelSummarySchema,
    verified: z.boolean(),
    changedFields: z.array(z.string().min(1).max(128)),
    auditId: z.string().min(1).max(128),
  }),
  errorCodes: [
    ...SETTINGS_ERRORS,
    ...SECRET_ERRORS,
    ...MODEL_VERIFY_ERRORS,
    'ASTER-SETTINGS-CUSTOM-DISABLED',
    'ASTER-SETTINGS-ENDPOINT-NOT-USER',
    'ASTER-SETTINGS-HOST-NOT-ALLOWED',
    'ASTER-SETTINGS-CUSTOM-LIMIT',
  ],
  /** verify 会等待一次真实网络往返，超时上限需大于网关首字节计时器 */
  timeoutMs: 20_000,
  permission: 'settings.write',
  idempotent: false,
});

/**
 * 自定义模型删除：返回删除结果与回落端点。
 * 回落在主进程计算并持久化，渲染层直接展示响应，避免两处实现同一套顺序。
 */
export const modelRemove = defineIpcChannel({
  name: 'aster.v1.model.remove',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    input: z.object({ endpointId: z.string().min(1).max(64) }).strict(),
  }),
  response: z.object({
    removedId: z.string().min(1).max(64),
    secretDeleted: z.boolean(),
    selected: z.object({
      endpointId: z.string().min(1).max(64).nullable(),
      changed: z.boolean(),
      reason: z.enum(['was-not-selected', 'fallback-preset', 'fallback-user', 'none-left']),
    }),
    auditId: z.string().min(1).max(128),
  }),
  errorCodes: [
    ...SETTINGS_ERRORS,
    ...SECRET_ERRORS,
    'ASTER-SETTINGS-CUSTOM-DISABLED',
    'ASTER-SETTINGS-ENDPOINT-NOT-USER',
  ],
  timeoutMs: 5_000,
  permission: 'settings.write',
  idempotent: false,
});

/**
 * `fs.events` 是主进程 → 渲染层的推送通道（单向），不是 invoke 通道；
 * 订阅/解绑走 `fs.subscribeEvents` / `fs.unsubscribeEvents`。
 * 推送批次上限 200 条，超出以 truncated=true 标记，避免大目录抖动打爆 IPC。
 */
export const FS_EVENTS_CHANNEL = 'aster.v1.fs.events';

export const FsWatchEventTypeSchema = z.enum(['add', 'change', 'unlink', 'rename']);

export const FsEventsPayloadSchema = z.object({
  subscriptionId: z.string().min(1).max(128),
  workspaceId: WorkspaceIdSchema,
  events: z
    .array(
      z.object({
        type: FsWatchEventTypeSchema,
        path: RelativePathSchema,
      }),
    )
    .max(200),
  truncated: z.boolean(),
});

export type FsEventsPayload = z.infer<typeof FsEventsPayloadSchema>;

export const fsSubscribeEvents = defineIpcChannel({
  name: 'aster.v1.fs.subscribeEvents',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    workspaceId: WorkspaceIdSchema,
  }),
  response: z.object({ subscriptionId: z.string().min(1).max(128) }),
  errorCodes: [...FS_READ_ERRORS, 'ASTER-FS-INVALID-ARGS'],
  timeoutMs: 3_000,
  permission: 'fs.read',
  idempotent: false,
});

export const fsUnsubscribeEvents = defineIpcChannel({
  name: 'aster.v1.fs.unsubscribeEvents',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    subscriptionId: z.string().min(1).max(128),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: [...IPC_ERRORS, 'ASTER-FS-INVALID-ARGS'],
  timeoutMs: 3_000,
  permission: 'fs.read',
  idempotent: true,
});

export const fsUnwatch = defineIpcChannel({
  name: 'aster.v1.fs.unwatch',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    subscriptionId: z.string().min(1).max(128),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: [...IPC_ERRORS, 'ASTER-FS-INVALID-ARGS'],
  timeoutMs: 2_000,
  permission: 'fs.read',
  idempotent: true,
});

export type WorkspaceSetTrustResult = z.infer<typeof workspaceSetTrust.response>;
export type WorkspacePickFolderResult = z.infer<typeof workspacePickFolder.response>;
export type ModelListResult = z.infer<typeof modelList.response>;
export type ModelSummary = ModelListResult['models'][number];
/** 自定义模型（BYO）的保存/删除结果与入参 */
export type UserModelSummary = z.infer<typeof UserModelSummarySchema>;
export type ModelSaveInput = z.infer<typeof modelSave.request>['input'];
export type ModelSaveResult = z.infer<typeof modelSave.response>;
export type ModelRemoveInput = z.infer<typeof modelRemove.request>['input'];
export type ModelRemoveResult = z.infer<typeof modelRemove.response>;

export type WorkspaceOpenResult = z.infer<typeof workspaceOpen.response>;
export type WorkspaceCreateResult = z.infer<typeof workspaceCreate.response>;
export type RecentProjectsResult = z.infer<typeof workspaceListRecent.response>;
export type DirectoryPageResult = z.infer<typeof fsReadDir.response>;
export type OpenedTextFileResult = z.infer<typeof fsReadFile.response>;
export type SavedTextFileResult = z.infer<typeof fsSave.response>;
export type WatchSubscriptionResult = z.infer<typeof fsWatch.response>;
export type FsSubscribeEventsResult = z.infer<typeof fsSubscribeEvents.response>;
export type SettingsSnapshot = z.infer<typeof settingsGet.response>;
/** 名称沿用 K1 权威定义（类型名保留 Save，通道名已是 settings.set），避免合体时同名类型冲突 */
export type SettingsSaveResult = z.infer<typeof settingsSet.response>;
export type SettingsSetInput = z.infer<typeof settingsSet.request>['input'];
export type ModelChatResult = z.infer<typeof modelChat.response>;
