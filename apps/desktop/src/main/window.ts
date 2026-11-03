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

export interface MainWindowOptions {
  readonly preloadPath: string;
  readonly logger: Logger;
  readonly devToolsEnabled: boolean;
  readonly allowedUrlPrefixes: readonly string[];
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
      webviewTag: false,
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

  // 本应用不使用 webview；出现即视为异常并阻止附加
  window.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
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
