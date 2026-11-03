/**
 * 桌面端市场宿主（M1 最小实现）。
 *
 * 列表走身份网关 `/market/plugins`（网关按组织许可过滤，客户端不自行放宽）；
 * 安装与调用交给 extension-host；令牌只在主进程内存中使用，不下发给渲染进程。
 *
 * 作者：Sam（@sam）
 */
import {
  createAppError,
  marketInstall,
  marketInvoke,
  marketList,
  type ErrorCode,
} from '@aster/contracts';
import {
  ExtensionHost,
  ExtensionHostError,
  type InstalledPlugin,
  type InvokeResult,
} from '@aster/extension-host';
import type { z } from 'zod';

export interface MarketHostOptions {
  readonly gatewayBaseUrl: string;
  /** 主进程会话令牌读取；未登录返回 null */
  readonly tokenProvider: () => string | null;
  readonly extensionHost: ExtensionHost;
  /** M1 安装源：本地目录型插件包；真实市场下载链路留到后续里程碑 */
  readonly catalogSourceDir: string;
  readonly timeoutMs?: number;
}

interface RemoteMarketItem {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly summary: string;
  readonly requiredLicense?: string | null;
}

export interface MarketHost {
  list(
    input: z.infer<typeof marketList.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketList.response>>;
  install(
    input: z.infer<typeof marketInstall.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketInstall.response>>;
  invoke(
    input: z.infer<typeof marketInvoke.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketInvoke.response>>;
}

/** extension-host 错误码与契约域的映射；未知错误一律归到调用失败 */
function mapHostError(error: unknown, traceId: string): unknown {
  if (error instanceof ExtensionHostError) {
    return createAppError(error.code as ErrorCode, traceId);
  }
  return createAppError('ASTER-MKT-PLUGIN-ERROR', traceId);
}

export function createMarketHost(options: MarketHostOptions): MarketHost {
  const base = options.gatewayBaseUrl.replace(/\/+$/u, '');
  const timeoutMs = options.timeoutMs ?? 20_000;

  async function fetchItems(traceId: string, signal: AbortSignal): Promise<RemoteMarketItem[]> {
    const token = options.tokenProvider();
    if (token === null) {
      throw createAppError('AUTH-2006', traceId);
    }
    let response: Response;
    try {
      response = await fetch(`${base}/market/plugins`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch {
      throw createAppError('AUTH-2002', traceId);
    }
    if (response.status === 401 || response.status === 403) {
      throw createAppError('AUTH-2006', traceId);
    }
    if (!response.ok) {
      throw createAppError('AUTH-2002', traceId);
    }
    const body = (await response.json()) as { items?: RemoteMarketItem[] };
    return body.items ?? [];
  }

  /**
   * install 与 invoke 的唯一许可判定入口。
   * 网关 `/market/plugins` 已按组织许可过滤，条目不可见即视为无许可；
   * 两条路径共用此处，避免出现“安装被拒但调用仍可执行”的绕过。
   */
  async function requireEntitled(
    traceId: string,
    packageId: string,
    signal: AbortSignal,
  ): Promise<RemoteMarketItem> {
    const remote = await fetchItems(traceId, signal);
    const target = remote.find((item) => item.id === packageId);
    if (target === undefined) {
      // 不可见 = 当前组织无许可或条目不存在，不区分以免泄露目录
      throw createAppError('ASTER-MKT-NOT-ENTITLED', traceId);
    }
    return target;
  }

  function installedFor(
    installed: readonly InstalledPlugin[],
    packageId: string,
  ): InstalledPlugin | undefined {
    return installed.find((item) => item.packageId === packageId);
  }

  return {
    async list(input, signal) {
      const [remote, installed] = await Promise.all([
        fetchItems(input.traceId, signal),
        options.extensionHost.list(),
      ]);
      return {
        items: remote.map((item) => {
          const local = installedFor(installed, item.id);
          return {
            packageId: item.id,
            name: item.name,
            version: item.version,
            summary: item.summary,
            installed: local !== undefined,
            installedVersion: local?.version ?? null,
            // 公开条目没有许可键（网关可能回 null 或省略），统一按省略处理，不用 null 顶替 optional
            ...(typeof item.requiredLicense !== 'string'
              ? {}
              : { requiredLicense: item.requiredLicense }),
            // 命令列表只从本地已验签 manifest 读取，未安装条目无法提供
            ...(local === undefined
              ? {}
              : { commands: local.manifest.commands.map(({ id, title }) => ({ id, title })) }),
          };
        }),
      };
    },

    async install(input, signal) {
      await requireEntitled(input.traceId, input.packageId, signal);
      try {
        const result = await options.extensionHost.install(options.catalogSourceDir);
        if (result.packageId !== input.packageId) {
          throw createAppError('ASTER-MKT-INSTALL-FAILED', input.traceId);
        }
        return {
          packageId: result.packageId,
          version: result.version,
          digest: result.digest,
          keyId: result.keyId,
          alreadyInstalled: result.alreadyInstalled,
          auditEventId: result.auditEventId,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },

    async invoke(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      // P0b-AC-14：无许可用户直接调用必须回 ASTER-MKT-NOT-ENTITLED，且不得进入插件宿主
      await requireEntitled(input.traceId, input.packageId, signal);
      try {
        const result: InvokeResult = await options.extensionHost.invoke({
          packageId: input.packageId,
          commandId: input.commandId,
          ...(input.params === undefined ? {} : { params: input.params }),
          ...(input.files === undefined ? {} : { files: input.files }),
        });
        return {
          invokeId: result.invokeId,
          result: result.result,
          snapshot:
            result.snapshot === null
              ? null
              : {
                  path: result.snapshot.path,
                  bytes: result.snapshot.bytes,
                  sha256: result.snapshot.sha256,
                  preview: result.snapshot.preview,
                },
          auditEventId: result.auditEventId,
          durationMs: result.durationMs,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },
  };
}
