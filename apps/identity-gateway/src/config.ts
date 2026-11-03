/**
 * 启动配置解析：所有必要项缺失即抛 ConfigError（fail-closed）。
 *
 * 外部依赖模式遵循 spec/30 与 config/external-deps.manifest.json 的 idp.dingtalk 条目：
 * 优先级 = 显式环境变量 > 清单 modes[环境] > 环境缺省（生产 real / 非生产 mock）。
 * 生产环境解析出 mock → ASTER-DEP-MODE-ILLEGAL；real 缺凭证 → ASTER-DEP-CREDENTIAL-MISSING。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError } from './errors.js';

export type Environment = 'development' | 'test' | 'production';
export type DepMode = 'mock' | 'real';

/** 固定安全参数：不得通过环境变量放宽 */
export const LIMITS = {
  /** access token TTL 严格 15 分钟 */
  accessTokenTtlSec: 900,
  /** refresh 家族 TTL 7 天 */
  refreshTokenTtlSec: 7 * 24 * 3600,
  /** 设备码与核对码 TTL 5 分钟 */
  deviceTtlSec: 300,
  /** 轮询间隔（秒），过频返回 slow_down */
  pollIntervalSec: 5,
  /** 单个核对码最大确认尝试次数 */
  verifyMaxAttempts: 5,
  /** 单 IP 每分钟创建设备码上限 */
  deviceCodePerMinute: 10,
  /** 单 IP 每 10 分钟核对页访问上限 */
  verifyPerTenMinutes: 20,
  /** 单次请求体上限 */
  bodyLimitBytes: 64 * 1024,
  /** 钉钉上游请求超时 */
  upstreamTimeoutMs: 10_000,
} as const;

export interface DatabaseConfig {
  readonly connectionString?: string;
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  readonly database?: string;
  readonly max?: number;
}

export interface DingtalkConfig {
  readonly mode: DepMode;
  readonly appKey: string;
  readonly appSecret: string;
  readonly authBaseUrl: string;
  readonly apiBaseUrl: string;
  readonly corpBaseUrl: string;
  readonly orgAllowlist: readonly string[];
}

export interface GatewayConfig {
  readonly environment: Environment;
  readonly host: string;
  readonly port: number;
  readonly publicBaseUrl: string;
  readonly orgName: string;
  readonly database: DatabaseConfig;
  readonly signingKey: Buffer;
  readonly dingtalk: DingtalkConfig;
  readonly loggerSilent: boolean;
}

const REAL_ENDPOINTS = {
  authBaseUrl: 'https://login.dingtalk.com',
  apiBaseUrl: 'https://api.dingtalk.com',
  corpBaseUrl: 'https://oapi.dingtalk.com',
} as const;

const manifestSchema = z.object({
  deps: z.array(
    z.object({
      depId: z.string(),
      kind: z.string().optional(),
      modes: z
        .object({
          development: z.enum(['mock', 'real']).optional(),
          test: z.enum(['mock', 'real']).optional(),
          production: z.enum(['mock', 'real']).optional(),
          default: z.enum(['mock', 'real']).optional(),
        })
        .optional(),
    }),
  ),
});

function readEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  return value === undefined || value === '' ? undefined : value;
}

export function resolveEnvironment(env: NodeJS.ProcessEnv): Environment {
  const raw = readEnv(env, 'ASTER_ENV') ?? readEnv(env, 'NODE_ENV');
  if (raw === 'production' || raw === 'prod') return 'production';
  if (raw === 'test') return 'test';
  if (raw === 'development' || raw === undefined) return 'development';
  throw new ConfigError('ASTER-DEP-CONTRACT-MISMATCH', `未知环境标识：${raw}`);
}

/**
 * 从清单解析模式；清单不存在时返回 undefined（由调用方按环境缺省）。
 * 硬性规则：manifest.modes 的 production/default 不得为 mock。
 */
export function resolveManifestMode(
  environment: Environment,
  manifestPath: string,
): DepMode | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return undefined;
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError('ASTER-DEP-CONTRACT-MISMATCH', `外部依赖清单结构非法：${manifestPath}`);
  }
  const entry = parsed.data.deps.find((dep) => dep.depId === 'idp.dingtalk');
  if (entry === undefined) return undefined;
  const modes = entry.modes;
  if (modes === undefined) {
    throw new ConfigError('ASTER-DEP-CONTRACT-MISMATCH', 'idp.dingtalk 缺少 modes');
  }
  if (modes.production === 'mock' || modes.default === 'mock') {
    throw new ConfigError('ASTER-DEP-MODE-ILLEGAL', 'idp.dingtalk production/default 不得为 mock');
  }
  return modes[environment] ?? modes.default;
}

function resolveMode(environment: Environment, env: NodeJS.ProcessEnv): DepMode {
  const explicit = readEnv(env, 'ASTER_DEP_IDP_DINGTALK_MODE');
  if (explicit !== undefined && explicit !== 'mock' && explicit !== 'real') {
    throw new ConfigError('ASTER-DEP-MODE-ILLEGAL', `模式取值非法：${explicit}`);
  }
  const fromManifest = resolveManifestMode(
    environment,
    readEnv(env, 'IDP_DEP_MANIFEST_PATH') ?? 'config/external-deps.manifest.json',
  );
  const mode =
    (explicit as DepMode | undefined) ??
    fromManifest ??
    (environment === 'production' ? 'real' : 'mock');
  if (environment === 'production' && mode === 'mock') {
    throw new ConfigError(
      'ASTER-DEP-MODE-ILLEGAL',
      '生产环境禁止 mock 身份源，必须配置真实钉钉凭证',
    );
  }
  return mode;
}

