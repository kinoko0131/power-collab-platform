/**
 * 市场 IPC 通道（M1 最小三通道：list / install / invoke）。
 *
 * 只覆盖"许可过滤后的列表 → 验签安装 → 带文件入参调用"这条闭环；
 * detail / download / events / uninstall 仍按 spec/47 规划留给后续里程碑。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

const IPC_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

const MARKET_ERRORS = [
  ...IPC_ERRORS,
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
