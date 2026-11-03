/**
 * 服务端运行配置与启动前置校验。
 *
 * 安全基线（验收 F1）：
 * - 开发登录**默认关闭**：`ADMIN_DEV_LOGIN` 缺省为 0；
 * - 开启需同时满足「显式开关为真」+「部署态非生产」；部署态无法判定时**一律按生产处理**；
 * - 生产态即使开关为真也**拒绝启动**（配置错误而非「启动了但功能禁用」）；
 * - 即便开启，身份只能来自显式白名单 `ADMIN_DEV_LOGIN_USERS`，白名单为空同样拒绝启动。
 *
 * 作者：Sam（@sam）
 */
import { fileURLToPath } from 'node:url';

export type DeploymentMode = 'production' | 'development';
/** auto=请求为 https 时加 Secure；always/never 为显式覆盖 */
export type CookieSecureMode = 'auto' | 'always' | 'never';

export interface ServerConfig {
  readonly port: number;
  readonly host: string;
  readonly dbPath: string;
  /** 部署态：无法判定即视为 production */
  readonly deployment: DeploymentMode;
  /** 本机开发登录入口开关：默认关闭，开启需非生产 + 显式白名单 */
  readonly devLogin: boolean;
  /** 开发登录允许的身份白名单（不得默认枚举全部成员，尤其不得默认出现超管） */
  readonly devLoginUsers: readonly string[];
  /** 管理后台源站，开发登录回跳目标 */
  readonly consoleOrigin: string;
  readonly sessionTtlSeconds: number;
  readonly bodyLimitBytes: number;
  readonly cookieSecure: CookieSecureMode;
}

const DEFAULT_DB_URL = new URL('../var/admin.db', import.meta.url);

/** 配置非法（启动即失败，进程 exit≠0） */
export class ConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function readInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) throw new ConfigError(`${key} 必须是正整数：${raw}`);
  return value;
}

function readFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  const raw = (env[key] ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

/** 只有显式声明为非生产才按开发处理；缺省/未知值一律按生产（fail-closed） */
export function detectDeployment(env: NodeJS.ProcessEnv): DeploymentMode {
  const nodeEnv = (env['NODE_ENV'] ?? '').trim().toLowerCase();
  return nodeEnv === 'development' || nodeEnv === 'test' ? 'development' : 'production';
}

function readCookieSecure(env: NodeJS.ProcessEnv): CookieSecureMode {
  const raw = (env['ADMIN_COOKIE_SECURE'] ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'always') return 'always';
  if (raw === '0' || raw === 'false' || raw === 'never') return 'never';
  return 'auto';
}

/** 启动前置校验：不满足就直接抛 ConfigError，绝不「启动后悄悄降级」 */
export function assertDevLoginSafe(config: ServerConfig): void {
  if (!config.devLogin) return;
  if (config.deployment === 'production') {
    throw new ConfigError(
      '生产部署（NODE_ENV 未显式设为 development/test）禁止开启开发登录：' +
        'ADMIN_DEV_LOGIN=1 会让任何人一键取得后台身份。请置 0，或仅在本机设 NODE_ENV=development。',
    );
  }
  if (config.devLoginUsers.length === 0) {
    throw new ConfigError(
      'ADMIN_DEV_LOGIN=1 但 ADMIN_DEV_LOGIN_USERS 为空：开发登录必须显式列出允许的身份' +
        '（例如 ADMIN_DEV_LOGIN_USERS=u-dept,u-user），不得默认枚举全部成员。',
    );
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const config: ServerConfig = {
    port: readInt(env, 'ADMIN_SERVER_PORT', 8787),
    host: (env['ADMIN_SERVER_HOST'] ?? '127.0.0.1').trim(),
    dbPath: (env['ADMIN_DB_PATH'] ?? '').trim() || fileURLToPath(DEFAULT_DB_URL),
    deployment: detectDeployment(env),
    devLogin: readFlag(env, 'ADMIN_DEV_LOGIN'),
    devLoginUsers: (env['ADMIN_DEV_LOGIN_USERS'] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
    // 与 vite 默认监听（localhost）对齐；直连 8787 时可覆盖为实际控制台地址
    consoleOrigin: (env['ADMIN_CONSOLE_ORIGIN'] ?? 'http://localhost:5174').trim(),
    sessionTtlSeconds: readInt(env, 'ADMIN_SESSION_TTL_SECONDS', 8 * 3600),
    bodyLimitBytes: readInt(env, 'ADMIN_BODY_LIMIT_BYTES', 64 * 1024),
    cookieSecure: readCookieSecure(env),
  };
  assertDevLoginSafe(config);
  return config;
}
