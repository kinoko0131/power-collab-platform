/**
 * 模型出网策略（M1，fail-closed）。
 *
 * 口径：
 * - `production`（打包态）：只允许内网地址段与管理端显式注入的域名白名单；
 *   `api.deepseek.com` 及任何公网主机一律拒绝，不回落云端、不回落默认值。
 * - `dev`（本机开发/测试）：放行官方云端的 `https://api.deepseek.com` 用于行为对齐验证。
 *
 * 管理员白名单注入：环境变量 `ASTER_MODEL_ALLOWED_HOSTS`（逗号分隔，部署时下发）。
 *
 * 作者：Sam（@sam）
 */
export type ModelProfile = 'production' | 'dev';

export const ALLOWED_HOSTS_ENV = 'ASTER_MODEL_ALLOWED_HOSTS';

/** 生产环境硬拒绝的云端主机（含子域） */
const CLOUD_DENIED_SUFFIXES = ['.deepseek.com'];
const CLOUD_DENIED_EXACT = new Set(['api.deepseek.com', 'deepseek.com']);

export function isCloudModelHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return (
    CLOUD_DENIED_EXACT.has(normalized) ||
    CLOUD_DENIED_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  );
}

/** 内网/回环/链路本地地址段（IPv4 + IPv6），不依赖 DNS 解析 */
export function isPrivateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
  if (host === 'localhost' || host === 'localhost.localdomain') return true;
  if (host.endsWith('.local')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  if (/^f[cd][0-9a-f]{2}:/u.test(host)) return true; // IPv6 ULA fc00::/7
  if (/^fe[89ab][0-9a-f]:/u.test(host)) return true; // IPv6 链路本地
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (ipv4 === null) return false;
  const octets = ipv4.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

export function parseAllowlist(raw: string | undefined): Set<string> {
  if (typeof raw !== 'string') return new Set();
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );
}

/**
 * 主机是否允许出网。
 * `allowlist` 只在生产生效，且不能覆盖云端硬拒绝列表。
 */
export function isHostAllowed(
  profile: ModelProfile,
  rawHost: string,
  allowlist: ReadonlySet<string> = new Set(),
): boolean {
  if (profile === 'dev') return true;
  const host = rawHost.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
  if (isCloudModelHost(host)) return false;
  if (isPrivateHost(host)) return true;
  return allowlist.has(host);
}

/** 主进程按打包态判定 profile；显式环境变量可覆盖（仅用于运维排障） */
export function resolveModelProfile(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ModelProfile {
  const override = env['ASTER_MODEL_PROFILE']?.trim().toLowerCase();
  if (override === 'production' || override === 'dev') return override;
  return isPackaged ? 'production' : 'dev';
}
