/**
 * 市场装配收口（安全审查 H-3 的装配层）。
 *
 * 为什么单独成文件：装配判定必须是纯函数才可被单测穷举——「打包态 + 夹具都在 + 两个 env
 * 都配好」这种组合正是原实现放行的地方（`index.ts` 只看文件存在，不看运行形态）。
 * 把它从 Electron 组合根里搬出来，`packaged` 就成为一个可断言的输入而不是环境巧合。
 *
 * 口径：
 * 1. 信任锚与安装源全部经 `market-trust.ts` 判定，任何一步拒绝 → 返回 `options: undefined`，
 *    市场整体不接线（fail-closed），绝不回落夹具；
 * 2. 生效锚必须可观测：返回结构化日志条目（由组合根落 logger），字段只到文件名与密钥 id 级别，
 *    不含路径与密钥正文（AGENTS.md §7.2/§7.7）；
 * 3. 本模块不 import electron，因此可以在 Node 环境下直接测。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import type { MarketAdapterOptions } from '../host/index.js';
import {
  resolveMarketInstallSource,
  resolveMarketTrustAnchor,
  type MarketTrustResolution,
} from './market-trust.js';

export interface MarketWiringLog {
  readonly level: 'info' | 'warn';
  readonly event: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface MarketWiringInput {
  /** 运行形态唯一口径（`services/runtime-mode.isPackagedRun`），禁止在本模块再判一次 */
  readonly packaged: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 随包配置目录：生产密钥环的默认落点 */
  readonly configDir: string;
  readonly fixtureKeyPath: string;
  readonly fixtureCatalogDir: string;
  readonly installRoot: string;
  readonly auditFile: string;
  /** 未配置 ASTER_MARKET_ALLOWED_FILE_ROOTS 时的默认授权根（用户「文稿」目录） */
  readonly appDocumentsDir: string;
  readonly tokenProvider: () => string | null;
  readonly fileExists?: (target: string) => boolean;
  readonly readFixtureKey?: (target: string) => string | null;
  readonly readKeyring?: (target: string) => readonly { keyId: string; publicKeyPem: string }[];
}

export interface MarketWiringResult {
  /** undefined = 市场不接线（缺许可配置、缺信任锚或缺安装源） */
  readonly options: MarketAdapterOptions | undefined;
  readonly logs: readonly MarketWiringLog[];
}

export function buildMarketWiring(input: MarketWiringInput): MarketWiringResult {
  const logs: MarketWiringLog[] = [];
  const gatewayBaseUrl = input.env['ASTER_IDP_GATEWAY_BASE_URL'];
  // 审计上报必须同时配置后台地址；缺任一项则市场整体不接线，避免出现无中心证据的操作
  const adminBaseUrl = input.env['ASTER_ADMIN_BASE_URL'];
  if (gatewayBaseUrl === undefined || adminBaseUrl === undefined) {
    return { options: undefined, logs };
  }

  const trust = resolveMarketTrustAnchor({
    packaged: input.packaged,
    env: input.env,
    configDir: input.configDir,
    fixtureKeyPath: input.fixtureKeyPath,
    ...(input.fileExists === undefined ? {} : { fileExists: input.fileExists }),
    ...(input.readFixtureKey === undefined ? {} : { readFixtureKey: input.readFixtureKey }),
    ...(input.readKeyring === undefined ? {} : { readKeyring: input.readKeyring }),
  });
  logs.push(...trustLogs(trust));
  const installSource = resolveMarketInstallSource({
    packaged: input.packaged,
    env: input.env,
    fixtureCatalogDir: input.fixtureCatalogDir,
    ...(input.fileExists === undefined ? {} : { fileExists: input.fileExists }),
  });
  if (!installSource.ok) {
    logs.push({
      level: 'warn',
      event: 'market.install_source_unavailable',
      fields: { reason: installSource.reason },
    });
  }
  if (!trust.ok || !installSource.ok) {
    return { options: undefined, logs };
  }

  // 文件入参授权根：ASTER_MARKET_ALLOWED_FILE_ROOTS（path.delimiter 分隔），缺省为「文稿」目录
  const configuredRoots = (input.env['ASTER_MARKET_ALLOWED_FILE_ROOTS'] ?? '')
    .split(path.delimiter)
    .map((root) => root.trim())
    .filter((root) => root !== '');
  const allowedFileRoots = configuredRoots.length > 0 ? configuredRoots : [input.appDocumentsDir];

  return {
    options: {
      gatewayBaseUrl,
      adminBaseUrl,
      tokenProvider: input.tokenProvider,
      installRoot: input.installRoot,
      catalogSourceDir: installSource.dir,
      auditFile: input.auditFile,
      allowedFileRoots,
      trustedKeys: trust.trustedKeys,
    },
    logs,
  };
}

/** 信任锚生效与否都要留痕：日志里能读出「本次到底认的是哪把锚」 */
function trustLogs(trust: MarketTrustResolution): readonly MarketWiringLog[] {
  if (trust.ok) {
    return [
      {
        level: 'info',
        event: 'market.anchor',
        fields: {
          source: trust.source,
          ref: trust.anchorRef,
          keyIds: trust.keyIds.join(','),
        },
      },
    ];
  }
  return [
    {
      level: 'warn',
      event: 'market.anchor_unavailable',
      fields: { source: trust.source, reason: trust.reason, ref: trust.anchorRef },
    },
  ];
}
