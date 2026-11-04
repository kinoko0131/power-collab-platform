/**
 * 桌面端市场宿主（M1 最小实现 + v0.13 skill 资产）。
 *
 * 列表按"条目"而非"插件"：同时拉取网关 `/market/plugins` 与 `/market/skills`，
 * 统一映射为带 `kind` 的条目，renderer 才能按资产类型分流。
 * 安装与调用交给 extension-host；令牌只在主进程内存中使用，不下发给渲染进程。
 *
 * 作者：Sam（@sam）
 */
import {
  createAppError,
  marketDetail,
  marketDownload,
  marketInstall,
  marketInvoke,
  marketList,
  marketSetEnabled,
  marketUninstall,
  marketUpdate,
  type ErrorCode,
  type MarketDetailCommandSchema,
  type skillsLoad,
} from '@aster/contracts';
import {
  ExtensionHost,
  ExtensionHostError,
  type InstalledPackage,
  type InvokeResult,
  type LoadedSkill,
} from '@aster/extension-host';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadArtifact, unpackBundle } from './market-download.js';
import type { z } from 'zod';

export interface MarketHostOptions {
  readonly gatewayBaseUrl: string;
  /** 主进程会话令牌读取；未登录返回 null */
  readonly tokenProvider: () => string | null;
  readonly extensionHost: ExtensionHost;
  /** M1 安装源：本地目录型插件包；真实市场下载链路留到后续里程碑 */
  readonly catalogSourceDir: string;
  readonly timeoutMs?: number;
  /** 安装/更新/卸载/启停成功后回调，由主进程转成 market.events 推送 */
  readonly emitChange?: (event: MarketChangeDraft) => void;
  /** 下载临时目录；缺省落到系统临时目录，安装完成后一定清理 */
  readonly downloadRoot?: string;
}

/** 主进程内部变化草稿；eventId/at 由事件中心补齐，避免各调用点各自生成 */
export interface MarketChangeDraft {
  readonly type: 'installed' | 'updated' | 'uninstalled' | 'enabled' | 'disabled';
  readonly packageId: string;
  readonly version: string | null;
}

