/**
 * 内置浏览器预览通道（P7 二期，spec/56）。
 *
 * 三条 Agent 面通道（navigate / screenshot / console）由 agent-runtime 的浏览器工具
 * 与渲染层共同使用；第四条 `openArtifact` 是「任务视图可点开产物」的必需动作，
 * 打开动作必须在主进程内解析归属，渲染层不持有绝对路径。
 *
 * 地址白名单与 guest 参数由主进程 `preview-policy` 复用一期判定，这里不重复定义规则。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';
import { PreviewArtifactSchema } from './task-view.js';

/** 预览面板的归属键：会话即任务（taskId === sessionId，见 session-host） */
const PreviewSessionSchema = z.string().min(1).max(128);

export const previewNavigate = defineIpcChannel({
  name: 'aster.v1.preview.navigate',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    sessionId: PreviewSessionSchema,
    /** 原始输入或绝对地址；主进程用 `normalizePreviewUrl` 做唯一权威判定 */
    url: z.string().min(1).max(2_048),
  }),
  response: z.object({ url: z.string().min(1) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-PREVIEW-NO-PANEL',
    'ASTER-PREVIEW-URL-REJECTED',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 10_000,
  permission: 'preview.write',
  idempotent: false,
});

export const previewScreenshot = defineIpcChannel({
  name: 'aster.v1.preview.screenshot',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    sessionId: PreviewSessionSchema,
  }),
  response: PreviewArtifactSchema.extend({
    /** 落盘绝对路径：仅用于诊断与复算 sha256，渲染层的点开动作仍走 openArtifact */
    path: z.string().min(1),
  }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-PREVIEW-NO-PANEL',
    'ASTER-PREVIEW-CAPTURE-FAILED',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 15_000,
  permission: 'preview.read',
  idempotent: false,
});

/** 控制台级别：Electron 只给出 info/warning/error/debug，原样保留并允许 unknown */
export const PreviewConsoleLevelSchema = z.enum(['debug', 'info', 'warning', 'error']);

export const previewConsole = defineIpcChannel({
  name: 'aster.v1.preview.console',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    sessionId: PreviewSessionSchema,
    /** 只取最近 N 条；上限由主进程按容量再次收敛，渲染层不能放大缓冲 */
    limit: z.number().int().min(1).max(200).optional(),
  }),
  response: z.object({
    entries: z.array(
      z.object({
        seq: z.number().int().min(1),
        level: PreviewConsoleLevelSchema,
        text: z.string(),
        at: z.number().int().min(0),
      }),
    ),
    /** 超容量时截断（只保留最近条目）并显式标注 */
    truncated: z.boolean(),
    /** 被丢弃的条目数（含容量淘汰与单条超长裁剪） */
    dropped: z.number().int().min(0),
  }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-PREVIEW-NO-PANEL',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 5_000,
  permission: 'preview.read',
  idempotent: true,
});

export const previewOpenArtifact = defineIpcChannel({
  name: 'aster.v1.preview.openArtifact',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    sessionId: PreviewSessionSchema,
    /** 只接受任务视图里的 artifactId；主进程按会话产物根解析并校验归属 */
    artifactId: z.string().min(1).max(128),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-IPC-DENIED',
    'ASTER-FS-NOT-FOUND',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 5_000,
  permission: 'preview.read',
  idempotent: true,
});

export type PreviewNavigateRequest = z.infer<typeof previewNavigate.request>;
export type PreviewScreenshotRequest = z.infer<typeof previewScreenshot.request>;
export type PreviewConsoleRequest = z.infer<typeof previewConsole.request>;
export type PreviewConsoleLevel = z.infer<typeof PreviewConsoleLevelSchema>;
