/**
 * 市场 IPC 通道：list / install / invoke / detail / uninstall / update / setEnabled / events。
 *
 * 覆盖"许可过滤后的列表 → 验签安装 → 带文件入参调用 → 详情/卸载/更新/启停"闭环；
 * events 是推送面：订阅后主进程把安装/更新/卸载/启停变化直接下发，renderer 不轮询。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

const IPC_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

/** 未安装/已禁用/许可失效等"不允许执行"的情形统一按拒绝处理（spec/47 §3.4.5） */
const IPC_DENIED = 'ASTER-IPC-DENIED' as const;

const MARKET_ERRORS = [
  ...IPC_ERRORS,
  // 未安装/已禁用/许可失效：按拒绝处理，不伪装成宿主启动失败
  IPC_DENIED,
  // 以下 9 个全部来自 spec/47 §6.4 码表（M1 实际触达子集）
  'ASTER-MKT-NOT-ENTITLED',
  'ASTER-MKT-UNSIGNED-REJECTED',
  'ASTER-MKT-INTEGRITY-MISMATCH',
  'ASTER-MKT-KEY-UNKNOWN',
  'ASTER-MKT-INSTALL-FAILED',
  'ASTER-MKT-HOST-START-REJECTED',
  'ASTER-MKT-FILE-NOT-GRANTED',
  'ASTER-MKT-FILE-REJECTED',
  'ASTER-MKT-PLUGIN-ERROR',
  // v0.13：skill 无进程可调用，错用 market.invoke 必须独立报码（不复用 HOST-START-REJECTED）
  'ASTER-MKT-SKILL-NOT-EXECUTABLE',
  // 列表依赖网关会话；未登录或会话失效按身份域失败码透出
  'AUTH-2002',
  'AUTH-2006',
] as const;

/** 市场条目类型：三类资产共用同一列表，renderer 必须按 kind 分流 */
export const MarketItemKindSchema = z.enum(['plugin', 'skill', 'template']);

/** 已安装插件可由本地 manifest 回填的声明式命令（M1 只做选择与回显） */
export const MarketCommandSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
});

export const MarketItemSchema = z
  .object({
    packageId: z.string().min(1),
    /** 资产类型；schema 默认 strip 未知字段，缺 kind 会让 renderer 无法分流 */
    kind: MarketItemKindSchema,
    name: z.string().min(1),
    version: z.string().min(1),
    summary: z.string(),
    installed: z.boolean(),
    installedVersion: z.string().nullable(),
    /**
     * 网关下发的许可键（如 `license.pro`）。可选：缺省表示公开条目，无需许可；
     * 登录态不足时网关可能不下发，UI 按「无许可标记」处理，不视为错误。
     */
    requiredLicense: z.string().optional(),
    /** 只有已安装条目能回填声明式命令列表；未安装条目不得携带此字段 */
    commands: z.array(MarketCommandSchema).optional(),
  })
  // 命令只来自本地已验签 manifest，未安装条目携带即为契约违约
  .refine((item) => item.installed || item.commands === undefined, {
    message: '未安装条目不得携带 commands',
    path: ['commands'],
  });

export const marketList = defineIpcChannel({
  name: 'aster.v1.market.list',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ items: z.array(MarketItemSchema) }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 20_000,
  permission: 'market.read',
  idempotent: true,
});

export const marketInstall = defineIpcChannel({
  name: 'aster.v1.market.install',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
  }),
  response: z.object({
    packageId: z.string().min(1),
    version: z.string().min(1),
    digest: z.string().min(1),
    keyId: z.string().min(1),
    alreadyInstalled: z.boolean(),
    auditEventId: z.string().min(1),
  }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 30_000,
  permission: 'market.write',
  idempotent: true,
});

export const marketInvoke = defineIpcChannel({
  name: 'aster.v1.market.invoke',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
    commandId: z.string().min(1),
    // 普通参数与文件参数分离：文件路径只接受主进程放行根内的绝对路径
    params: z.record(z.unknown()).optional(),
    files: z.record(z.string().min(1)).optional(),
  }),
  response: z.object({
    invokeId: z.string().min(1),
    result: z.unknown(),
    snapshot: z
      .object({
        // 只回逻辑相对路径与摘要：绝对路径与正文预览不出主进程（spec/47 §3.4.6）
        relPath: z.string().min(1),
        bytes: z.number().int().min(0),
        sha256: z.string().min(1),
      })
      .nullable(),
    auditEventId: z.string().min(1),
    durationMs: z.number().int().min(0),
  }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 60_000,
  permission: 'market.invoke',
  idempotent: false,
});

/**
 * 详情命令元数据（spec/47 §3.4.5）：renderer 只渲染，不自行拼装。
 * exposure 在 P0 只允许 detail；visible 由主进程按安装/启用状态判定。
 */