interface RemoteMarketItem {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly summary: string;
  readonly requiredLicense?: string | null;
  /** 网关条目类型；老网关可能省略，由调用端点补齐 */
  readonly kind?: 'plugin' | 'skill' | 'template';
  /** 服务端目录下发的包体声明；下载地址只允许与该目录同域（spec/57 §6） */
  readonly artifact?: {
    readonly url: string;
    readonly sha256: string;
    readonly bytes?: number;
  };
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
  detail(
    input: z.infer<typeof marketDetail.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketDetail.response>>;
  uninstall(
    input: z.infer<typeof marketUninstall.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketUninstall.response>>;
  update(
    input: z.infer<typeof marketUpdate.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketUpdate.response>>;
  setEnabled(
    input: z.infer<typeof marketSetEnabled.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketSetEnabled.response>>;
  download(
    input: z.infer<typeof marketDownload.request>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof marketDownload.response>>;
  /** skill 正文/元数据读取；main 内 selector 调用，renderer 只消费结果 */
  loadSkill(input: z.infer<typeof skillsLoad.request>, signal: AbortSignal): Promise<LoadedSkill>;
}

/**
 * 权限标签由命令 inputSchema 推导：最小清单没有独立 permissions 字段，
 * 这里只如实标出"命令需要用户选文件"这一项，不臆造未声明的能力。
 */
function declaredPermissions(pkg: InstalledPackage): string[] {
  if (pkg.kind !== 'plugin') return [];
  const caps = new Set<string>();
  for (const command of pkg.manifest.commands) {
    for (const property of Object.values(command.inputSchema.properties)) {
      const type = (property as { type?: unknown } | null)?.type;
      if (type === 'file') caps.add('file.read');
    }
  }
  return [...caps];
}

function publisherNameOf(pkg: InstalledPackage): string | null {
  if (pkg.kind === 'plugin') return pkg.manifest.publisher;
  return pkg.manifest.publisher.name ?? null;
}

/** skill/template 的 name/summary 是本地化对象；优先中文，缺失回退英文 */
function localizedText(text: { 'zh-CN': string; 'en-US'?: string | undefined }): string {
  return text['zh-CN'] !== '' ? text['zh-CN'] : text['en-US'] ?? '';
}

function displayNameOf(pkg: InstalledPackage | undefined, fallback: string): string {
  if (pkg === undefined) return fallback;
  return pkg.kind === 'plugin' ? pkg.manifest.name : localizedText(pkg.manifest.name);
}

function summaryOf(pkg: InstalledPackage | undefined, remoteSummary: string | undefined): string {
  if (remoteSummary !== undefined) return remoteSummary;
  if (pkg === undefined) return '';
  if (pkg.manifest.summary === undefined) return '';
  return pkg.kind === 'plugin'
    ? pkg.manifest.summary
    : localizedText(pkg.manifest.summary);
}

function detailCommandsOf(
  pkg: InstalledPackage | undefined,
  visible: boolean,
): z.infer<typeof MarketDetailCommandSchema>[] {
  if (pkg === undefined || pkg.kind !== 'plugin') return [];
  return pkg.manifest.commands.map((command) => ({
    id: command.id,
    title: command.title,
    ...(command.description === undefined ? {} : { description: command.description }),
    exposure: 'detail' as const,
    visible,
    inputSchema: command.inputSchema as Record<string, unknown>,
  }));
}

/** extension-host 错误码与契约域的映射；未知错误一律归到调用失败 */
function mapHostError(error: unknown, traceId: string): unknown {
  if (error instanceof ExtensionHostError) {
    return createAppError(error.code as ErrorCode, traceId);
  }
  // 下载/解包层直接产出契约错误码（如 ASTER-MKT-INTEGRITY-MISMATCH），保留原码便于定位
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('ASTER-MKT-')) {
    return createAppError(code as ErrorCode, traceId);
  }
  return createAppError('ASTER-MKT-PLUGIN-ERROR', traceId);
}

export function createMarketHost(options: MarketHostOptions): MarketHost {
  const base = options.gatewayBaseUrl.replace(/\/+$/u, '');
  const timeoutMs = options.timeoutMs ?? 20_000;
  const downloadRoot = options.downloadRoot ?? join(tmpdir(), 'aster-market-download');

  async function fetchItems(traceId: string, signal: AbortSignal): Promise<RemoteMarketItem[]> {
    const token = options.tokenProvider();
    if (token === null) {
      throw createAppError('AUTH-2006', traceId);
    }
    const headers = { authorization: `Bearer ${token}` };
    // 三类资产走统一条目视图：网关当前提供 plugin/skill 两个兼容别名端点
    const endpoints = [
      { path: '/market/plugins', kind: 'plugin' as const },
      { path: '/market/skills', kind: 'skill' as const },
    ];
    const lists = await Promise.all(
      endpoints.map(async (endpoint) => {
        let response: Response;
        try {
          response = await fetch(`${base}${endpoint.path}`, {
            headers,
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
        return (body.items ?? []).map((item) => ({
          ...item,
          kind: item.kind ?? endpoint.kind,
        }));
      }),
    );
    return lists.flat();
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
    installed: readonly InstalledPackage[],
    packageId: string,
  ): InstalledPackage | undefined {
    return installed.find((item) => item.packageId === packageId);
  }

  /** 推送失败不得影响主流程：调用点只关心落盘是否成功 */
  function emit(event: MarketChangeDraft): void {
    try {
      options.emitChange?.(event);
    } catch {
      // 事件中心异常不改变安装/卸载/更新/启停的结果
    }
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
            kind: item.kind ?? 'plugin',
            name: item.name,
            version: item.version,
            summary: item.summary,
            installed: local !== undefined,
            installedVersion: local?.version ?? null,
            // 公开条目没有许可键（网关可能回 null 或省略），统一按省略处理，不用 null 顶替 optional
            ...(typeof item.requiredLicense !== 'string'
              ? {}
              : { requiredLicense: item.requiredLicense }),
            // 命令列表只从本地已验签 manifest 读取；skill 是数据资产，没有 commands
            ...(local === undefined || local.kind !== 'plugin'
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
        // 首次安装成功才推送；重复安装（alreadyInstalled）不改变任何状态
        if (!result.alreadyInstalled) {
          emit({ type: 'installed', packageId: result.packageId, version: result.version });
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
                  relPath: result.snapshot.relPath,
                  bytes: result.snapshot.bytes,
                  sha256: result.snapshot.sha256,
                },
          auditEventId: result.auditEventId,
          durationMs: result.durationMs,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },

    async detail(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      const installed = await options.extensionHost.list();
      const local = installedFor(installed, input.packageId);
      // 已安装条目即使网关不可达也必须能看详情：清单是本地验签落盘证据，不依赖远端
      let remote: RemoteMarketItem | undefined;
      try {
        remote = (await fetchItems(input.traceId, signal)).find((item) => item.id === input.packageId);
      } catch (error: unknown) {
        if (local === undefined) throw error;
      }
      if (local === undefined && remote === undefined) {
        // 未安装且目录不可见：与安装/调用同一口径，按无许可处理
        throw createAppError('ASTER-MKT-NOT-ENTITLED', input.traceId);
      }
      const enabled = local === undefined ? false : await options.extensionHost.isEnabled(local.packageId);
      return {
        packageId: input.packageId,
        kind: (local?.kind ?? remote?.kind ?? 'plugin') as 'plugin' | 'skill' | 'template',
        name: displayNameOf(local, remote?.name ?? input.packageId),
        version: local?.version ?? remote?.version ?? '0.0.0',
        summary: summaryOf(local, remote?.summary),
        publisher: local === undefined ? null : publisherNameOf(local),
        installed: local !== undefined,
        installedVersion: local?.version ?? null,
        enabled,
        source: local === undefined ? 'gateway' : 'local',
        digest: local?.digest ?? null,
        keyId: local?.keyId ?? null,
        integrityHash: local?.manifest.integrity.hash ?? null,
        entry: local !== undefined && local.kind === 'plugin' ? local.manifest.entry : null,
        permissions: local === undefined ? [] : declaredPermissions(local),
        commands: detailCommandsOf(local, enabled),
      };
    },

    async uninstall(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      try {
        const result = await options.extensionHost.uninstall(input.packageId);
        emit({
          type: 'uninstalled',
          packageId: result.packageId,
          version: result.removedVersions[0] ?? null,
        });
        return {
          packageId: result.packageId,
          removedVersions: [...result.removedVersions],
          auditEventId: result.auditEventId,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },

    async update(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      // 更新同样要求当前许可：无许可不得借"更新"继续使用
      await requireEntitled(input.traceId, input.packageId, signal);
      try {
        const result = await options.extensionHost.update(input.packageId, options.catalogSourceDir);
        if (result.updated) {
          emit({ type: 'updated', packageId: result.packageId, version: result.toVersion });
        }
        return {
          packageId: result.packageId,
          fromVersion: result.fromVersion,
          toVersion: result.toVersion,
          updated: result.updated,
          auditEventId: result.auditEventId,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },

    async setEnabled(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      try {
        const result = await options.extensionHost.setEnabled(input.packageId, input.enabled);
        const installed = await options.extensionHost.list();
        emit({
          type: input.enabled ? 'enabled' : 'disabled',
          packageId: result.packageId,
          version: installedFor(installed, input.packageId)?.version ?? null,
        });
        return {
          packageId: result.packageId,
          enabled: result.enabled,
          auditEventId: result.auditEventId,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },

    /**
     * 真实下载安装（spec/57 §6）：
     * 1) 条目必须可见（与 install/invoke 同一许可口径）；
     * 2) 下载地址只允许服务端目录同域；
     * 3) 流式落盘 + sha256 校验 → 解包到临时目录；
     * 4) 宿主验签通过后才 install/update，失败时旧版本逐字节不变；
     * 5) 无论成败都清理临时目录。
     */
    async download(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      const item = await requireEntitled(input.traceId, input.packageId, signal);
      const artifact = item.artifact;
      if (artifact === undefined) {
        throw createAppError('ASTER-MKT-INSTALL-FAILED', input.traceId);
      }
      // 域名闸门：相对地址按目录基址解析，绝对地址必须同域同协议
      let url: URL;
      try {
        url = new URL(artifact.url, `${base}/`);
      } catch {
        throw createAppError('ASTER-MKT-INSTALL-FAILED', input.traceId);
      }
      const baseUrl = new URL(`${base}/`);
      if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.host !== baseUrl.host
      ) {
        throw createAppError('ASTER-MKT-INSTALL-FAILED', input.traceId);
      }
      if (!/^[0-9a-f]{64}$/iu.test(artifact.sha256)) {
        throw createAppError('ASTER-MKT-INTEGRITY-MISMATCH', input.traceId);
      }

      const workDir = join(downloadRoot, `dl_${randomUUID()}`);
      await mkdir(workDir, { recursive: true });
      try {
        const bundleFile = join(workDir, 'package.astpack');
        const downloaded = await downloadArtifact({
          url: url.toString(),
          expectedSha256: artifact.sha256.toLowerCase(),
          targetFile: bundleFile,
          signal,
          ...(typeof artifact.bytes === 'number' && artifact.bytes > 0
            ? { maxBytes: artifact.bytes }
            : {}),
        });
        const unpacked = join(workDir, 'unpacked');
        await unpackBundle(bundleFile, unpacked);

        const before = installedFor(await options.extensionHost.list(), input.packageId);
        let auditEventId: string;
        if (before === undefined) {
          const installedResult = await options.extensionHost.install(unpacked);
          if (installedResult.packageId !== input.packageId) {
            throw createAppError('ASTER-MKT-INSTALL-FAILED', input.traceId);
          }
          auditEventId = installedResult.auditEventId;
          emit({
            type: 'installed',
            packageId: installedResult.packageId,
            version: installedResult.version,
          });
        } else {
          // update 内部先对比版本：同版本不做任何落盘
          const updated = await options.extensionHost.update(input.packageId, unpacked);
          auditEventId = updated.auditEventId;
          if (updated.updated) {
            emit({ type: 'updated', packageId: updated.packageId, version: updated.toVersion });
          }
        }
        const after = installedFor(await options.extensionHost.list(), input.packageId);
        if (after === undefined) {
          throw createAppError('ASTER-MKT-INSTALL-FAILED', input.traceId);
        }
        return {
          packageId: after.packageId,
          version: after.version,
          digest: after.digest,
          keyId: after.keyId,
          artifactSha256: downloaded.sha256,
          bytes: downloaded.bytes,
          alreadyInstalled: before !== undefined && before.version === after.version,
          auditEventId,
        };
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    },

    async loadSkill(input, signal) {
      if (signal.aborted) {
        throw createAppError('ASTER-TIMEOUT', input.traceId);
      }
      try {
        return await options.extensionHost.loadSkill({
          packageId: input.packageId,
          ...(input.version === undefined ? {} : { version: input.version }),
        });
      } catch (error: unknown) {
        throw mapHostError(error, input.traceId);
      }
    },
  };
}
