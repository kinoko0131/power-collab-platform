/**
 * 客户端更新通道与推送事件契约（spec/29 §11）。
 *
 * 四个通道：check / status / download / install；
 * 五个推送事件：available / progress / downloaded / failed / restart-required。
 * 状态字段必须如实暴露 installMode，渲染进程不得自行推断"能否静默安装"。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

/** 更新通道（闭集）；hotfix 仅企业内网启用 */
export const UpdateChannelSchema = z.enum(['stable', 'beta', 'hotfix']);
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>;

/** 安装模式（闭集）：未签名包只能交给用户安装，禁止原地替换 */
export const UpdateInstallModeSchema = z.enum([
  'signed-managed',
  'unsigned-handoff',
  'managed',
  'unverified',
]);
export type UpdateInstallMode = z.infer<typeof UpdateInstallModeSchema>;

/** 更新状态机（闭集）；UI 只按该值渲染，不定义第二套状态 */
export const UpdateStateSchema = z.enum([
  'idle',
  'checking',
  'up-to-date',
  'available',
  'required',
  'downloading',
  'downloaded',
  'installing',
  'restart-required',
  'failed',
  'managed',
]);
export type UpdateState = z.infer<typeof UpdateStateSchema>;

/** 可用于展示的更新摘要，全部来自已验签清单 */
export const UpdateInfoSchema = z.object({
  version: z.string().min(1).max(64),
  build: z.number().int().min(0),
  notes: z.string().max(2000),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sequence: z.number().int().min(0),
  rolloutPercent: z.number().int().min(0).max(100),
  minimumVersion: z.string().min(1).max(64),
  /** 清单声明的制品名；下载 URL 只使用该字段，禁止客户端拼接 */
  artifactName: z.string().min(1).max(128),
  /** 清单携带经签名的回滚指令（显式降级） */
  rollbackTo: z.string().min(1).max(64).nullable(),
});
export type UpdateInfo = z.infer<typeof UpdateInfoSchema>;

export const UpdateStatusSchema = z.object({
  state: UpdateStateSchema,
  currentVersion: z.string().min(1).max(64),
  currentBuild: z.number().int().min(0),
  channel: UpdateChannelSchema,
  installMode: UpdateInstallModeSchema,
  /** installMode 的可读原因，例如只读安装目录 / 未签名 / MDM 管理 */
  installModeReason: z.string().min(1).max(200),
  /** 强制更新：minimumVersion 高于当前版本 */
  required: z.boolean(),
  update: UpdateInfoSchema.nullable(),
  progress: z
    .object({
      receivedBytes: z.number().int().min(0),
      totalBytes: z.number().int().min(0),
      percent: z.number().min(0).max(100),
    })
    .nullable(),
  lastCheckedAt: z.number().int().min(0).nullable(),
  lastError: z
    .object({
      code: z.string().min(1).max(64),
      message: z.string().min(1).max(500),
    })
    .nullable(),
  /** 连续启动失败后提示回滚到上一版本 */
  rollbackAvailable: z.boolean(),
  /** 设备处于 MDM/企业策略管理，只检查不下载 */
  managed: z.boolean(),
  /** 有可用更新但因工作态繁忙暂不提示 */
  pendingPrompt: z.boolean(),
  /** 上次更新后密钥可用性自检结果；null 表示尚未执行 */
  secretCheckOk: z.boolean().nullable(),
});
export type UpdateStatus = z.infer<typeof UpdateStatusSchema>;

export const UpdateCheckRequestSchema = z.object({
  traceId: TraceIdSchema,
  /** 用户手动点击；自动检查为 false */
  manual: z.boolean().optional(),
});

export const UpdateStatusRequestSchema = z.object({ traceId: TraceIdSchema });
export const UpdateDownloadRequestSchema = z.object({ traceId: TraceIdSchema });

export const UpdateInstallRequestSchema = z.object({
  traceId: TraceIdSchema,
  /** 用户已确认未保存变更；缺失时不得重启 */
  confirmQuit: z.boolean().optional(),
});

export const UpdateInstallResultSchema = z.object({
  status: UpdateStatusSchema,
  action: z.enum(['none', 'replace', 'handoff', 'blocked']),
  /** handoff 模式下交给用户的包路径；replace 模式为源包路径 */
  packagePath: z.string().min(1).max(4096).nullable(),
  targetPath: z.string().min(1).max(4096).nullable(),
});
export type UpdateInstallResult = z.infer<typeof UpdateInstallResultSchema>;

