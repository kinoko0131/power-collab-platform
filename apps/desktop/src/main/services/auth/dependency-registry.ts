/**
 * 依赖注册表：唯一的 mode → Adapter 装配点（spec/30 §2.3）。
 *
 * 解析优先级（spec/31 §2.2）：显式 mode > 环境变量 > 策略 > 设置 > 配置清单 > 默认。
 * 业务代码只拿 `{ mode, adapter, credentials }`，不再判断 mock/real。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { DependencyError, isDependencyError } from './dependency-errors.js';
import { loadIdentityProfile } from './fixture-profile.js';
import { createMockTransport } from './mock-transport.js';
import { createDingTalkAdapter } from './oidc-adapter.js';
import type { DingTalkAdapter, OidcEndpoints } from './oidc-adapter.js';
import { createFetchTransport } from './transport.js';
import { systemClock } from './types.js';
import type { Clock, DepMode, HttpTransport } from './types.js';

export const DINGTALK_DEP_ID = 'idp.dingtalk' as const;
const DEFAULT_PROFILE_ID = 'dingtalk-v1';
const MODE_ENV_KEY = 'ASTER_DEP_IDP_DINGTALK_MODE';
const APP_ID_ENV_KEY = 'ASTER_DEP_IDP_DINGTALK_APP_ID';
const APP_SECRET_ENV_KEY = 'ASTER_DEP_IDP_DINGTALK_APP_SECRET';
const PROFILE_ENV_KEY = 'ASTER_DEP_IDP_DINGTALK_PROFILE';

const REAL_ENDPOINTS: OidcEndpoints = {
  authorizeUrl: 'https://login.dingtalk.com/oauth2/auth',
  userTokenUrl: 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken',
  refreshTokenUrl: 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken',
  userInfoUrl: 'https://api.dingtalk.com/v1.0/contact/users/me',
  corpTokenUrl: 'https://api.dingtalk.com/v1.0/oauth2/accessToken',
  unionIdLookupUrl: 'https://oapi.dingtalk.com/topapi/user/getbyunionid',
  userDetailUrl: 'https://oapi.dingtalk.com/topapi/v2/user/get',
  departmentListUrl: 'https://oapi.dingtalk.com/topapi/v2/department/listsub',
  memberListUrl: 'https://oapi.dingtalk.com/topapi/v2/user/list',
  clientId: '',
  scope: 'openid',
  redirectPath: '/auth/callback',
};

export interface IdentityCredentials {
  readonly appKey: string;
  readonly appSecret: string;
}

export interface ResolvedIdentityDependency {
  readonly depId: typeof DINGTALK_DEP_ID;
  readonly mode: DepMode;
  readonly profileId: string | null;
  readonly adapter: DingTalkAdapter;
  readonly credentials: IdentityCredentials;
  readonly credentialFingerprint: string;
  readonly org: {
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly rootDeptId: number;
    readonly maxDepth: number;
  };
}

export interface ResolveIdentityOptions {
  readonly mode?: DepMode;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly policyMode?: DepMode;
  readonly settingsMode?: DepMode;
  readonly manifestMode?: DepMode;
  readonly defaultMode?: DepMode;
  readonly appKey?: string;
  readonly appSecret?: string;
  readonly profileId?: string;
  readonly fixturesRoot?: string;
  readonly configManifestPath?: string;
  /** 仅测试用：真实模式的端点覆盖（本地等价性验证），生产不传 */
  readonly realEndpoints?: OidcEndpoints;
  readonly faultIds?: readonly string[];
  readonly clock?: Clock;
  readonly transport?: HttpTransport;
  readonly requestTimeoutMs?: number;
}

function fingerprintOf(credentials: IdentityCredentials): string {
  return createHash('sha256')
    .update(`${credentials.appKey}|${credentials.appSecret}`)
    .digest('hex')
    .slice(0, 12);
}

