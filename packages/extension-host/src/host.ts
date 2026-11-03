/**
 * M1 最小插件宿主。
 *
 * 只做四件事：验签安装、列举、沙箱调用、文件快照与审计。
 * 不实现 zip 解压、进程隔离、网络/模块白名单等 P0b 能力（见 spec/47）。
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { PluginManifestSchema, type PluginManifest, type SignatureFile } from './manifest.js';
import { computePluginDigest, readSignature, verifyPluginSignature } from './signature.js';

export const EXTENSION_HOST_ERROR = {
  NOT_ENTITLED: 'ASTER-MKT-NOT-ENTITLED',
  UNSIGNED_REJECTED: 'ASTER-MKT-UNSIGNED-REJECTED',
  INTEGRITY_MISMATCH: 'ASTER-MKT-INTEGRITY-MISMATCH',
  KEY_UNKNOWN: 'ASTER-MKT-KEY-UNKNOWN',
  INSTALL_FAILED: 'ASTER-MKT-INSTALL-FAILED',
  HOST_START_REJECTED: 'ASTER-MKT-HOST-START-REJECTED',
  FILE_NOT_GRANTED: 'ASTER-MKT-FILE-NOT-GRANTED',
  FILE_REJECTED: 'ASTER-MKT-FILE-REJECTED',
  PLUGIN_ERROR: 'ASTER-MKT-PLUGIN-ERROR',
} as const;

export type ExtensionHostErrorCode =
  (typeof EXTENSION_HOST_ERROR)[keyof typeof EXTENSION_HOST_ERROR];

export class ExtensionHostError extends Error {
  readonly code: ExtensionHostErrorCode;

  constructor(code: ExtensionHostErrorCode, message: string) {
    super(message);
    this.name = 'ExtensionHostError';
    this.code = code;
  }
}

export interface AuditEvent {
  readonly eventId: string;
  readonly at: string;
  readonly action: string;
  readonly result: 'allow' | 'deny' | 'ok' | 'fail';
  readonly packageId: string;
  readonly version: string;
  readonly invokeId?: string;
  readonly details?: Record<string, unknown>;
}

export type AuditSink = (event: AuditEvent) => void | Promise<void>;

export interface InstalledPlugin {
  readonly packageId: string;
  readonly version: string;
  readonly installedAt: string;
  readonly digest: string;
  readonly keyId: string;
  readonly manifest: PluginManifest;
}

export interface InstallResult {
  readonly packageId: string;
  readonly version: string;
  readonly digest: string;
  readonly keyId: string;
  readonly alreadyInstalled: boolean;
  readonly auditEventId: string;
}

export interface FileSnapshot {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly preview: string;
}

export interface InvokeResult {
  readonly invokeId: string;
  readonly result: unknown;
  readonly snapshot: FileSnapshot | null;
  readonly auditEventId: string;
  readonly durationMs: number;
}

export interface ExtensionHostOptions {
  /** 插件安装根目录，形如 <userData>/plugins */
  readonly installRoot: string;
  /** 允许插件读取的文件根；不在其内一律拒绝 */
  readonly allowedFileRoots: readonly string[];
  /** keyId → Ed25519 公钥 PEM */
  readonly trustedKeys: Readonly<Record<string, string>>;
  readonly auditSink?: AuditSink;
  readonly maxFileBytes?: number;
  readonly invokeTimeoutMs?: number;
  readonly now?: () => number;
}

interface InstalledFile {
  readonly schemaVersion: 1;
  readonly installed: readonly InstalledPlugin[];
}

const INSTALLED_FILE = 'installed.json';

