/**
 * 市场信任锚解析（安全审查 H-3 整改）。
 *
 * 为什么单独成模块：信任锚决定「哪些签名可以变成桌面里可执行的第三方代码」（AGENTS.md §7.6/§7.3），
 * 判定必须集中在一处、可被单测穷举，且不允许被装配点的「文件在不在」这类巧合左右。
 *
 * 三条硬约束：
 * 1. 打包态（production）的信任锚**一律不得从仓库内容推导**：只认外部下发的密钥环
 *    （`ASTER_MARKET_KEYRING_PATH`，或随包配置目录里的 `market-keyring.json`，由发布流水线注入）。
 *    仓库里的夹具公钥在这条路径上**根本不被读取**，因此不存在「回落到夹具」的窗口。
 * 2. 缺密钥环即 fail-closed：返回 ok:false，由组合根拒绝装配市场（安装面直接消失），
 *    绝不退回夹具，也绝不空跑「看起来已装配但无信任环」。
 * 3. 信任锚的来源必须可观测：返回值携带 `source` 与 `anchorRef`（只含文件名/密钥 id，
 *    不含绝对路径与密钥正文，AGENTS.md §7.2/§7.7），组合根据此打日志与审计事件。
 *
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { loadTrustedKeys } from '../services/updater/config-loader.js';

/** 仓库夹具密钥 id：只允许出现在 dev/test 信任锚里（安全审查 H-3） */
export const MARKET_FIXTURE_KEY_ID = 'm1-test-key';
/** 生产密钥环路径的注入键：与 `ASTER_UPDATE_BASE_URL` 同级，只以引用出现，密钥正文不进仓库 */
export const MARKET_KEYRING_ENV = 'ASTER_MARKET_KEYRING_PATH';
/** 随包配置目录下的默认密钥环文件名（发布流水线写入，仓库不提交其内容） */
export const MARKET_KEYRING_FILENAME = 'market-keyring.json';
/** 打包态本地安装源目录的注入键：未配置即不装配市场 */
export const MARKET_CATALOG_DIR_ENV = 'ASTER_MARKET_CATALOG_DIR';

export type MarketTrustSource = 'production-keyring' | 'dev-fixture';

export type MarketTrustDenyReason =
  /** 打包态但既没有 env 路径也没有随包配置目录：信任锚无从取得 */
  | 'keyring-unconfigured'
  /** 配置了路径而文件不存在：视为流水线未注入，拒绝而不是回落 */
  | 'keyring-missing'
  /** 密钥环存在但没有一条可用公钥：空信任环等价于无信任锚 */
  | 'keyring-empty'
  /** 夹具公钥文件缺失（仅影响 dev 路径的可用性） */
  | 'fixture-missing';

export type MarketTrustResolution =
  | {
      readonly ok: true;
      readonly source: MarketTrustSource;
      /** 可观测引用：只到文件名与密钥 id 级别，不含路径与密钥正文 */
      readonly anchorRef: string;
      readonly keyIds: readonly string[];
      readonly trustedKeys: Readonly<Record<string, string>>;
    }
  | {
      readonly ok: false;
      readonly source: MarketTrustSource;
      readonly reason: MarketTrustDenyReason;
      readonly anchorRef: string;
    };

export interface MarketTrustDeps {
  /** 打包态判定：true 时禁止使用仓库夹具 */
  readonly packaged: boolean;
  /** 环境变量快照（测试注入，避免依赖真实 process.env） */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 随包配置目录（external-deps 清单所在目录）；null 表示未找到清单 */
  readonly configDir: string | null;
  /** 仓库夹具公钥路径 */
  readonly fixtureKeyPath: string;
  readonly fileExists?: (path: string) => boolean;
  readonly readFixtureKey?: (path: string) => string | null;
  readonly readKeyring?: (path: string) => readonly { keyId: string; publicKeyPem: string }[];
}

/**
 * 解析出本次运行真正生效的市场信任锚。
 *
 * 判定顺序即安全顺序：先分「打包态/开发态」，再谈文件存在性，任何一步不满足都返回拒绝。
 */