function parseMode(value: string | undefined, source: string): DepMode | undefined {
  if (value === undefined) return undefined;
  if (value === 'mock' || value === 'real' || value === 'deferred') return value;
  throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${source}: 非法 mode=${value}`);
}

async function readManifestMode(
  file: string | undefined,
  envName: string,
): Promise<DepMode | undefined> {
  if (file === undefined) return undefined;
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const deps = (parsed as Record<string, unknown>)['dependencies'];
    if (typeof deps !== 'object' || deps === null) return undefined;
    const entry = (deps as Record<string, unknown>)[DINGTALK_DEP_ID];
    if (typeof entry !== 'object' || entry === null) return undefined;
    const record = entry as Record<string, unknown>;
    // 推荐写法：按环境给出 modes 映射，避免把单一 mode 写死导致生产误用 mock
    const modes = record['modes'];
    if (typeof modes === 'object' && modes !== null) {
      const map = modes as Record<string, unknown>;
      const scoped = map[envName] ?? map['default'];
      return parseMode(typeof scoped === 'string' ? scoped : undefined, file);
    }
    const mode = record['mode'];
    return parseMode(typeof mode === 'string' ? mode : undefined, file);
  } catch (error) {
    if (isDependencyError(error)) throw error;
    return undefined;
  }
}

async function resolveMode(options: ResolveIdentityOptions): Promise<DepMode> {
  const env = options.env ?? process.env;
  const envMode = parseMode(env[MODE_ENV_KEY], MODE_ENV_KEY);
  const envName = env['ASTER_ENV'] ?? 'development';
  const configMode = await readManifestMode(options.configManifestPath, envName);
  const fallback: DepMode = env['ASTER_ENV'] === 'production' ? 'real' : 'mock';
  return (
    options.mode ??
    envMode ??
    options.policyMode ??
    options.settingsMode ??
    configMode ??
    options.manifestMode ??
    options.defaultMode ??
    fallback
  );
}

function mockCredentials(profileId: string): IdentityCredentials {
  // 合成凭证只用于回放；不来自真实环境，也不写日志
  return {
    appKey: `synthetic-${profileId}-app-key`,
    appSecret: `synthetic-${profileId}-client-secret`,
  };
}

async function resolveMock(
  options: ResolveIdentityOptions,
  clock: Clock,
): Promise<ResolvedIdentityDependency> {
  const env = options.env ?? process.env;
  const profileId = options.profileId ?? env[PROFILE_ENV_KEY] ?? DEFAULT_PROFILE_ID;
  const fixturesRoot =
    options.fixturesRoot ?? path.resolve(process.cwd(), 'fixtures/mock/dingtalk-oidc');
  const profileDir = path.join(fixturesRoot, profileId);
  const profile = await loadIdentityProfile(profileDir).catch((error: unknown) => {
    if (isDependencyError(error)) throw error;
    throw new DependencyError(
      'ASTER-DEP-PROFILE-NOT-FOUND',
      error instanceof Error ? error.message : profileDir,
    );
  });
  const endpoints: OidcEndpoints = { ...profile.manifest.oauth };
  const credentials = mockCredentials(profile.manifest.profileId);
  const transport =
    options.transport ??
    createMockTransport(profile, {
      clock,
      ...(options.faultIds === undefined ? {} : { faultIds: options.faultIds }),
    });
  return {
    depId: DINGTALK_DEP_ID,
    mode: 'mock',
    profileId: profile.manifest.profileId,
    adapter: createDingTalkAdapter({
      transport,
      endpoints,
      clock,
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: options.requestTimeoutMs }),
    }),
    credentials,
    credentialFingerprint: fingerprintOf(credentials),
    org: {
      orgId: profile.manifest.org.orgId,
      orgName: profile.manifest.org.orgName,
      rootDeptId: profile.manifest.org.rootDeptId,
      maxDepth: profile.manifest.org.maxDepth,
    },
  };
}

function resolveReal(options: ResolveIdentityOptions, clock: Clock): ResolvedIdentityDependency {
  const env = options.env ?? process.env;
  const appKey = options.appKey ?? env[APP_ID_ENV_KEY] ?? '';
  const appSecret = options.appSecret ?? env[APP_SECRET_ENV_KEY] ?? '';
  if (appKey === '' || appSecret === '') {
    throw new DependencyError('ASTER-DEP-CREDENTIAL-MISSING', '缺少 appId/appSecret');
  }
  const credentials: IdentityCredentials = { appKey, appSecret };
  const transport = options.transport ?? createFetchTransport();
  return {
    depId: DINGTALK_DEP_ID,
    mode: 'real',
    profileId: null,
    adapter: createDingTalkAdapter({
      transport,
      endpoints: { ...(options.realEndpoints ?? REAL_ENDPOINTS), clientId: appKey },
      clock,
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: options.requestTimeoutMs }),
    }),
    credentials,
    credentialFingerprint: fingerprintOf(credentials),
    org: { orgId: null, orgName: null, rootDeptId: 1, maxDepth: 8 },
  };
}

export async function resolveIdentityDependency(
  options: ResolveIdentityOptions = {},
): Promise<ResolvedIdentityDependency> {
  const env = options.env ?? process.env;
  const mode = await resolveMode(options);
  const clock = options.clock ?? systemClock;
  if (mode === 'mock' && env['ASTER_ENV'] === 'production') {
    throw new DependencyError('ASTER-DEP-MODE-ILLEGAL', '生产环境禁止使用 mock 依赖');
  }
  if (mode === 'deferred') {
    throw new DependencyError('ASTER-DEP-MODE-ILLEGAL', '身份依赖已按策略关闭');
  }
  return mode === 'mock' ? resolveMock(options, clock) : resolveReal(options, clock);
}

export class DependencyRegistry {
  constructor(private readonly options: ResolveIdentityOptions = {}) {}

  resolve(depId: typeof DINGTALK_DEP_ID): Promise<ResolvedIdentityDependency> {
    if (depId !== DINGTALK_DEP_ID) {
      throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `未知依赖 ${depId}`);
    }
    return resolveIdentityDependency(this.options);
  }
}
