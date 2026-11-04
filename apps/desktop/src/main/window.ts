/**
 * 主窗口创建与渲染层隔离。
 *
 * 这里集中声明 webPreferences 的硬性安全选项，并在窗口上注册导航、
 * 弹窗与 webview 拦截，确保渲染进程只能停留在应用自身的本地页面。
 *
 * 作者：Sam（@sam）
 */
import { BrowserWindow } from 'electron';
import { isTrustedSourceUrl } from './ipc/guard.js';
import type { Logger } from './lifecycle/logger.js';
import {
  lockDownPreviewGuest,
  shouldAttachPreview,
  type PreviewGuestLike,
} from './preview-policy.js';
import type { PreviewGuestRegistry } from './preview-guest.js';

export interface MainWindowOptions {
  readonly preloadPath: string;
  readonly logger: Logger;
  readonly devToolsEnabled: boolean;
  readonly allowedUrlPrefixes: readonly string[];
  /** guest 登记表：Agent 工具与预览通道靠它定位「当前会话的面板」 */
  readonly previewGuests?: PreviewGuestRegistry;
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1120,
    height: 760,
    show: false,
    title: '电力协作平台',
    backgroundColor: '#0b1220',
    webPreferences: {
      // 以下开关关闭任意一项都会直接削弱渲染进程隔离，禁止在功能开发中放宽
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      // 预览面板（P7）使用 <webview> 承载不可信页面：开启元素能力，但所有 guest
      // 的安全参数与地址由宿主在 will-attach-webview 强制，渲染层无法自行放宽
      webviewTag: true,
      plugins: false,
      preload: options.preloadPath,
      // 仅测试环境开放 DevTools；生产环境关闭，避免被诱导执行任意脚本
      devTools: options.devToolsEnabled,
    },
  });

  // 禁止新窗口：所有外链与 window.open 一律拒绝，不进入系统浏览器
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // 只允许导航到应用自身的本地页面；其他协议/目录一律拦截
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedSourceUrl(url, options.allowedUrlPrefixes)) {
      event.preventDefault();
    }
  });

  // will-attach 与 did-attach 之间没有共享参数：把当次会话归属排队，
  // did-attach 按 FIFO 取用。面板切换是串行的，队列不会错配。
  const pendingGuestSessions: (string | null)[] = [];

  // 唯一允许存在的 webview 是内置预览：宿主先收紧 webPreferences，再校验 src；
  // 其余来源（自定义 preload、非 http(s)、本地文件）一律拒绝附加
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const allowed = shouldAttachPreview(webPreferences, params['src']);
    if (!allowed) {
      event.preventDefault();
      options.logger.warn('preview.attach_denied', { reason: 'url-not-allowed' });
      return;
    }
    if (options.previewGuests !== undefined) {
      // 会话归属优先取显式 data 属性；若 Electron 丢弃自定义属性，则从规范属性 id 的
      // `aster-preview-<sessionId>` 前缀解析（id 一定存在于 params）。
      const rawSessionId = params['data-session-id'];
      const idAttr = params['id'];
      const fromId =
        typeof idAttr === 'string' && idAttr.startsWith('aster-preview-')
          ? idAttr.slice('aster-preview-'.length)
          : '';
      pendingGuestSessions.push(
        typeof rawSessionId === 'string' && rawSessionId !== ''
          ? rawSessionId
          : fromId !== ''
            ? fromId
            : null,
      );
    }
    options.logger.info('preview.attach', { host: safeHost(params['src']) });
  });

  // guest 挂载后继续锁死：禁新窗口、禁越界跳转与重定向（页面内导航不受上面一次性校验保护）；
  // 同时登记到预览注册表，供 preview.* 通道与 Agent 浏览器工具按会话定位面板。
  window.webContents.on('did-attach-webview', (_event, guest) => {
    lockDownPreviewGuest(guest as unknown as PreviewGuestLike);
    if (options.previewGuests !== undefined) {
      // 自定义属性可能被 Electron 丢弃；拿不到时登记为 null，由注册表的单面板回退接管
      const sessionId = pendingGuestSessions.shift() ?? null;
      options.previewGuests.register(guest, sessionId);
      options.logger.info('preview.guest_registered', { session: sessionId !== null });
    }
  });

  const bounds = window.getBounds();
  options.logger.info('window.created', {
    width: bounds.width,
    height: bounds.height,
    maximized: window.isMaximized(),
  });

  window.once('ready-to-show', () => {
    options.logger.info('window.ready', { windowState: 'ready' });
    window.show();
  });

  window.on('closed', () => {
    options.logger.info('window.closed', { windowState: 'closed' });
  });

  window.webContents.on('unresponsive', () => {
    options.logger.warn('window.unresponsive', { windowState: 'unresponsive' });
  });

  window.webContents.on('responsive', () => {
    options.logger.info('window.responsive', { windowState: 'responsive' });
  });

  return window;
}

/** 日志只记 host，不落完整地址（可能带查询串里的敏感参数） */
function safeHost(url: string | undefined): string {
  if (url === undefined) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}