function resolveDatabase(env: NodeJS.ProcessEnv): DatabaseConfig {
  const connectionString = readEnv(env, 'IDP_DATABASE_URL') ?? readEnv(env, 'DATABASE_URL');
  if (connectionString !== undefined) return { connectionString, max: 10 };
  const host = readEnv(env, 'PGHOST');
  if (host === undefined) {
    throw new ConfigError(
      'ASTER-DEP-CREDENTIAL-MISSING',
      '缺少 IDP_DATABASE_URL / DATABASE_URL / PGHOST',
    );
  }
  return {
    host,
    port: Number(readEnv(env, 'PGPORT') ?? '5432'),
    user: readEnv(env, 'PGUSER') ?? 'postgres',
    password: readEnv(env, 'PGPASSWORD') ?? '',
    database: readEnv(env, 'PGDATABASE') ?? 'postgres',
    max: 10,
  };
}

function resolveSigningKey(env: NodeJS.ProcessEnv): Buffer {
  const raw = readEnv(env, 'IDP_TOKEN_SIGNING_KEY');
  if (raw === undefined) {
    throw new ConfigError('ASTER-DEP-CREDENTIAL-MISSING', '缺少 IDP_TOKEN_SIGNING_KEY');
  }
  if (raw.length < 32) {
    throw new ConfigError('ASTER-DEP-CREDENTIAL-MISSING', 'IDP_TOKEN_SIGNING_KEY 至少 32 字符');
  }
  return Buffer.from(raw, 'utf8');
}

function resolvePublicBaseUrl(environment: Environment, env: NodeJS.ProcessEnv): string {
  const raw = readEnv(env, 'IDP_PUBLIC_BASE_URL');
  if (raw === undefined) {
    throw new ConfigError(
      'ASTER-DEP-CREDENTIAL-MISSING',
      '缺少 IDP_PUBLIC_BASE_URL（钉钉回调必须由服务端公网地址接收）',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('AUTH-2013', `IDP_PUBLIC_BASE_URL 非法：${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('AUTH-2013', 'IDP_PUBLIC_BASE_URL 必须是 http(s) 绝对地址');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new ConfigError('AUTH-2013', 'IDP_PUBLIC_BASE_URL 不得包含路径/查询/片段');
  }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  if (environment === 'production') {
    if (url.protocol !== 'https:') {
      throw new ConfigError('AUTH-2013', '生产环境 IDP_PUBLIC_BASE_URL 必须是 https');
    }
    if (loopback) {
      throw new ConfigError('AUTH-2013', '生产环境禁止回环回调地址');
    }
  }
  return raw.replace(/\/$/, '');
}

function resolveDingtalk(environment: Environment, env: NodeJS.ProcessEnv): DingtalkConfig {
  const mode = resolveMode(environment, env);
  const appKey =
    readEnv(env, 'ASTER_DEP_IDP_DINGTALK_APP_ID') ?? readEnv(env, 'IDP_DINGTALK_APP_KEY') ?? '';
  const appSecret =
    readEnv(env, 'ASTER_DEP_IDP_DINGTALK_APP_SECRET') ??
    readEnv(env, 'IDP_DINGTALK_APP_SECRET') ??
    '';
  if (mode === 'real' && (appKey === '' || appSecret === '')) {
    throw new ConfigError('ASTER-DEP-CREDENTIAL-MISSING', 'real 模式缺少钉钉 AppKey/AppSecret');
  }
  const allowlist = (readEnv(env, 'IDP_ORG_ALLOWLIST') ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  if (environment === 'production' && allowlist.length === 0) {
    throw new ConfigError('ASTER-DEP-CONTRACT-MISMATCH', '生产环境必须配置 IDP_ORG_ALLOWLIST');
  }
  const baseUrls =
    mode === 'mock'
      ? {
          authBaseUrl: readEnv(env, 'IDP_DINGTALK_AUTH_BASE_URL'),
          apiBaseUrl: readEnv(env, 'IDP_DINGTALK_API_BASE_URL'),
          corpBaseUrl: readEnv(env, 'IDP_DINGTALK_CORP_BASE_URL'),
        }
      : REAL_ENDPOINTS;
  if (
    mode === 'mock' &&
    (baseUrls.authBaseUrl === undefined ||
      baseUrls.apiBaseUrl === undefined ||
      baseUrls.corpBaseUrl === undefined)
  ) {
    throw new ConfigError(
      'ASTER-DEP-CONTRACT-MISMATCH',
      'mock 模式必须显式配置假钉钉三个 base url，禁止隐式回落内置地址',
    );
  }
  return {
    mode,
    appKey: appKey === '' ? 'mock-app-key' : appKey,
    appSecret: appSecret === '' ? 'mock-app-secret' : appSecret,
    authBaseUrl: baseUrls.authBaseUrl as string,
    apiBaseUrl: baseUrls.apiBaseUrl as string,
    corpBaseUrl: baseUrls.corpBaseUrl as string,
    orgAllowlist: allowlist,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const environment = resolveEnvironment(env);
  return {
    environment,
    host: readEnv(env, 'IDP_HOST') ?? '127.0.0.1',
    port: Number(readEnv(env, 'IDP_PORT') ?? '8790'),
    publicBaseUrl: resolvePublicBaseUrl(environment, env),
    orgName: readEnv(env, 'IDP_ORG_NAME') ?? 'DingTalk 组织',
    database: resolveDatabase(env),
    signingKey: resolveSigningKey(env),
    dingtalk: resolveDingtalk(environment, env),
    loggerSilent: readEnv(env, 'IDP_LOG_SILENT') === '1',
  };
}