export const MarketDetailCommandSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  exposure: z.literal('detail'),
  visible: z.boolean(),
  inputSchema: z.record(z.unknown()).optional(),
});

/**
 * `market.detail` 返回值：已安装时来自本地已验签 manifest（digest/keyId 是落盘证据）；
 * 未安装时只回网关条目，digest/keyId/integrityHash/entry/commands 一律为 null/空。
 */
export const MarketDetailSchema = z.object({
  packageId: z.string().min(1),
  kind: MarketItemKindSchema,
  name: z.string().min(1),
  version: z.string().min(1),
  summary: z.string(),
  publisher: z.string().min(1).nullable(),
  installed: z.boolean(),
  installedVersion: z.string().min(1).nullable(),
  enabled: z.boolean(),
  /** 来源：本地已安装清单（local）优先，其次网关目录（gateway） */
  source: z.enum(['gateway', 'local']),
  digest: z.string().min(1).nullable(),
  keyId: z.string().min(1).nullable(),
  integrityHash: z.string().min(1).nullable(),
  entry: z.string().min(1).nullable(),
  /** 由命令 inputSchema 推导的声明式能力标签（当前最小清单无独立 permissions 字段） */
  permissions: z.array(z.string().min(1)),
  commands: z.array(MarketDetailCommandSchema),
});

export const marketDetail = defineIpcChannel({
  name: 'aster.v1.market.detail',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
  }),
  response: MarketDetailSchema,
  errorCodes: MARKET_ERRORS,
  timeoutMs: 10_000,
  permission: 'market.read',
  idempotent: true,
});

export const marketUninstall = defineIpcChannel({
  name: 'aster.v1.market.uninstall',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
  }),
  response: z.object({
    packageId: z.string().min(1),
    removedVersions: z.array(z.string().min(1)),
    auditEventId: z.string().min(1),
  }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 20_000,
  permission: 'market.write',
  idempotent: true,
});

export const marketUpdate = defineIpcChannel({
  name: 'aster.v1.market.update',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
  }),
  response: z.object({
    packageId: z.string().min(1),
    fromVersion: z.string().min(1).nullable(),
    toVersion: z.string().min(1),
    /** false 表示市场版本不高于已安装版本，未做任何落盘动作 */
    updated: z.boolean(),
    auditEventId: z.string().min(1),
  }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 60_000,
  permission: 'market.write',
  idempotent: true,
});

/** 单通道启停：enabled=false 即禁用，避免 enable/disable 两套语义漂移 */
export const marketSetEnabled = defineIpcChannel({
  name: 'aster.v1.market.setEnabled',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
    enabled: z.boolean(),
  }),
  response: z.object({
    packageId: z.string().min(1),
    enabled: z.boolean(),
    auditEventId: z.string().min(1),
  }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 10_000,
  permission: 'market.write',
  idempotent: true,
});

/**
 * 真实下载安装（spec/47 §6.4 + spec/57）：
 * 只接受服务端目录下发的下载地址（请求体不含 url，避免渲染层诱导任意下载）；
 * 主进程流式落盘 → sha256 校验 → 解包到临时目录 → 宿主验签后原子替换。
 */
export const marketDownload = defineIpcChannel({
  name: 'aster.v1.market.download',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().min(1),
  }),
  response: z.object({
    packageId: z.string().min(1),
    version: z.string().min(1),
    digest: z.string().min(1),
    keyId: z.string().min(1),
    /** 下载包体实算 sha256（与目录声明值比对通过后才安装） */
    artifactSha256: z.string().min(1),
    bytes: z.number().int().min(0),
    alreadyInstalled: z.boolean(),
    auditEventId: z.string().min(1),
  }),
  errorCodes: MARKET_ERRORS,
  timeoutMs: 120_000,
  permission: 'market.write',
  idempotent: true,
});

/**
 * 市场变化推送（spec/47 §6.3：推送类通道，进度不单开通道）。
 * 请求体只用于建立订阅，响应给订阅 ID；事件体经同一通道名由主进程 send。
 */
export const MarketChangeEventSchema = z.object({
  eventId: z.string().min(1),
  type: z.enum(['installed', 'updated', 'uninstalled', 'enabled', 'disabled']),
  packageId: z.string().min(1),
  version: z.string().min(1).nullable(),
  at: z.number().int().min(0),
});

export type MarketChangeEvent = z.infer<typeof MarketChangeEventSchema>;

export const marketEvents = defineIpcChannel({
  name: 'aster.v1.market.events',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ subscriptionId: z.string().min(1) }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', IPC_DENIED, 'ASTER-INTERNAL'],
  timeoutMs: 3_000,
  permission: 'market.read',
  idempotent: false,
});
