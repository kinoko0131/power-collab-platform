/**
 * 预览服务（P7 二期，spec/56）：把 guest 登记、地址白名单、出网白名单、截图落盘与产物归属
 * 收在一处，IPC handler 与 agent 工具都只调用这一份实现。
 *
 * 四条硬约束：
 * 1. 地址判定复用 `preview-policy.normalizePreviewUrl`，此处不复制规则；
 * 2. 主机判定复用 `preview-policy.checkPreviewEgress`：`loadURL` 之前必须命中出网白名单，
 *    未命中即拒绝并落审计行，未授权主机的实际请求数必须为 0（不可妥协项 #1，B-2）；
 * 3. 没有对应 sessionId 的 guest 时必须失败（ASTER-PREVIEW-NO-PANEL），不静默成功；
 * 4. 截图先写盘、回读取 sha256，再把产物投影追加进该会话 TaskView。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, type TaskView } from '@aster/contracts';
import type { NativeImage, WebContents } from 'electron';
import type { PreviewArtifactFile, PreviewArtifactStore } from './preview-artifacts.js';
import type { PreviewConsoleRead } from './preview-console.js';
import type { PreviewGuestRegistry } from './preview-guest.js';
import { blockedResolvedAddressClass, type BlockedAddressClass } from './preview-ip-guard.js';
import {
  attachPreviewEgressLock,
  checkPreviewEgress,
  checkPreviewRequestEgress,
  normalizePreviewUrl,
  previewEgressPolicyFromEnv,
  requiresResolvedAddressCheck,
  type PreviewEgressPolicy,
  type PreviewGuestLike,
} from './preview-policy.js';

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
  /** warn 用于出网拒绝的审计行，级别与 `preview.attach_denied` 一致 */
  readonly logger?: {
    info(message: string, fields?: Readonly<Record<string, unknown>>): void;
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
  readonly now?: () => number;
  /**
   * 出网主机白名单：缺省取 `ASTER_MODEL_ALLOWED_HOSTS`（与模型网关同一份清单）。
   * 缺配置即空集，除回环外一律拒绝——不允许「没配置=全放行」。
   */
  readonly egress?: PreviewEgressPolicy;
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
  const egress = deps.egress ?? previewEgressPolicyFromEnv();
  // 同一个 guest 只挂一次出网锁：重复 navigate 不应叠加监听器（否则会重复 preventDefault）
  const egressLocked = new WeakSet<WebContents>();

  const requireGuest = (sessionId: string, traceId: string) => {
    const guest = deps.guests.resolve(sessionId);
    if (guest === null) {
      throw createAppError('ASTER-PREVIEW-NO-PANEL', traceId, { sessionId });
    }
    return guest;
  };

  /**
   * 把主机白名单挂到 guest 的后续导航上。
   * 必须在 `loadURL` 之前完成：重定向发生在加载过程中，事后补挂等于放行首跳后的越界。
   */
  const lockGuestEgress = (guest: WebContents): void => {
    if (egressLocked.has(guest)) return;
    egressLocked.add(guest);
    attachPreviewEgressLock(guest as unknown as PreviewGuestLike, egress);
  };

  /** 出网拒绝：先落审计行再抛错，保证「被拦下的请求」在证据里也是可见的 */
  const denyEgress = (traceId: string, host: string, reason: string): never => {
    deps.logger?.warn('preview.egress_denied', { reason, host });
    throw createAppError('ASTER-PREVIEW-URL-REJECTED', traceId, { reason });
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
      // 协议合法不等于可以出网：未命中白名单的主机必须在 loadURL 之前拒绝（B-2）
      const allowed = checkPreviewEgress(normalized.url, egress);
      if (!allowed.ok) {
        denyEgress(traceId, allowed.host, allowed.reason);
      }
      lockGuestEgress(guest);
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

/**
 * 预览分区（`aster-preview`）的 `webRequest` 最小面：
 * 只声明用到的成员，运行期由 Electron 的真实 Session 结构相容提供，测试可注入替身。
 */
export interface PreviewRequestGateSession {
  webRequest: {
    onBeforeRequest(
      filter: { urls: readonly string[] },
      listener: (
        details: { url: string },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
  };
  /**
   * Electron ≥26 的 `Session.resolveHost`：解析后 IP 复核在本层唯一可用的入口——
   * `OnBeforeRequestListenerDetails` 不含 IP 字段，请求过滤器拿不到真实连接地址。
   * 声明为可选方法（而非必填），使无该能力的替身与旧会话仍可结构相容。
   */
  resolveHost?(host: string): Promise<{ readonly endpoints: readonly { address: string }[] }>;
}

export interface PreviewRequestGateDeps {
  readonly session: PreviewRequestGateSession;
  /** 与 `navigate` 同一份主机清单：不允许出现「IPC 走 A 清单、请求走 B 清单」 */
  readonly policy: PreviewEgressPolicy;
  readonly logger?: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
}

/**
 * 请求闸门的过滤器协议面（N-1）。
 *
 * 为什么不能只注册 http/https 两类通配模式：页面内 `new WebSocket('wss://未列主机')` 的
 * 握手 URL 协议是 `wss:`，不匹配这两类模式，监听器根本不会被调用——请求因此不经任何判定
 * 直接出网（复验证据 `wss matches filter pattern? false`）。
 * 这里按「guest 能发出的线级协议」显式枚举，而不额外加全协议通配模式：
 * 同一注册里模式重叠时 Electron 是否按模式各派发一次（导致重复 callback 与重复审计行）
 * 无法在本层验证，故宁可用可核对的显式清单；任何未预期的协议仍由判定函数兜底拒绝。
 */
export const PREVIEW_REQUEST_GATE_URL_FILTERS: readonly string[] = [
  'http://*/*',
  'https://*/*',
  'ws://*/*',
  'wss://*/*',
];

/**
 * 预览首屏、子资源与 WebSocket 握手的出网闸门。
 *
 * 为什么必须在请求层再挡一次：`shouldAttachPreview` 只判协议，`will-navigate` 锁只覆盖
 * 文档导航；渲染层 `<webview src>` 的**首次加载**与页面自行抓取的**子资源/长连接**都不在
 * 这两道之内（安全审查 H-2/B-2 残留 + 复验 N-1）。判定一律复用 `checkPreviewRequestEgress`
 * 与同一份主机清单，不在此处复制规则；决策全部留在主进程，渲染层只负责传 URL，
 * 拿不到任何宿主能力（AGENTS.md §7.5）。
 *
 * 必须在任何 `<webview>` 创建之前挂载，否则首跳已经发出请求。
 */
export function armPreviewRequestEgressGate(deps: PreviewRequestGateDeps): void {
  const deny = (host: string, reason: string): void => {
    // 审计事件名与 `navigate` 保持一致，便于按「被拦住的出网」聚合
    deps.logger?.warn('preview.egress_denied', { reason, host });
  };
  // 能力探测只在挂载时做一次：会话没有 resolveHost 时闸门退回字符串判定（残余风险见复验报告）
  const resolveHost =
    typeof deps.session.resolveHost === 'function'
      ? deps.session.resolveHost.bind(deps.session)
      : undefined;

  deps.session.webRequest.onBeforeRequest(
    { urls: PREVIEW_REQUEST_GATE_URL_FILTERS },
    (details, callback) => {
      const allowed = checkPreviewRequestEgress(details.url, deps.policy);
      if (!allowed.ok) {
        deny(allowed.host, allowed.reason);
        callback({ cancel: true });
        return;
      }
      // 字面 IP 与精确回环条目没有 DNS 重绑窗口，复核它们只会拖慢本地预览
      if (resolveHost === undefined || !requiresResolvedAddressCheck(allowed.host)) {
        callback({});
        return;
      }
      // 清单命中的命名主机：放行前解析一次地址并复核危险段（N-2 的可用最强形态）
      void resolveHost(allowed.host)
        .then((resolved) => {
          const blocked = firstBlockedResolvedAddress(resolved.endpoints);
          if (blocked === null) {
            callback({});
            return;
          }
          deny(allowed.host, 'resolved-address-blocked');
          callback({ cancel: true });
        })
        .catch(() => {
          // 解析失败按拒绝处理：此时真实连接同样无法建立，放行只会把判定权交给运气
          deny(allowed.host, 'dns-unavailable');
          callback({ cancel: true });
        });
    },
  );
}

/** 解析结果中第一个必须拒绝的地址类别；全部安全时返回 null */
function firstBlockedResolvedAddress(
  endpoints: readonly { address: string }[],
): BlockedAddressClass | null {
  for (const endpoint of endpoints) {
    const blocked = blockedResolvedAddressClass(endpoint.address);
    if (blocked !== null) return blocked;
  }
  return null;
}
