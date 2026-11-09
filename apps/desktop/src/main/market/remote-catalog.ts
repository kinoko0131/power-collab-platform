/**
 * 远端市场响应校验（安全审查 H-4 整改）。
 *
 * 为什么必须在边界做 schema：网关返回目录是**不可信输入**——它同时决定 UI 展示字段、
 * 安装许可判定（`requireEntitled`）与下载描述符（`artifact.url/sha256/bytes`）。
 * 裸 `as` 转型让被攻陷/被 MITM 的市场端点直接控制写入上限（内存/磁盘 DoS）与字段形态，
 * 违反 AGENTS.md §4.2「服务端响应体一律 Zod」。
 *
 * 三条口径：
 * 1. 未知字段一律拒绝（`.strict()`）：新增字段必须先回到契约与消费方改造，不允许静默透传；
 * 2. 服务端声明的 `bytes` 上限就是宿主硬天花板（64 MiB）：超界的目录条目整体拒绝，
 *    而不是「接受声明但下载时截断」，避免宿主侧再出现第二个可被抬高的上限；
 * 3. 失败即抛既有契约错误码，不吞错、不降级为部分可用。
 *
 * 待迁移说明（本模块是临时归属）：`RemoteMarketCatalogSchema` / `RemoteMarketItemSchema` /
 * `MarketArtifactSchema` 属于跨进程契约，最终应落到 `packages/contracts/src/ipc/market.ts`
 * 的服务端侧（与 `MarketItemSchema` 并列），并由 `test:contract` 做往返用例；
 * 本轮受文件所有权限制（contracts 由他人持有），先在工作面内定义并从契约类型派生。
 *
 * 作者：Sam（@sam）
 */
import { createAppError } from '@aster/contracts';
import { z } from 'zod';

/** 宿主侧包体硬上限：与 `market-download.ts` 的默认天花板同口径，不因服务端声明而抬高 */
export const MARKET_ARTIFACT_MAX_BYTES = 64 * 1024 * 1024;

/** 单次目录响应最多接受的条目数：拒绝「百万条目」型放大响应 */
const MAX_CATALOG_ITEMS = 500;

const MarketKindSchema = z.enum(['plugin', 'skill', 'template']);
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/iu, 'sha256 必须是 64 位十六进制');

/**
 * 下载描述符：只接受同域可解析的相对/绝对地址（同域判定仍在宿主，这里只保证形态），
 * `bytes` 的 max 即是宿主天花板，声明 1e15 的条目根本进不了下载链路。
 */
export const MarketArtifactSchema = z
  .object({
    url: z.string().min(1).max(2048),
    sha256: Sha256Schema,
    bytes: z.number().int().min(0).max(MARKET_ARTIFACT_MAX_BYTES).optional(),
  })
  .strict();

export const RemoteMarketItemSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
    name: z.string().min(1).max(200),
    version: z.string().min(1).max(64),
    summary: z.string().max(500),
    // 网关对无许可要求的条目回 null，因此 null 是合法值而非缺省
    requiredLicense: z.string().max(128).nullable().optional(),
    kind: MarketKindSchema.optional(),
    updatedAt: z.string().min(1).max(64).optional(),
    artifact: MarketArtifactSchema.optional(),
  })
  .strict();

/**
 * 目录信封：`items` 必填，其余是身份网关当前会附带的已知元字段（显式列白，
 * 任何未列出的额外字段仍被 `.strict()` 拒绝）。
 */
export const RemoteMarketCatalogSchema = z
  .object({
    items: z.array(RemoteMarketItemSchema).max(MAX_CATALOG_ITEMS),
    kind: MarketKindSchema.optional(),
    total: z.number().int().min(0).max(100_000).optional(),
    entitlements: z.array(z.string().max(128)).max(1_000).optional(),
    requester: z.string().max(128).optional(),
  })
  .strict();

export type RemoteMarketItem = z.infer<typeof RemoteMarketItemSchema>;
export type MarketArtifact = z.infer<typeof MarketArtifactSchema>;

/**
 * 校验一个端点响应体并补齐 `kind`（老网关按端点省略 kind，由调用端点补上）。
 *
 * 任一条目不合规即拒绝整个端点响应：宁可市场列表不可用，也不让未校验字段进入 UI 与安装判定。
 */
export function parseMarketCatalogBody(
  body: unknown,
  fallbackKind: 'plugin' | 'skill',
  traceId: string,
): RemoteMarketItem[] {
  const parsed = RemoteMarketCatalogSchema.safeParse(body);
  if (!parsed.success) {
    throw createAppError('ASTER-MKT-INSTALL-FAILED', traceId, {
      stage: 'catalog',
      endpoint: fallbackKind,
      // 只带 issue 路径（标量拼接），不回显响应内容，避免把远端数据写进日志（AGENTS.md §7.7）
      issues: parsed.error.issues
        .slice(0, 5)
        .map((issue) => issue.path.join('.'))
        .join(','),
    });
  }
  return parsed.data.items.map((item) => ({ ...item, kind: item.kind ?? fallbackKind }));
}
