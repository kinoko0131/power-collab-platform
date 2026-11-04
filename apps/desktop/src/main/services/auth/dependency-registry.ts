/**
 * 依赖注册表：唯一的 mode → Adapter 装配点（spec/30 §2.3）。
 *
 * 待裁：spec/30 §2.3 仍写单值 `mode`，本实现按 `modes`（按环境映射）。
 * 不得单方改回单值——那会让开发与生产共用同一模式；冲突已提交集成方裁决。
 *
 * 解析优先级（spec/31 §2.2）：显式 mode > 环境变量 > 策略 > 设置 > 配置清单 > 默认。
 * 业务代码只拿 `{ mode, adapter, credentials }`，不再判断 mock/real。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { isPackagedRun } from '../runtime-mode.js';
import { DependencyError, isDependencyError } from './dependency-errors.js';
import { loadIdentityProfile } from './fixture-profile.js';
import { GATEWAY_BASE_URL_ENV } from './gateway-client.js';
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
  /** 登录流程：生产恒为 device-code；loopback 仅开发验证路径 */
  readonly flow?: 'loopback' | 'device-code';
  /** 非空即设备码模式：所有登录/刷新走该网关，桌面端不再直连钉钉 */
  readonly gatewayBaseUrl?: string | null;
  readonly org: {
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly rootDeptId: number;
    readonly maxDepth: number;
  };
}

/** 环境/运行形态审计事件的码值（fail-closed，不降级到 mock） */
export type DepEnvWarnCode = 'ASTER-DEP-ENV-IGNORED' | 'ASTER-DEP-PACKAGED-UNKNOWN';

/** 环境/运行形态相关审计事件（fail-closed，不降级到 mock） */
export interface DepEnvWarnEvent {
  readonly code: DepEnvWarnCode;
  readonly message: string;
  readonly envName: 'production';
  readonly explicitEnv?: string;
}

export interface ResolveIdentityOptions {
  readonly mode?: DepMode;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * 运行形态：`app.isPackaged && !process.defaultApp` 才是已打包，按 production 解析。
   * 未注入时读取 Electron 运行形态；**不可判定一律按已打包处理（fail-closed）并记 warn**。
   */
  readonly isPackaged?: boolean;
  /** 审计出口；默认写 stderr（单行 JSON），生产应注入正式审计通道 */
  readonly onWarn?: (event: DepEnvWarnEvent) => void;
  readonly policyMode?: DepMode;
  readonly settingsMode?: DepMode;
  readonly manifestMode?: DepMode;
  readonly defaultMode?: DepMode;
  readonly appKey?: string;
  readonly appSecret?: string;
  /** 网关基址；未注入时读 GATEWAY_BASE_URL_ENV（生产必填） */
  readonly gatewayBaseUrl?: string;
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

/**
 * 读取 manifest 的 mode。
 *
 * `required=true`（打包态已配置清单路径）时，缺失/损坏一律 fail-closed：
 * 抛 `ASTER-DEP-CONTRACT-MISMATCH`，绝不静默回落到 real —— 否则「清单没随包分发」
 * 会伪装成「生产正常解析」，登录在运行时才以凭证缺失的形式爆炸。
 */
async function readManifestMode(
  file: string | undefined,
  envName: string,
  required: boolean,
): Promise<DepMode | undefined> {
  if (file === undefined) return undefined;
  const missing = (detail: string): undefined => {
    if (!required) return undefined;
    throw new DependencyError(
      'ASTER-DEP-CONTRACT-MISMATCH',
      `配置清单缺失/损坏: ${file}（${detail}）`,
    );
  };
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return missing('根节点非对象');
    // 唯一结构（spec/30 §2.2 的依赖描述列表）：顶层 deps[]，按 depId 索引
    const deps = (parsed as Record<string, unknown>)['deps'];
    if (!Array.isArray(deps)) return missing('缺少 deps[]');
    const entry = deps.find(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' &&
        item !== null &&
        (item as Record<string, unknown>)['depId'] === DINGTALK_DEP_ID,
    );
    if (entry === undefined) return missing(`缺少 ${DINGTALK_DEP_ID}`);
    const record = entry;
    // 实现按 `modes`（按环境映射）；spec/30 §2.3 单值 `mode` 待修订，由集成方裁决，
    // 此处不得改成单值：那会让 development 与 production 只能共用一个模式。
    // 推荐写法：按环境给出 modes 映射，避免把单一 mode 写死导致生产误用 mock。
    const modes = record['modes'];
    if (typeof modes === 'object' && modes !== null) {
      const map = modes as Record<string, unknown>;
      // spec/30 规则 5（终局规则）：production 或 default 为 mock 一律静态拒绝，
      // 与 envName、是否打包无关；必须在解析期 fail-closed，不能依赖运行期 mode 判定。
      const declaredProduction = parseMode(
        typeof map['production'] === 'string' ? map['production'] : undefined,
        file,
      );
      const declaredDefault = parseMode(
        typeof map['default'] === 'string' ? map['default'] : undefined,
        file,
      );
      if (declaredProduction === 'mock' || declaredDefault === 'mock') {
        throw new DependencyError(
          'ASTER-DEP-MODE-ILLEGAL',
          `${file}: production/default 禁止使用 mock（spec/30 规则 5）`,
        );
      }
      const scoped = map[envName] ?? map['default'];
      // fail-closed：环境与 default 都未命中时兜底 real，绝不允许回落到 mock
      return parseMode(typeof scoped === 'string' ? scoped : undefined, file) ?? 'real';
    }
    const mode = record['mode'];
    if (typeof mode === 'string') return parseMode(mode, file);
    return missing('缺少 mode/modes');
  } catch (error) {
    if (isDependencyError(error)) throw error;
    return missing(error instanceof Error ? error.message : String(error));
  }
}

