/**
 * 主进程安全策略：本地页面 URL 白名单与会话权限拒绝。
 *
 * 渲染页只允许加载应用自身的本地文件，任何远程内容（http/https/data 等）
 * 都不在允许前缀内；权限请求一律拒绝，避免渲染进程借此获得系统能力。
 *
 * 作者：Sam（@sam）
 */
import { session } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 计算允许的本地页面 URL 前缀。
 * 精确到 index.html 本身（允许 #hash），而不是整个目录：
 * 若以目录为前缀，同目录的样式/脚本文件也能成为顶层导航目标，
 * 与“渲染进程只停留在自身页面”的要求不符。
 */
export function createAllowedUrlPrefixes(rendererHtmlPath: string): readonly string[] {
  return [pathToFileURL(path.resolve(rendererHtmlPath)).href];
}

/**
 * 在 app ready 之后调用：渲染进程不需要摄像头、麦克风、通知、剪贴板读取等
 * 任何权限，统一拒绝，避免出现“默认允许”的安全缺口。
 */
export function applySessionSecurityPolicy(): void {
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  defaultSession.setPermissionCheckHandler(() => false);
}
