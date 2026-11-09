/**
 * 内置浏览器预览的安全边界（纯函数，便于独立单测）。
 *
 * 四条硬约束，任何一条放松都等于把不可信页面或出网通道带进宿主：
 * 1. 地址只接受 http / https，`file:`、`data:`、`javascript:` 与本地绝对路径一律拒绝；
 * 2. 主机必须命中出网白名单（与模型网关同一份清单），未命中一律拒绝——只看协议不足以
 *    守住「代码默认不出内网」；协议面按调用层显式枚举：文档导航只允许 http(s)，
 *    请求闸门对 http(s)/ws(s) 用同一份清单判定，其余协议 fail-closed；回环只列精确条目，
 *    危险地址段（链路本地/元数据/组播/广播/未指定）即使命中清单也拒绝（安全复验 N-1/N-2）；
 * 3. guest 的 webPreferences 由宿主强制改写，渲染层无法通过属性绕过；
 * 4. guest 的导航与弹窗在 attach 之后继续锁死，避免页面内跳转逃逸白名单。
 *
 * 作者：Sam（@sam）
 */
import type { WebContents, WebPreferences } from 'electron';
import { ALLOWED_HOSTS_ENV, isCloudModelHost, parseAllowlist } from './host/model-egress.js';
import { blockedUrlAddressClass, isAddressLiteral } from './preview-ip-guard.js';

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

/**
 * 已加载地址的二次校验：guest 内部跳转、重定向都走这里。
 * 只判协议，不判主机——主机是否允许出网必须叠加 `checkPreviewEgress`（B-2）。
 */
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

/**
 * 预览出网白名单（B-2 整改）。
 *
 * 清单只有一份来源：复用模型网关的注入口径 `ALLOWED_HOSTS_ENV` + `parseAllowlist`，
 * 不再新增第二份配置，避免「模型走白名单、预览走另一套」这种口径分裂。
 *
 * 这里刻意不调用 `model-egress.isHostAllowed`：那个函数按运行档位对 `dev` 全量放行
 * （安全审查 H-5），而预览是 Agent 可以直接驱动的浏览器出口，任何档位都必须命中主机
 * 清单才允许发出请求；私有网段也不自动放行，内网业务主机同样要显式下发。
 */
export interface PreviewEgressPolicy {
  readonly allowedHosts: ReadonlySet<string>;
}

export type PreviewEgressReason =
  | 'scheme'
  | 'metadata-address'
  | 'blocked-address'
  | 'cloud-model-host'
  | 'host-not-allowlisted'
  | 'resolved-address-blocked'
  | 'dns-unavailable';

export type PreviewEgressResult =
  | { readonly ok: true; readonly host: string }
  | { readonly ok: false; readonly host: string; readonly reason: PreviewEgressReason };

/**
 * 回环合法入口（N-2 收窄）：只列「本地 dev server 实际使用」的精确条目。
 * 此前 `127.0.0.0/8` 整段放行，等价于把本机任意回环服务（数据库、管理口、调试端点）
 * 全部开放给不可信预览页面，是本地 SSRF 面；`*.localhost` 后缀同理。
 */
const LOOPBACK_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  '127.0.0.1',
  '::1',
  '0:0:0:0:0:0:0:1',
]);

/**
 * 线级（wire）协议白名单：请求闸门只能对这些协议做出网判定。
 * `ws`/`wss` 必须显式列进来并交给同一份主机清单判定（N-1）——WebSocket 握手是
 * 页面自行发起的出网通道，`REJECTED_SCHEMES` 只在工具入口生效，覆盖不到子资源；
 * 除此之外的任何协议（含未知协议）在请求层一律 fail-closed 拒绝。
 */
const REQUEST_TRANSPORT_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

export function previewEgressPolicyFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PreviewEgressPolicy {
  return { allowedHosts: parseAllowlist(env[ALLOWED_HOSTS_ENV]) };
}

function normalizedHost(hostname: string): string {
  // IPv6 的 URL.hostname 带方括号，比对前必须摘掉，否则清单里的 ::1 永远配不上
  return hostname.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
}

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host);
}

/**
 * 主机级出网判定（协议无关的共用内核）：导航与请求闸门都必须走这里，
 * 否则「IPC 走 A 口径、请求走 B 口径」的分裂会重新出现。
 * 顺序即优先级：危险地址段 > 云端模型主机 > 精确回环 > 管理员清单。
 */
function checkPreviewHostEgress(host: string, policy: PreviewEgressPolicy): PreviewEgressResult {
  const blockedAddress = blockedUrlAddressClass(host);
  if (blockedAddress !== null) {
    // 169.254/fe80/AWS IPv6 元数据段承载凭据窃取面，即使命中清单也必须拒绝；
    // 其余危险段（0/8、组播、广播）说明清单配置本身有误，同样拒绝
    return {
      ok: false,
      host,
      reason: blockedAddress === 'metadata' ? 'metadata-address' : 'blocked-address',
    };
  }
  if (isCloudModelHost(host)) return { ok: false, host, reason: 'cloud-model-host' };
  if (isLoopbackHost(host)) return { ok: true, host };
  if (policy.allowedHosts.has(host)) return { ok: true, host };
  return { ok: false, host, reason: 'host-not-allowlisted' };
}

/** 主机级出网判定：协议合法只是必要条件，命中清单才允许真正发请求 */
export function checkPreviewEgress(
  value: string,
  policy: PreviewEgressPolicy,
): PreviewEgressResult {
  return decidePreviewEgress(value, policy, isHttpProtocol);
}

/**
 * 请求级出网判定（N-1 收口）：作用于分区 `webRequest` 实际投递的每一条 URL。
 * 与导航判定的唯一差别是协议面：导航只允许 http(s)（ws 不是可导航文档），
 * 而请求层必须对 ws/wss 做同一份主机清单判定，未知协议 fail-closed。
 */
export function checkPreviewRequestEgress(
  value: string,
  policy: PreviewEgressPolicy,
): PreviewEgressResult {
  return decidePreviewEgress(value, policy, (protocol) =>
    REQUEST_TRANSPORT_PROTOCOLS.has(protocol),
  );
}

function decidePreviewEgress(
  value: string,
  policy: PreviewEgressPolicy,
  isProtocolAllowed: (protocol: string) => boolean,
): PreviewEgressResult {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, host: '', reason: 'scheme' };
  }
  const host = normalizedHost(parsed.hostname);
  if (!isProtocolAllowed(parsed.protocol) || host === '') {
    return { ok: false, host, reason: 'scheme' };
  }
  return checkPreviewHostEgress(host, policy);
}

/**
 * 是否需要「解析后 IP 复核」（N-2）：只有清单命中的命名主机才有重绑窗口。
 * 字面 IP 由 Chromium 直连、不经 DNS；精确回环条目是显式意图，复核只会拖慢本地预览。
 */
export function requiresResolvedAddressCheck(host: string): boolean {
  return !isLoopbackHost(host) && !isAddressLiteral(host);
}

/**
 * guest 级出网锁：把 `checkPreviewEgress` 挂到 will-navigate / will-redirect。
 * 一次的 `shouldAttachPreview` 只保护首跳，页面内跳转与重定向必须由本函数持续拦截。
 */
export function attachPreviewEgressLock(
  guest: PreviewGuestLike,
  policy: PreviewEgressPolicy,
): void {
  const block = (event: GuestNavigationEvent, url: string): void => {
    if (!checkPreviewEgress(url, policy).ok) event.preventDefault();
  };
  guest.on('will-navigate', block);
  guest.on('will-redirect', block);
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
