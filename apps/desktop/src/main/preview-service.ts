/**
 * 预览服务（P7 二期，spec/56）：把 guest 登记、地址白名单、截图落盘与产物归属
 * 收在一处，IPC handler 与 agent 工具都只调用这一份实现。
 *
 * 三条硬约束：
 * 1. 地址判定复用 `preview-policy.normalizePreviewUrl`，此处不复制规则；
 * 2. 没有对应 sessionId 的 guest 时必须失败（ASTER-PREVIEW-NO-PANEL），不静默成功；
 * 3. 截图先写盘、回读取 sha256，再把产物投影追加进该会话 TaskView。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, type TaskView } from '@aster/contracts';
import type { NativeImage } from 'electron';
import type { PreviewArtifactFile, PreviewArtifactStore } from './preview-artifacts.js';
import type { PreviewConsoleRead } from './preview-console.js';
import type { PreviewGuestRegistry } from './preview-guest.js';
import { normalizePreviewUrl } from './preview-policy.js';

/** 任务视图里最多保留的产物条数，避免长会话把 json 撑爆 */
const MAX_ARTIFACTS_PER_TASK = 20;

export interface PreviewTaskStore {
  readTask(taskId: string): Promise<{ readonly view: TaskView; readonly turnId: string } | null>;
  writeTask(record: {
    readonly view: TaskView;
    readonly sessionId: string;
    readonly turnId: string;
  }): Promise<void>;
}

export interface PreviewServiceDeps {
  readonly guests: PreviewGuestRegistry;
  readonly artifacts: PreviewArtifactStore;
  readonly tasks: PreviewTaskStore;
  /** 打开产物：返回空串表示成功，其余为系统错误描述 */
  readonly openPath: (path: string) => Promise<string>;
  readonly logger?: { info(message: string, fields?: Readonly<Record<string, unknown>>): void };
  readonly now?: () => number;
}

export interface PreviewNavigateInput {
  readonly traceId: string;
  readonly sessionId: string;
  readonly url: string;
}

export interface PreviewScreenshotInput {
  readonly traceId: string;
  readonly sessionId: string;
}

export interface PreviewConsoleInput {
  readonly traceId: string;
  readonly sessionId: string;
  readonly limit?: number;
}

export interface PreviewOpenArtifactInput {
  readonly traceId: string;
  readonly sessionId: string;
  readonly artifactId: string;
}

export interface PreviewService {
  navigate(input: PreviewNavigateInput): Promise<{ url: string }>;
  screenshot(input: PreviewScreenshotInput): Promise<PreviewArtifactFile>;
  readConsole(input: PreviewConsoleInput): Promise<PreviewConsoleRead>;
  openArtifact(input: PreviewOpenArtifactInput): Promise<{ ok: true }>;
}

export function createPreviewService(deps: PreviewServiceDeps): PreviewService {
  const now = deps.now ?? Date.now;

  const requireGuest = (sessionId: string, traceId: string) => {
    const guest = deps.guests.resolve(sessionId);
    if (guest === null) {
      throw createAppError('ASTER-PREVIEW-NO-PANEL', traceId, { sessionId });
    }
    return guest;
  };

  return {
    async navigate({ traceId, sessionId, url }) {
      const guest = requireGuest(sessionId, traceId);
      const normalized = normalizePreviewUrl(url);
      if (!normalized.ok) {
        throw createAppError('ASTER-PREVIEW-URL-REJECTED', traceId, {
          reason: normalized.reason,
        });
      }
      try {
        // loadURL 在页面 load 完成时 resolve；导航失败必须显式失败，不能返回“已打开”
        await guest.loadURL(normalized.url);
      } catch (error: unknown) {
        // 同地址重载/被后续导航抢占时 Electron 报 ERR_ABORTED：此时页面已就位，按成功处理
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('ERR_ABORTED') && guest.getURL() === normalized.url) {
          deps.logger?.info('preview.navigate_superseded', { url: safeHost(normalized.url) });
          return { url: normalized.url };
        }
        deps.logger?.info('preview.navigate_failed', { reason: message });
        throw createAppError('ASTER-INTERNAL', traceId, { stage: 'navigate' });
      }
      deps.logger?.info('preview.navigate', { url: safeHost(normalized.url) });
      return { url: normalized.url };
    },

    async screenshot({ traceId, sessionId }) {
      const guest = requireGuest(sessionId, traceId);
      let image: NativeImage;
      try {
        image = await guest.capturePage();
      } catch (error: unknown) {
        deps.logger?.info('preview.capture_failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
        throw createAppError('ASTER-PREVIEW-CAPTURE-FAILED', traceId, { stage: 'capture' });
      }
      if (image.isEmpty()) {
        throw createAppError('ASTER-PREVIEW-CAPTURE-FAILED', traceId, { stage: 'empty' });
      }
      const { width, height } = image.getSize();
      const png = image.toPNG();
      let artifact: PreviewArtifactFile;
      try {
        artifact = await deps.artifacts.capture({ sessionId, png, width, height });
      } catch (error: unknown) {
        deps.logger?.info('preview.artifact_write_failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
        throw createAppError('ASTER-PREVIEW-CAPTURE-FAILED', traceId, { stage: 'write' });
      }
      await appendArtifactToTask(deps, sessionId, artifact, now());
      deps.logger?.info('preview.screenshot', {
        artifactId: artifact.artifactId,
        bytes: artifact.bytes,
        sha256: artifact.sha256,
      });
      return artifact;
    },

    async readConsole({ traceId, sessionId, limit }) {
      requireGuest(sessionId, traceId);
      const result = deps.guests.readConsole(sessionId, limit);
      if (result === null) {
        throw createAppError('ASTER-PREVIEW-NO-PANEL', traceId, { sessionId });
      }
      return result;
    },

    async openArtifact({ traceId, sessionId, artifactId }) {
      const resolved = await deps.artifacts.resolve(sessionId, artifactId);
      if (resolved === null) {
        throw createAppError('ASTER-FS-NOT-FOUND', traceId, { artifactId });
      }
      const failed = await deps.openPath(resolved);
      if (failed !== '') {
        deps.logger?.info('preview.open_artifact_failed', { reason: failed });
        throw createAppError('ASTER-INTERNAL', traceId, { stage: 'open' });
      }
      return { ok: true } as const;
    },
  };
}

/** 产物投影追加进任务视图；任务不存在时文件仍在磁盘，只是不出现入口 */
async function appendArtifactToTask(
  deps: PreviewServiceDeps,
  sessionId: string,
  artifact: PreviewArtifactFile,
  at: number,
): Promise<void> {
  const record = await deps.tasks.readTask(sessionId).catch(() => null);
  if (record === null) return;
  const next: TaskView = {
    ...record.view,
    updatedAt: at,
    artifacts: [...record.view.artifacts, artifact].slice(-MAX_ARTIFACTS_PER_TASK),
  };
  await deps.tasks
    .writeTask({ sessionId, turnId: record.turnId, view: next })
    .catch((error: unknown) => {
    deps.logger?.info('preview.artifact_project_failed', {
      reason: error instanceof Error ? error.message : String(error),
    });
  });
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}
