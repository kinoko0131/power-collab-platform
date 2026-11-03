/**
 * 服务端运行配置。
 * 缺省值面向本机联调；生产必须显式配置端口、库路径与后台源站。
 * 作者：Sam（@sam）
 */
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
  readonly port: number;
  readonly host: string;
  readonly dbPath: string;
  /** 本机开发登录入口开关：无钉钉凭证时提供「取会话」的可行方式，默认开启 */
  readonly devLogin: boolean;
  /** 管理后台源站，开发登录回跳目标 */
  readonly consoleOrigin: string;
  readonly sessionTtlSeconds: number;
  readonly bodyLimitBytes: number;
}

const DEFAULT_DB_URL = new URL('../var/admin.db', import.meta.url);

function readInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} 必须是正整数：${raw}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const devLoginRaw = (env['ADMIN_DEV_LOGIN'] ?? '1').trim();
  return {
    port: readInt(env, 'ADMIN_SERVER_PORT', 8787),
    host: (env['ADMIN_SERVER_HOST'] ?? '127.0.0.1').trim(),
    dbPath: (env['ADMIN_DB_PATH'] ?? '').trim() || fileURLToPath(DEFAULT_DB_URL),
    devLogin: devLoginRaw !== '0' && devLoginRaw.toLowerCase() !== 'false',
    // 与 vite 默认监听（localhost）对齐；直连 8787 时可覆盖为实际控制台地址
    consoleOrigin: (env['ADMIN_CONSOLE_ORIGIN'] ?? 'http://localhost:5174').trim(),
    sessionTtlSeconds: readInt(env, 'ADMIN_SESSION_TTL_SECONDS', 8 * 3600),
    bodyLimitBytes: readInt(env, 'ADMIN_BODY_LIMIT_BYTES', 64 * 1024),
  };
}