export const UpdateActionResultSchema = z.object({
  status: UpdateStatusSchema,
});

const UPDATE_ERROR_CODES = [
  'ASTER-UPD-NETWORK',
  'ASTER-UPD-CHANNEL-MISMATCH',
  'ASTER-UPD-MANIFEST-STALE',
  'ASTER-UPD-SIGNATURE-INVALID',
  'ASTER-UPD-INTEGRITY',
  'ASTER-UPD-DOWNGRADE-BLOCKED',
  'ASTER-UPD-KEY-UNKNOWN',
  'ASTER-UPD-DISK-FULL',
  'ASTER-UPD-BUSY',
  'ASTER-UPD-NOT-READY',
  'ASTER-UPD-INSTALL-READONLY',
  'ASTER-UPD-INSTALL-DENIED',
  'ASTER-UPD-INSTALL-FAILED',
  'ASTER-UPD-REVOKED',
  'ASTER-UPD-SECRET-CHECK',
  'ASTER-UPD-INTERNAL',
] as const;

export const updateCheck = defineIpcChannel({
  name: 'aster.v1.update.check',
  version: 1,
  request: UpdateCheckRequestSchema,
  response: UpdateStatusSchema,
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', ...UPDATE_ERROR_CODES],
  timeoutMs: 15_000,
  permission: 'update.read',
  idempotent: true,
});

export const updateStatus = defineIpcChannel({
  name: 'aster.v1.update.status',
  version: 1,
  request: UpdateStatusRequestSchema,
  response: UpdateStatusSchema,
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-UPD-INTERNAL'],
  timeoutMs: 2_000,
  permission: 'update.read',
  idempotent: true,
});

export const updateDownload = defineIpcChannel({
  name: 'aster.v1.update.download',
  version: 1,
  request: UpdateDownloadRequestSchema,
  response: UpdateActionResultSchema,
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', ...UPDATE_ERROR_CODES],
  timeoutMs: 300_000,
  permission: 'update.write',
  idempotent: false,
});

export const updateInstall = defineIpcChannel({
  name: 'aster.v1.update.install',
  version: 1,
  request: UpdateInstallRequestSchema,
  response: UpdateInstallResultSchema,
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', ...UPDATE_ERROR_CODES],
  timeoutMs: 60_000,
  permission: 'update.write',
  idempotent: false,
});

export type UpdateCheckRequest = z.infer<typeof updateCheck.request>;
export type UpdateInstallRequest = z.infer<typeof updateInstall.request>;
export type UpdateActionResult = z.infer<typeof UpdateActionResultSchema>;

/** 推送事件名闭集；preload 只允许订阅这五个 */
export const UPDATE_EVENT_NAMES = [
  'update.available',
  'update.progress',
  'update.downloaded',
  'update.failed',
  'update.restart-required',
] as const;
export type UpdateEventName = (typeof UPDATE_EVENT_NAMES)[number];

export const UpdateEventSchema = z.discriminatedUnion('name', [
  z.object({
    name: z.literal('update.available'),
    version: z.string().min(1).max(64),
    build: z.number().int().min(0),
    notes: z.string().max(2000),
    required: z.boolean(),
  }),
  z.object({
    name: z.literal('update.progress'),
    version: z.string().min(1).max(64),
    receivedBytes: z.number().int().min(0),
    totalBytes: z.number().int().min(0),
    percent: z.number().min(0).max(100),
  }),
  z.object({
    name: z.literal('update.downloaded'),
    version: z.string().min(1).max(64),
    installMode: UpdateInstallModeSchema,
    packagePath: z.string().max(4096).nullable(),
  }),
  z.object({
    name: z.literal('update.failed'),
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(500),
    retryable: z.boolean(),
  }),
  z.object({
    name: z.literal('update.restart-required'),
    version: z.string().min(1).max(64),
    installMode: UpdateInstallModeSchema,
  }),
]);
export type UpdateEvent = z.infer<typeof UpdateEventSchema>;

/** 渲染进程侧事件订阅接口；unsubscribe 必须幂等 */
export interface UpdateEventBridge {
  onEvent(listener: (event: UpdateEvent) => void): () => void;
}
