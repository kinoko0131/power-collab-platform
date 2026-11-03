/**
 * M1 最小插件宿主。
 *
 * 只做四件事：验签安装、列举、沙箱调用、文件快照与审计。
 * 插件执行在独立子进程（47 §3.4.3.1 方案 A）：Node Permission Model 静态放行
 * lib/work 只读 + 模块拦截 + fs 代理走 IPC。**不把 vm 当安全边界（D-07）**。
 *
 * 作者：Sam（@sam）
 */
import { fork, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  /** 沙箱子进程入口（sandbox-worker.cjs）；缺省即 fail closed，不猜路径 */
  readonly sandboxWorkerPath?: string;
  /** 插件私有数据根；默认 <installRoot>/../plugin-data，work 子目录只读放行 */
  readonly dataDirRoot?: string;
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

/** 一次 invoke 的等待槽：result/error/超时三条路径只允许 settle 一次 */
interface ActiveInvoke {
  readonly invokeId: string;
  readonly target: InstalledPlugin;
  readonly finish: (value: unknown) => void;
  readonly fail: (error: ExtensionHostError) => void;
}

/** 每插件一个常驻子进程（D-09 池化）；崩溃后按 key 重建 */
interface SandboxWorker {
  readonly key: string;
  readonly child: ChildProcess;
  /** realpath 后的 lib 根：与 --allow-fs-read 使用同一字符串，避免符号链接不命中 */
  readonly libRoot: string;
  current: ActiveInvoke | null;
  /** 同一进程内 invoke 串行，避免 fs 请求串线 */
  tail: Promise<void>;
  readonly ready: Promise<void>;
  readonly markReady: () => void;
}

export class ExtensionHost {
  private readonly installRoot: string;
  private readonly allowedRoots: readonly string[];
  private readonly trustedKeys: Readonly<Record<string, string>>;
  private readonly auditSink: AuditSink | undefined;
  private readonly maxFileBytes: number;
  private readonly invokeTimeoutMs: number;
  private readonly now: () => number;
  private readonly sandboxWorkerPath: string | undefined;
  private readonly dataDirRoot: string;
  private readonly workers = new Map<string, SandboxWorker>();
  private disposePromise: Promise<void> | undefined;

  constructor(options: ExtensionHostOptions) {
    this.installRoot = path.resolve(options.installRoot);
    this.allowedRoots = options.allowedFileRoots.map((root) => path.resolve(root));
    this.trustedKeys = options.trustedKeys;
    this.auditSink = options.auditSink;
    this.maxFileBytes = options.maxFileBytes ?? 50 * 1024 * 1024;
    this.invokeTimeoutMs = options.invokeTimeoutMs ?? 5_000;
    this.now = options.now ?? Date.now;
    this.sandboxWorkerPath = options.sandboxWorkerPath;
    this.dataDirRoot = path.resolve(
      options.dataDirRoot ?? path.join(this.installRoot, '..', 'plugin-data'),
    );
  }

  /**
   * 回收宿主持有的全部沙箱 worker：kill 后等待 exit，令在途 invoke 以失败收敛。
   * 幂等：重复/并发调用复用同一个 Promise；回收后不再允许启动新 worker。
   */
  dispose(): Promise<void> {
    this.disposePromise ??= this.stopAllWorkers();
    return this.disposePromise;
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
    const { byParam } = await this.snapshotFiles(invokeId, target, input.files ?? {});
    // 只传纯数据：跨进程后不存在宿主 realm 引用，constructor 链拿不回主进程
    const payload = {
      packageId: target.packageId,
      version: target.version,
      commandId: command.id,
      // 文件参数按声明名注入（如 file），路径对象只暴露快照摘要，不暴露读取句柄
      input: { ...input.params, ...byParam },
    };

    let result: unknown;
    try {
      result = await this.runPlugin(target, invokeId, payload);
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
      // 已登记的越权/超时错误保持原码，其余统一收敛为 PLUGIN-ERROR
      if (error instanceof ExtensionHostError) throw error;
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

  /**
   * 子进程执行：不把 vm 当边界（D-07）。
   * 权限只静态放行 lib/work 读；inputs/outputs 不放行；写一律经 broker（M1 未开放写）。
   */
  private async runPlugin(
    target: InstalledPlugin,
    invokeId: string,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    const worker = await this.ensureWorker(target);
    const previous = worker.tail;
    let release: () => void = () => undefined;
    worker.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (worker.child.exitCode !== null || worker.child.signalCode !== null) {
        throw new ExtensionHostError(
          EXTENSION_HOST_ERROR.HOST_START_REJECTED,
          '插件沙箱进程已退出',
        );
      }
      return await this.dispatch(worker, target, invokeId, payload);
    } finally {
      release();
    }
  }

  /** 发一次 invoke 并等待结果；超时直接 SIGKILL，异步死循环也无法赖在内存里 */
  private dispatch(
    worker: SandboxWorker,
    target: InstalledPlugin,
    invokeId: string,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const timerRef: { current?: NodeJS.Timeout } = {};
      const active: ActiveInvoke = {
        invokeId,
        target,
        finish: (value) => {
          if (settled) return;
          settled = true;
          if (timerRef.current !== undefined) clearTimeout(timerRef.current);
          if (worker.current === active) worker.current = null;
          resolve(value);
        },
        fail: (error) => {
          if (settled) return;
          settled = true;
          if (timerRef.current !== undefined) clearTimeout(timerRef.current);
          if (worker.current === active) worker.current = null;
          reject(error);
        },
      };
      worker.current = active;
      timerRef.current = setTimeout(() => {
        active.fail(
          new ExtensionHostError(
            EXTENSION_HOST_ERROR.PLUGIN_ERROR,
            '插件调用超时，进程已被强制终止',
          ),
        );
        this.killWorker(worker);
      }, this.invokeTimeoutMs);

      const entryPath = path.join(worker.libRoot, target.manifest.entry);
      worker.child.send?.(
        { type: 'invoke', invokeId, entryPath, payload },
        (error: Error | null) => {
          if (error !== null) {
            active.fail(
              new ExtensionHostError(
                EXTENSION_HOST_ERROR.HOST_START_REJECTED,
                '插件沙箱通道不可用',
              ),
            );
          }
        },
      );
    });
  }

  /** 每个 packageId@version 一个常驻进程；崩溃或超时后下次 invoke 重建 */
  private async ensureWorker(target: InstalledPlugin): Promise<SandboxWorker> {
    // 已回收的宿主不得再拉起子进程，否则 dispose 后又会泄漏
    if (this.disposePromise !== undefined) {
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.HOST_START_REJECTED,
        '插件宿主已回收，拒绝再启动沙箱进程',
      );
    }
    const key = `${target.packageId}@${target.version}`;
    const existing = this.workers.get(key);
    if (existing !== undefined) {
      if (existing.child.exitCode === null && existing.child.signalCode === null) return existing;
      this.workers.delete(key);
    }
    if (this.sandboxWorkerPath === undefined) {
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.HOST_START_REJECTED,
        '未配置沙箱 worker 入口，拒绝在进程内执行插件',
      );
    }

    const libRoot = realpathSync(path.join(this.installRoot, target.packageId, target.version));
    await mkdir(this.workDirOf(target), { recursive: true });
    // macOS 的 /tmp 等符号链接必须用 realpath 后的路径放行，否则 permission 集合不命中
    const workDir = realpathSync(this.workDirOf(target));
    const workerPath = realpathSync(this.sandboxWorkerPath);

    let markReady: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });

    const child = fork(workerPath, [], {
      cwd: workDir,
      // Electron 下用纯 Node 模式；纯 Node 环境该变量无副作用
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        PATH: process.env['PATH'] ?? '',
        ASTER_PLUGIN_SANDBOX: '1',
        // 47 §3.4.3.1 第 10 行：file: 动态导入仅允许落在已安装 lib/** 内（@sam）
        ASTER_PLUGIN_LIB_ROOT: libRoot,
      },
      execArgv: [
        '--permission',
        `--allow-fs-read=${libRoot}`,
        `--allow-fs-read=${workDir}`,
        `--allow-fs-read=${workerPath}`,
        '--max-old-space-size=384',
      ],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'json',
    });
    const worker: SandboxWorker = {
      key,
      child,
      libRoot,
      current: null,
      tail: Promise.resolve(),
      ready,
      markReady,
    };

    child.on('message', (message: unknown) => this.onWorkerMessage(worker, message));
    child.on('error', () => {
      this.workers.delete(key);
      worker.current?.fail(
        new ExtensionHostError(EXTENSION_HOST_ERROR.PLUGIN_ERROR, '插件沙箱进程启动失败'),
      );
    });
    child.on('exit', (code, signal) => {
      this.workers.delete(key);
      const active = worker.current;
      if (active !== null) {
        active.fail(
          new ExtensionHostError(
            EXTENSION_HOST_ERROR.PLUGIN_ERROR,
            `插件沙箱进程退出（code=${String(code)} signal=${String(signal)}）`,
          ),
        );
      }
    });
    this.workers.set(key, worker);

    let readyTimer: NodeJS.Timeout | undefined;
    const startupTimeout = new Promise<void>((_, reject) => {
      readyTimer = setTimeout(() => {
        reject(
          new ExtensionHostError(EXTENSION_HOST_ERROR.HOST_START_REJECTED, '插件沙箱启动超时'),
        );
      }, 5_000);
    });
    try {
      await Promise.race([ready, startupTimeout]);
    } catch (error: unknown) {
      this.killWorker(worker);
      throw error;
    } finally {
      if (readyTimer !== undefined) clearTimeout(readyTimer);
    }
    return worker;
  }

  private onWorkerMessage(worker: SandboxWorker, raw: unknown): void {
    if (raw === null || typeof raw !== 'object') return;
    const message = raw as Record<string, unknown>;
    if (message['type'] === 'ready') {
      worker.markReady();
      return;
    }
    if (message['type'] === 'fs') {
      void this.onWorkerFs(worker, message);
      return;
    }
    if (message['type'] === 'result' || message['type'] === 'error') {
      const active = worker.current;
      if (active === null || String(message['id']) !== active.invokeId) return;
      if (message['type'] === 'result') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(message['result']));
        } catch {
          active.fail(
            new ExtensionHostError(EXTENSION_HOST_ERROR.PLUGIN_ERROR, '插件返回结果不可序列化'),
          );
          return;
        }
        active.finish(parsed);
        return;
      }
      // 47 §3.4.3.1 机制 3：越权拦截必须落审计，不静默（@sam）
      const detail = message['detail'];
      if (detail !== null && typeof detail === 'object') {
        const info = detail as Record<string, unknown>;
        void this.audit({
          action: 'market.plugin.violation',
          result: 'deny',
          packageId: active.target.packageId,
          version: active.target.version,
          invokeId: active.invokeId,
          details: {
            entry: String(info['entry'] ?? 'unknown').slice(0, 64),
            attempted: String(info['attempted'] ?? '').slice(0, 120),
          },
        });
      }
      active.fail(
        new ExtensionHostError(
          this.mapWorkerCode(message['code']),
          String(message['message'] ?? '插件执行失败').slice(0, 300),
        ),
      );
    }
  }

  /** worker 侧只发已登记码；未知码一律收敛为 PLUGIN-ERROR（不新造码） */
  private mapWorkerCode(code: unknown): ExtensionHostErrorCode {
    const known = Object.values(EXTENSION_HOST_ERROR) as string[];
    const value = typeof code === 'string' ? code : '';
    return (
      known.includes(value) ? value : EXTENSION_HOST_ERROR.PLUGIN_ERROR
    ) as ExtensionHostErrorCode;
  }

  /** worker 发来的每条 fs 请求都重算授权：不信任子进程的路径与身份 */
  private async onWorkerFs(worker: SandboxWorker, message: Record<string, unknown>): Promise<void> {
    const active = worker.current;
    const reply = (payload: Record<string, unknown>): void => {
      worker.child.send?.({ type: 'fs-response', id: message['id'], ...payload });
    };
    if (active === null || String(message['invokeId']) !== active.invokeId) {
      reply({
        ok: false,
        code: EXTENSION_HOST_ERROR.HOST_START_REJECTED,
        message: '调用上下文已失效',
      });
      return;
    }
    try {
      reply({ ok: true, data: await this.handleFsRequest(active, message) });
    } catch (error: unknown) {
      reply({
        ok: false,
        code: error instanceof ExtensionHostError ? error.code : EXTENSION_HOST_ERROR.PLUGIN_ERROR,
        message: error instanceof Error ? error.message.slice(0, 200) : '文件操作失败',
      });
    }
  }

  private async handleFsRequest(
    active: ActiveInvoke,
    message: Record<string, unknown>,
  ): Promise<unknown> {
    const op = String(message['op']);
    const target = active.target;
    // 授权根必须与下发给子进程的 realpath 一致：/tmp → /private/tmp 场景下
    // 用未归一化的 installRoot 会把 lib 内的合法读取误判为越权（B4 回归暴露）
    const libRoot = realpathSync(path.join(this.installRoot, target.packageId, target.version));
    const workDir = realpathSync(this.workDirOf(target));
    const rawPath = String(message['path']);
    const candidate = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(workDir, rawPath);

    // snapshot 是输入文件接口（允许 allowedRoots）；其余 fs 只允许 lib/work
    const roots = op === 'snapshot' ? [...this.allowedRoots, libRoot, workDir] : [libRoot, workDir];
    if (!roots.some((root) => isInside(root, candidate))) {
      await this.audit({
        action: 'market.file.read',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        invokeId: active.invokeId,
        details: { op, reason: 'fileNotGranted' },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED, '文件不在授权范围内');
    }

    switch (op) {
      case 'snapshot':
        return this.snapshotOne(active.invokeId, target, candidate);
      case 'readFile':
      case 'stat':
      case 'lstat':
      case 'readdir':
      case 'realpath': {
        const info = await stat(candidate).catch(() => null);
        if (info === null) {
          throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件不存在或不可读');
        }
        if (op === 'stat' || op === 'lstat') {
          return { size: info.size, isFile: info.isFile(), isDirectory: info.isDirectory() };
        }
        if (op === 'readdir') {
          if (!info.isDirectory()) {
            throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '目标不是目录');
          }
          return await readdir(candidate);
        }
        if (op === 'realpath') {
          return await realpath(candidate);
        }
        if (!info.isFile() || info.size > this.maxFileBytes) {
          throw new ExtensionHostError(
            EXTENSION_HOST_ERROR.FILE_REJECTED,
            '文件不可读或超过 50MB 上限',
          );
        }
        const content = await readFile(candidate);
        await this.audit({
          action: 'market.file.read',
          result: 'ok',
          packageId: target.packageId,
          version: target.version,
          invokeId: active.invokeId,
          details: { op: 'readFile', bytes: content.byteLength },
        });
        return { base64: content.toString('base64'), bytes: content.byteLength };
      }
      default:
        // 写操作与未列出的方法一律拒绝（D-13：不回退原生 fs）
        throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED, '不支持的文件操作');
    }
  }

  private workDirOf(target: InstalledPlugin): string {
    return path.join(this.dataDirRoot, target.packageId, target.version, 'work');
  }

  private killWorker(worker: SandboxWorker): void {
    this.workers.delete(worker.key);
    if (worker.child.exitCode === null && worker.child.signalCode === null) {
      worker.child.kill('SIGKILL');
    }
  }

  private async stopAllWorkers(): Promise<void> {
    await Promise.all([...this.workers.values()].map((worker) => this.stopWorker(worker)));
  }

  /** SIGKILL 后等到 exit 事件再返回，确保子进程句柄真正释放（否则宿主进程退不掉） */
  private stopWorker(worker: SandboxWorker): Promise<void> {
    this.workers.delete(worker.key);
    const { child } = worker;
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const onExit = (): void => resolve();
      child.once('exit', onExit);
      child.kill('SIGKILL');
      // 极小概率：kill 前进程已退出但回调尚未触发，这里兜底避免永久等待
      if (child.exitCode !== null || child.signalCode !== null) {
        child.off('exit', onExit);
        resolve();
      }
    });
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