/**
 * 环境判定由运行形态决定，不由 ASTER_ENV 缺省值决定：
 * 已打包恒为 production（即使显式给了 development 也不得降级），未打包才看 ASTER_ENV。
 */
export function resolveEnvName(explicitEnv: string | undefined, isPackaged: boolean): string {
  return isPackaged ? 'production' : (explicitEnv ?? 'development');
}

/** 读取 Electron 运行形态；不可判定（模块缺失/mock 替身/app 未就绪）由调用方按 fail-closed 处理 */
async function detectPackagedState(): Promise<{ known: boolean; packaged: boolean }> {
  try {
    const electron = (await import('electron')) as unknown as {
      app?: { isPackaged?: boolean };
    };
    const value = electron.app?.isPackaged;
    // 与组合根同一口径：直启时 app.isPackaged 也为 true，必须叠加 process.defaultApp
    return typeof value === 'boolean'
      ? { known: true, packaged: isPackagedRun({ isPackaged: value }, process.defaultApp) }
      : { known: false, packaged: false };
  } catch {
    return { known: false, packaged: false };
  }
}

async function resolveMode(
  options: ResolveIdentityOptions,
  envName: string,
  isPackaged: boolean,
): Promise<DepMode> {
  const env = options.env ?? process.env;
  const envMode = parseMode(env[MODE_ENV_KEY], MODE_ENV_KEY);
  // 显式来源优先：命中即返回，避免清单缺失把已被显式覆盖的场景误判为故障
  const explicit = options.mode ?? envMode ?? options.policyMode ?? options.settingsMode;
  if (explicit !== undefined) return explicit;
  // 打包态已配置清单路径时，清单是启动硬依赖：缺失/损坏必须 fail-closed
  const configMode = await readManifestMode(options.configManifestPath, envName, isPackaged);
  // 兜底按环境区分：production 兜底 real（fail-closed，生产绝不静默用假身份源）；
  // 非生产（development/test）兜底 mock，保证无 manifest、无凭证的裸开发也能跑通登录
  const fallbackMode: DepMode = envName === 'production' ? 'real' : 'mock';
  return configMode ?? options.manifestMode ?? options.defaultMode ?? fallbackMode;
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
    flow: 'loopback',
    gatewayBaseUrl: null,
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

function resolveReal(
  options: ResolveIdentityOptions,
  clock: Clock,
  envName: string,
): ResolvedIdentityDependency {
  const env = options.env ?? process.env;
  // 第一判定：网关模式。命中即返回，**后续密钥读取行永不执行**（生产不持有钉钉凭证）。
  const gatewayBaseUrl = options.gatewayBaseUrl ?? env[GATEWAY_BASE_URL_ENV] ?? '';
  if (gatewayBaseUrl !== '') {
    const credentials: IdentityCredentials = { appKey: '', appSecret: '' };
    return {
      depId: DINGTALK_DEP_ID,
      mode: 'real',
      profileId: null,
      flow: 'device-code',
      gatewayBaseUrl: gatewayBaseUrl.replace(/\/+$/u, ''),
      // 设备码模式下 adapter 不参与登录/刷新；保留占位仅满足类型，不代表可直连钉钉
      adapter: createDingTalkAdapter({
        transport: options.transport ?? createFetchTransport(),
        endpoints: { ...(options.realEndpoints ?? REAL_ENDPOINTS), clientId: '' },
        clock,
      }),
      credentials,
      credentialFingerprint: fingerprintOf(credentials),
      org: { orgId: null, orgName: null, rootDeptId: 1, maxDepth: 8 },
    };
  }
  // 生产必须走网关：缺配置一律 fail-closed，不回落本机回环（回环端口无法登记）
  if (envName === 'production') {
    throw new DependencyError(
      'ASTER-DEP-CONTRACT-MISMATCH',
      `生产缺少 ${GATEWAY_BASE_URL_ENV}（桌面端不得直连钉钉）`,
    );
  }
  // 以下仅开发态：loopback 验证路径才读取钉钉凭证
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
    flow: 'loopback',
    gatewayBaseUrl: null,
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
  const warn = (event: DepEnvWarnEvent): void => {
    if (options.onWarn === undefined) {
      // 默认审计出口：stderr 单行 JSON（生产应注入正式审计通道）
      process.stderr.write(`${JSON.stringify(event)}\n`);
      return;
    }
    options.onWarn(event);
  };

  let isPackaged: boolean;
  if (options.isPackaged === undefined) {
    const detected = await detectPackagedState();
    if (detected.known) {
      isPackaged = detected.packaged;
    } else {
      // fail-closed：运行形态不可判定时按已打包（production）处理。
      // 生产误判成 mock 会静默走假身份源；开发误判成 production 会立刻报错，可被立即发现。
      isPackaged = true;
      warn({
        code: 'ASTER-DEP-PACKAGED-UNKNOWN',
        message: '无法判定 app.isPackaged，按已打包（production）处理',
        envName: 'production',
      });
    }
  } else {
    isPackaged = options.isPackaged;
  }

  const explicitEnv = env['ASTER_ENV'];
  const envName = resolveEnvName(explicitEnv, isPackaged);
  if (isPackaged && explicitEnv !== undefined && explicitEnv !== 'production') {
    // 已打包但显式给了非 production：忽略并要求审计，不允许借机降级到 mock
    warn({
      code: 'ASTER-DEP-ENV-IGNORED',
      message: `已打包应用忽略 ASTER_ENV=${explicitEnv}，按 production 解析`,
      envName: 'production',
      explicitEnv,
    });
  }
  const mode = await resolveMode(options, envName, isPackaged);
  const clock = options.clock ?? systemClock;
  // 终局守卫：与来源无关，生产解析出 mock 一律 fail-closed
  if (envName === 'production' && mode === 'mock') {
    throw new DependencyError('ASTER-DEP-MODE-ILLEGAL', '生产环境禁止使用 mock 依赖');
  }
  if (mode === 'deferred') {
    throw new DependencyError('ASTER-DEP-MODE-ILLEGAL', '身份依赖已按策略关闭');
  }
  return mode === 'mock' ? resolveMock(options, clock) : resolveReal(options, clock, envName);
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