/** JSONL 审计落盘：桌面端与 verify 共用，便于逐行取证 */
export function createJsonlAuditSink(filePath: string): AuditSink {
  mkdirSync(path.dirname(filePath), { recursive: true });
  return (event) => {
    appendFileSync(filePath, `${JSON.stringify(event)}\n`, 'utf8');
  };
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export class ExtensionHost {
  private readonly installRoot: string;
  private readonly allowedRoots: readonly string[];
  private readonly trustedKeys: Readonly<Record<string, string>>;
  private readonly auditSink: AuditSink | undefined;
  private readonly maxFileBytes: number;
  private readonly invokeTimeoutMs: number;
  private readonly now: () => number;

  constructor(options: ExtensionHostOptions) {
    this.installRoot = path.resolve(options.installRoot);
    this.allowedRoots = options.allowedFileRoots.map((root) => path.resolve(root));
    this.trustedKeys = options.trustedKeys;
    this.auditSink = options.auditSink;
    this.maxFileBytes = options.maxFileBytes ?? 50 * 1024 * 1024;
    this.invokeTimeoutMs = options.invokeTimeoutMs ?? 5_000;
    this.now = options.now ?? Date.now;
  }

  async list(): Promise<readonly InstalledPlugin[]> {
    return (await this.readInstalled()).installed;
  }

  /**
   * 安装目录型插件包。
   * 顺序固定：清单解析 → 摘要 → 验签 → 复制 → 记账；任何一步失败都不落地。
   */
  async install(sourceDir: string): Promise<InstallResult> {
    const manifest = await this.readManifest(sourceDir);
    const digest = await computePluginDigest(sourceDir, manifest.entry);
    const signature = await this.readSignatureOrThrow(sourceDir);
    if (this.trustedKeys[signature.keyId] === undefined) {
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId: manifest.packageId,
        version: manifest.version,
        details: { reason: 'keyUnknown', keyId: signature.keyId },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.KEY_UNKNOWN, '签名密钥不在当前信任环');
    }
    // 摘要与签名分两步校验：先比对包内容摘要，再验 Ed25519，失败原因可区分上报
    if (
      signature.digest !== digest ||
      !verifyPluginSignature(digest, signature, this.trustedKeys)
    ) {
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId: manifest.packageId,
        version: manifest.version,
        details: { reason: 'integrityMismatch', keyId: signature.keyId },
      });
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.INTEGRITY_MISMATCH,
        '插件摘要或签名与包内容不一致',
      );
    }

    const current = await this.readInstalled();
    const existing = current.installed.find(
      (item) => item.packageId === manifest.packageId && item.version === manifest.version,
    );
    if (existing !== undefined) {
      const repeat = await this.audit({
        action: 'market.install',
        result: 'allow',
        packageId: existing.packageId,
        version: existing.version,
        details: { digest: existing.digest, keyId: existing.keyId, alreadyInstalled: true },
      });
      return { ...existing, alreadyInstalled: true, auditEventId: repeat.eventId };
    }

    const target = path.join(this.installRoot, manifest.packageId, manifest.version);
    await mkdir(target, { recursive: true });
    await cp(sourceDir, target, { recursive: true, force: true });

    const installed: InstalledPlugin = {
      packageId: manifest.packageId,
      version: manifest.version,
      installedAt: new Date(this.now()).toISOString(),
      digest,
      keyId: signature.keyId,
      manifest,
    };
    const next: InstalledFile = {
      schemaVersion: 1,
      installed: [...current.installed, installed],
    };
    await writeFile(path.join(this.installRoot, INSTALLED_FILE), JSON.stringify(next, null, 2));
    const event = await this.audit({
      action: 'market.install',
      result: 'allow',
      packageId: manifest.packageId,
      version: manifest.version,
      details: { digest, keyId: signature.keyId },
    });
    return { ...installed, alreadyInstalled: false, auditEventId: event.eventId };
  }

  /**
   * 调用一次插件命令。
   * file 入参只接受宿主放行根内的绝对路径；读取即生成快照并写审计，
   * 插件拿到的是快照而不是可继续遍历的文件句柄。
   */
  async invoke(input: {
    readonly packageId: string;
    readonly commandId: string;
    readonly params?: Record<string, unknown>;
    readonly files?: Readonly<Record<string, string>>;
  }): Promise<InvokeResult> {
    const installed = await this.readInstalled();
    const target = installed.installed.find((item) => item.packageId === input.packageId);
    if (target === undefined) {
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.HOST_START_REJECTED,
        '插件未安装或已被卸载',
      );
    }
    const command = target.manifest.commands.find((item) => item.id === input.commandId);
    if (command === undefined) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.HOST_START_REJECTED, '命令未在清单中声明');
    }

    const invokeId = randomUUID();
    const startedAt = this.now();
    const { byParam, byPath } = await this.snapshotFiles(invokeId, target, input.files ?? {});
    const ctx = {
      packageId: target.packageId,
      version: target.version,
      commandId: command.id,
      // 文件参数按声明名注入（如 file），路径对象只暴露快照摘要，不暴露读取句柄
      input: { ...input.params, ...byParam },
      readFile: async (filePath: string): Promise<FileSnapshot> => {
        const snapshot = byPath[filePath] ?? (await this.snapshotOne(invokeId, target, filePath));
        return snapshot;
      },
    };

    let result: unknown;
    try {
      result = await this.runPlugin(target, ctx);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await this.audit({
        action: 'market.invoke',
        result: 'fail',
        packageId: target.packageId,
        version: target.version,
        invokeId,
        details: { commandId: command.id, reason: message },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.PLUGIN_ERROR, message);
    }

    const durationMs = this.now() - startedAt;
    const firstSnapshot = Object.values(byParam)[0] ?? null;
    const event = await this.audit({
      action: 'market.invoke',
      result: 'ok',
      packageId: target.packageId,
      version: target.version,
      invokeId,
      details: { commandId: command.id, durationMs, snapshotDigest: firstSnapshot?.sha256 ?? null },
    });
    return {
      invokeId,
      result,
      snapshot: firstSnapshot,
      auditEventId: event.eventId,
      durationMs,
    };
  }

  private async readManifest(sourceDir: string): Promise<PluginManifest> {
    try {
      const raw = await readFile(path.join(sourceDir, 'manifest.json'), 'utf8');
      return PluginManifestSchema.parse(JSON.parse(raw));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.INSTALL_FAILED, `清单无效：${message}`);
    }
  }

  /** 缺签名文件与签名格式错误分开报码：前者是"未签名"，后者是安装失败 */
  private async readSignatureOrThrow(sourceDir: string): Promise<SignatureFile> {
    try {
      return await readSignature(sourceDir);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ExtensionHostError(
          EXTENSION_HOST_ERROR.UNSIGNED_REJECTED,
          '插件包缺少 signature.json',
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.INSTALL_FAILED, `签名文件无效：${message}`);
    }
  }

  private async readInstalled(): Promise<InstalledFile> {
    try {
      const raw = await readFile(path.join(this.installRoot, INSTALLED_FILE), 'utf8');
      const parsed = JSON.parse(raw) as InstalledFile;
      return parsed.schemaVersion === 1 && Array.isArray(parsed.installed)
        ? parsed
        : { schemaVersion: 1, installed: [] };
    } catch {
      // 首次运行没有记账文件，按空清单处理
      return { schemaVersion: 1, installed: [] };
    }
  }

  /** 按声明生成文件快照；同时保留"参数名→快照"与"路径→快照"两份索引 */
  private async snapshotFiles(
    invokeId: string,
    target: InstalledPlugin,
    files: Readonly<Record<string, string>>,
  ): Promise<{ byParam: Record<string, FileSnapshot>; byPath: Record<string, FileSnapshot> }> {
    const byParam: Record<string, FileSnapshot> = {};
    const byPath: Record<string, FileSnapshot> = {};
    for (const [paramName, filePath] of Object.entries(files)) {
      const snapshot = await this.snapshotOne(invokeId, target, filePath, paramName);
      byParam[paramName] = snapshot;
      byPath[filePath] = snapshot;
    }
    return { byParam, byPath };
  }

  private async snapshotOne(
    invokeId: string,
    target: InstalledPlugin,
    filePath: string,
    paramName?: string,
  ): Promise<FileSnapshot> {
    const absolute = path.resolve(filePath);
    if (!this.allowedRoots.some((root) => isInside(root, absolute))) {
      await this.audit({
        action: 'market.file.snapshot',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        invokeId,
        details: { reason: 'fileNotGranted', path: absolute },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED, '文件不在授权范围内');
    }
    const info = await stat(absolute).catch(() => null);
    if (info === null) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件不存在或不可读');
    }
    if (!info.isFile()) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '入参必须是常规文件');
    }
    if (info.size > this.maxFileBytes) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件超过 50MB 上限');
    }
    const bytes = await readFile(absolute);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const preview = bytes.subarray(0, 512).toString('utf8');
    const snapshotDir = path.join(this.installRoot, '..', 'snapshots');
    await mkdir(snapshotDir, { recursive: true });
    const snapshotPath = path.join(snapshotDir, `${invokeId}.json`);
    const snapshot: FileSnapshot = { path: absolute, bytes: info.size, sha256, preview };
    await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2));
    await this.audit({
      action: 'market.file.snapshot',
      result: 'allow',
      packageId: target.packageId,
      version: target.version,
      invokeId,
      details: { paramName: paramName ?? null, path: absolute, bytes: info.size, sha256 },
    });
    return snapshot;
  }

  private async runPlugin(target: InstalledPlugin, ctx: Record<string, unknown>): Promise<unknown> {
    const entryPath = path.join(
      this.installRoot,
      target.packageId,
      target.version,
      target.manifest.entry,
    );
    const code = await readFile(entryPath, 'utf8');
    // 沙箱只注入 module/exports/ctx 与受控 console，不提供 require/process/fetch
    const sandbox: Record<string, unknown> = {
      module: { exports: {} as unknown },
      exports: {},
      ctx,
      console: { log: (): void => undefined, error: (): void => undefined },
    };
    const wrapped = `(function (module, exports, ctx) {\n${code}\n})`;
    const factory = vm.runInNewContext(wrapped, sandbox, {
      timeout: this.invokeTimeoutMs,
      filename: entryPath,
    }) as (module: unknown, exports: unknown, context: unknown) => void;
    factory(sandbox['module'], sandbox['exports'], ctx);
    const exported = (sandbox['module'] as { exports: unknown }).exports;
    if (typeof exported !== 'function') {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.HOST_START_REJECTED, '插件入口未导出函数');
    }
    return await Promise.race([
      Promise.resolve((exported as (context: unknown) => unknown)(ctx)),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new ExtensionHostError(EXTENSION_HOST_ERROR.PLUGIN_ERROR, '插件调用超时')),
          this.invokeTimeoutMs,
        ),
      ),
    ]);
  }

  private async audit(input: Omit<AuditEvent, 'eventId' | 'at'>): Promise<AuditEvent> {
    const event: AuditEvent = {
      eventId: randomUUID(),
      at: new Date(this.now()).toISOString(),
      ...input,
    };
    await this.auditSink?.(event);
    return event;
  }
}