export function resolveMarketTrustAnchor(deps: MarketTrustDeps): MarketTrustResolution {
  const exists = deps.fileExists ?? existsSync;
  const readKeyring = deps.readKeyring ?? ((path: string) => loadTrustedKeys(path));
  const readFixtureKey =
    deps.readFixtureKey ??
    ((path: string) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    });

  if (deps.packaged) {
    const keyringPath = resolveProductionKeyringPath(deps.env, deps.configDir);
    if (keyringPath === null) {
      return deny('production-keyring', 'keyring-unconfigured');
    }
    if (!exists(keyringPath)) {
      return deny('production-keyring', 'keyring-missing', refOf(keyringPath));
    }
    const keys = readKeyring(keyringPath);
    const trustedKeys: Record<string, string> = {};
    for (const key of keys) {
      if (key.keyId === '' || key.publicKeyPem === '') continue;
      trustedKeys[key.keyId] = key.publicKeyPem;
    }
    if (Object.keys(trustedKeys).length === 0) {
      return deny('production-keyring', 'keyring-empty', refOf(keyringPath));
    }
    return {
      ok: true,
      source: 'production-keyring',
      anchorRef: refOf(keyringPath),
      keyIds: Object.keys(trustedKeys).sort(),
      trustedKeys,
    };
  }

  // 开发/联调态才允许夹具：路径不存在时同样返回拒绝，让装配点如实消失而非半装配
  const fixturePem = readFixtureKey(deps.fixtureKeyPath);
  if (fixturePem === null || fixturePem.trim() === '') {
    return deny('dev-fixture', 'fixture-missing', refOf(deps.fixtureKeyPath));
  }
  return {
    ok: true,
    source: 'dev-fixture',
    anchorRef: refOf(deps.fixtureKeyPath),
    keyIds: [MARKET_FIXTURE_KEY_ID],
    trustedKeys: { [MARKET_FIXTURE_KEY_ID]: fixturePem },
  };
}

/**
 * 生产密钥环路径：env 显式给定优先（内网部署常用），否则落在随包配置目录。
 * env 里的相对路径按配置目录解析，禁止逃逸到任意目录以外的语义（就是拼接，不做符号链接展开）。
 */
export function resolveProductionKeyringPath(
  env: Readonly<Record<string, string | undefined>>,
  configDir: string | null,
): string | null {
  const fromEnv = env[MARKET_KEYRING_ENV]?.trim();
  if (fromEnv !== undefined && fromEnv !== '') {
    return isAbsolute(fromEnv) ? fromEnv : configDir === null ? null : resolve(configDir, fromEnv);
  }
  return configDir === null ? null : join(configDir, MARKET_KEYRING_FILENAME);
}

/** 日志/审计用的锚引用：只保留文件名，避免把完整路径写进日志（AGENTS.md §7.7） */
function refOf(path: string): string {
  return basename(path);
}

function deny(
  source: MarketTrustSource,
  reason: MarketTrustDenyReason,
  anchorRef = 'unconfigured',
): MarketTrustResolution {
  return { ok: false, source, reason, anchorRef };
}

/**
 * 本地目录型安装源（M1 遗留端口）的收口：夹具目录只服务于开发/联调。
 *
 * 为什么一起管：信任锚换成生产密钥环后，若仍允许 `examples/` 目录当安装源，
 * 打包产物里那个目录要么不存在（安装随机失败），要么被误随包分发（等于把夹具当内容）。
 * 因此打包态必须显式配置安装源，缺失即 fail-closed。
 */
export function resolveMarketInstallSource(input: {
  readonly packaged: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fixtureCatalogDir: string;
  readonly fileExists?: (path: string) => boolean;
}): { readonly ok: true; readonly dir: string } | { readonly ok: false; readonly reason: string } {
  const exists = input.fileExists ?? existsSync;
  if (!input.packaged) {
    return exists(input.fixtureCatalogDir)
      ? { ok: true, dir: input.fixtureCatalogDir }
      : { ok: false, reason: 'fixture-catalog-missing' };
  }
  const configured = input.env[MARKET_CATALOG_DIR_ENV]?.trim();
  if (configured === undefined || configured === '') {
    return { ok: false, reason: 'catalog-unconfigured' };
  }
  const dir = isAbsolute(configured) ? configured : resolve(configured);
  return exists(dir) ? { ok: true, dir } : { ok: false, reason: 'catalog-missing' };
}
