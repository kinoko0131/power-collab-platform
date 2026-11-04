/**
 * 内置浏览器预览的安全边界（纯函数，便于独立单测）。
 *
 * 三条硬约束，任何一条放松都等于把不可信页面带进宿主：
 * 1. 地址只接受 http / https，`file:`、`data:`、`javascript:` 与本地绝对路径一律拒绝；
 * 2. guest 的 webPreferences 由宿主强制改写，渲染层无法通过属性绕过；
 * 3. guest 的导航与弹窗在 attach 之后继续锁死，避免页面内跳转逃逸白名单。
 *
 * 作者：Sam（@sam）
 */
import type { WebContents, WebPreferences } from 'electron';

/** 预览专用会话：不以 persist: 开头，进程退出即清空存储，不污染应用会话 */
export const PREVIEW_PARTITION = 'aster-preview';

/** 常见「看起来像地址」的协议，先于补全 http:// 判断，避免被当成主机名 */
const REJECTED_SCHEMES = new Set([
  'file',
  'filesystem',
  'javascript',
  'data',
  'vbscript',
  'blob',
  'about',
  'chrome',
  'chrome-extension',
  'devtools',
  'ftp',
  'ftps',
  'ws',
  'wss',
  'mailto',
  'tel',
  'sms',
  'intent',
  'view-source',
]);

/**
 * 无协议输入的主机形态：host[:port][/path][?query][#hash]。
 * 故意不接受空格与非 ASCII，避免把命令行片段、绝对路径当地址。
 */
const HOST_INPUT_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*)(?::\d{1,5})?(?:[/?#][^\s]*)?$/i;

export type PreviewUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: 'empty' | 'local-path' | 'scheme' | 'invalid' };

/**
 * 把用户输入规范化为可加载地址。
 *
 * 明确拒绝本地绝对路径（POSIX `/…`、Windows `C:\…`）——这是 `file:///etc/passwd`
 * 之外的第二道口子，避免输入 `/etc/passwd` 被补成 `http:///etc/passwd` 后误判。
 */
export function normalizePreviewUrl(raw: string): PreviewUrlResult {
  const input = raw.trim();
  if (input === '') return { ok: false, reason: 'empty' };
  if (isLocalAbsolutePath(input)) return { ok: false, reason: 'local-path' };

  const explicit = /^http(s)?:\/\//i.test(input);
  if (explicit) {
    // `http:///etc/passwd` 会被 URL 解析器折叠成 host=etc 的普通 http 地址：
    // 不是读本地文件，但属于误导输入，直接判非法，避免用户以为预览了本地路径
    if (/^https?:\/\/[/\\]/i.test(input)) return { ok: false, reason: 'invalid' };
    return parsePreviewUrl(input);
  }

  // 冒号前若是已知的非 http 协议（file/data/javascript…）直接拒绝；
  // 否则形如 `localhost:8080` 的输入按 host:port 处理，不因含冒号被误杀。
  const schemeMatch = /^[a-z][a-z0-9+.-]*:/i.exec(input);
  if (schemeMatch !== null) {
    const scheme = schemeMatch[0].slice(0, -1).toLowerCase();
    if (REJECTED_SCHEMES.has(scheme) || input.includes('://')) {
      return { ok: false, reason: REJECTED_SCHEMES.has(scheme) ? 'scheme' : 'invalid' };
    }
  }

  if (!HOST_INPUT_PATTERN.test(input)) return { ok: false, reason: 'invalid' };
  return parsePreviewUrl(`http://${input}`);
}

function parsePreviewUrl(candidate: string): PreviewUrlResult {
  try {
    const parsed = new URL(candidate);
    if (!isHttpProtocol(parsed.protocol) || parsed.hostname === '') {
      return { ok: false, reason: 'scheme' };
    }
    return { ok: true, url: parsed.href };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/** 已加载地址的二次校验：guest 内部跳转、重定向都走这里 */
export function isAllowedPreviewUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return isHttpProtocol(parsed.protocol) && parsed.hostname !== '';
  } catch {
    return false;
  }
}

function isHttpProtocol(protocol: string): boolean {
  return protocol === 'http:' || protocol === 'https:';
}

/** POSIX 绝对路径、Windows 盘符路径、UNC 路径 */
function isLocalAbsolutePath(input: string): boolean {
  return input.startsWith('/') || input.startsWith('\\') || /^[a-z]:[\\/]/i.test(input);
}

/**
 * 强制 guest 的安全开关。
 * 返回值仅供调用方记录：真正的拦截由 `shouldAttachPreview` 决定。
 */
export function hardenPreviewWebPreferences(preferences: WebPreferences): void {
  // 渲染层放在 webview 属性里的 preload 一律摘掉，杜绝把宿主脚本注入 guest
  delete preferences.preload;
  preferences.nodeIntegration = false;
  preferences.nodeIntegrationInSubFrames = false;
  preferences.contextIsolation = true;
  preferences.sandbox = true;
  preferences.webSecurity = true;
  preferences.allowRunningInsecureContent = false;
  preferences.experimentalFeatures = false;
  preferences.webviewTag = false;
  preferences.plugins = false;
  preferences.devTools = false;
  // 固定到预览专用会话，避免与宿主默认会话共享存储
  preferences.partition = PREVIEW_PARTITION;
}

/**
 * `will-attach-webview` 的统一判定：先收紧参数，再校验地址。
 * 返回 false 时调用方必须 `event.preventDefault()`。
 */
export function shouldAttachPreview(preferences: WebPreferences, src: unknown): boolean {
  hardenPreviewWebPreferences(preferences);
  return typeof src === 'string' && isAllowedPreviewUrl(src);
}

/**
 * guest 挂载后的持续约束：禁新窗口、禁越界导航与越界重定向。
 * 只接受最小能力接口，便于在 vitest 中用替身核验。
 */
export interface PreviewGuestLike {
  setWindowOpenHandler(handler: () => { readonly action: 'deny' }): void;
  on(
    event: 'will-navigate' | 'will-redirect',
    listener: (event: GuestNavigationEvent, url: string) => void,
  ): void;
}

export interface GuestNavigationEvent {
  preventDefault(): void;
}

export function lockDownPreviewGuest(guest: PreviewGuestLike): void {
  guest.setWindowOpenHandler(() => ({ action: 'deny' as const }));
  const block = (event: GuestNavigationEvent, url: string): void => {
    // Electron 的 will-navigate/will-redirect 回调签名是 (event, url)，url 在第二参数
    if (!isAllowedPreviewUrl(url)) event.preventDefault();
  };
  guest.on('will-navigate', block);
  guest.on('will-redirect', block);
}

/** 供 window.ts 直接使用的 guest 类型别名，避免在窗口装配处重复引入 Electron 类型 */
export type PreviewGuestContents = Pick<WebContents, 'setWindowOpenHandler' | 'on'>;
