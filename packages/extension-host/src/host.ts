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
import {
  cp,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  PluginManifestSchema,
  SkillManifestSchema,
  TemplateManifestSchema,
  type PluginManifest,
  type SignatureFile,
  type SkillManifest,
  type TemplateManifest,
} from './manifest.js';
import {
  computeContentIntegrity,
  computeManifestHash,
  computePackageDigest,
  readSignature,
  verifyPackageSignature,
} from './signature.js';
import { parseSkillYaml } from './skill-yaml.js';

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
  // v0.13：skill 数据资产的加载失败与"不可当插件调用"
  SKILL_LOAD_FAILED: 'ASTER-MKT-SKILL-LOAD-FAILED',
  SKILL_NOT_EXECUTABLE: 'ASTER-MKT-SKILL-NOT-EXECUTABLE',
  // 启停开关：禁用后调用按拒绝处理（契约 MARKET_ERRORS 已登记该码）
  DISABLED: 'ASTER-IPC-DENIED',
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
  readonly kind: 'plugin';
  readonly packageId: string;
  readonly version: string;
  readonly installedAt: string;
  readonly digest: string;
  readonly keyId: string;
  readonly manifest: PluginManifest;
}

/** Skill 是数据资产：只登记清单与摘要，不含 entry/commands，不产生沙箱进程 */
export interface InstalledSkill {
  readonly kind: 'skill';
  readonly packageId: string;
  readonly version: string;
  readonly installedAt: string;
  readonly digest: string;
  readonly keyId: string;
  readonly manifest: SkillManifest;
}

/** Template 同样是数据资产：只落盘 + 登记，不执行、不注册命令（spec/47 §2.1） */
export interface InstalledTemplate {
  readonly kind: 'template';
  readonly packageId: string;
  readonly version: string;
  readonly installedAt: string;
  readonly digest: string;
  readonly keyId: string;
  readonly manifest: TemplateManifest;
}

export type InstalledPackage = InstalledPlugin | InstalledSkill | InstalledTemplate;

/** 按 `kind` 分支解析出的清单；plugin 沿用 packageId，skill/template 用 id */
export type ParsedManifest =
  | { readonly kind: 'plugin'; readonly manifest: PluginManifest }
  | { readonly kind: 'skill'; readonly manifest: SkillManifest }
  | { readonly kind: 'template'; readonly manifest: TemplateManifest };

export interface InstalledSkillConfig {
  readonly key: string;
  readonly type: 'string' | 'number' | 'boolean' | 'enum' | 'secret';
  readonly default?: unknown;
  readonly desc: string;
  readonly needsBusinessConfirmation: boolean;
}

export interface SkillMetadata {
  readonly name: string;
  readonly summary: string;
  readonly whenToUse: readonly string[];
  readonly whenNotToUse: readonly string[];
  readonly classification: 'L1' | 'L2' | 'L3' | 'L4';
  readonly scope: readonly ('user' | 'project' | 'org' | 'market')[];
}

/** `skills.load` 的宿主返回：正文只在此处出现，绝不进入审计 */
export interface LoadedSkill {
  readonly packageId: string;
  readonly version: string;
  readonly body: string;
  readonly format: 'markdown';
  readonly metadata: SkillMetadata;
  readonly config: readonly InstalledSkillConfig[];
  readonly digest: string;
  readonly auditEventId: string;
}

export interface InstallResult {
  readonly packageId: string;
  readonly version: string;
  readonly digest: string;
  readonly keyId: string;
  readonly alreadyInstalled: boolean;
  readonly auditEventId: string;
}

/** 卸载结果：removedVersions 是真实删除的目录版本；dataDirRemoved 表示文件快照已被回滚 */
export interface UninstallResult {
  readonly packageId: string;
  readonly removedVersions: readonly string[];
  readonly dataDirRemoved: boolean;
  readonly auditEventId: string;
}

/** 更新结果：updated=false 表示市场版本不高于已安装版本，未做任何落盘 */
export interface UpdateResult {
  readonly packageId: string;
  readonly fromVersion: string | null;
  readonly toVersion: string;
  readonly updated: boolean;
  readonly auditEventId: string;
}

export interface EnableResult {
  readonly packageId: string;
  readonly enabled: boolean;
  readonly auditEventId: string;
}

/**
 * 插件拿到的文件入参描述（spec/47 §3.4.6 FileInput）。
 * 只给逻辑相对路径，不给绝对路径；正文必须经 broker（ctx.fs.read / fs 代理）读取。
 */
export interface FileInputRef {
  readonly relPath: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly mime: string;
}

/** 给 renderer 的快照摘要：同样不含绝对路径与正文预览 */
export interface InvokeSnapshot {
  readonly relPath: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface InvokeResult {
  readonly invokeId: string;
  readonly result: unknown;
  readonly snapshot: InvokeSnapshot | null;
  readonly auditEventId: string;
  readonly durationMs: number;
}

/** 一次 invoke 的授权集合项：登记后只按 relPath 精确匹配 */
interface InputAuthorization {
  readonly paramName: string;
  readonly relPath: string;
  readonly canonicalPath: string;
  readonly size: number;
  readonly sha256: string;
}

const MAX_INPUT_READ_BYTES = 20 * 1024 * 1024;

/** 扩展名 → MIME；不在表内按二进制流处理，仅作展示用途 */
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function mimeForExtension(ext: string): string {
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

/** 规范化插件提交的 relPath：只接受 dataDir 内的普通相对路径，其余一律 null */
function normalizeInputRelPath(raw: string): string | null {
  if (raw === '' || raw.includes('\\') || raw.includes('\0') || path.isAbsolute(raw)) return null;
  const segments = raw.split('/');
  if (segments.some((segment) => segment === '' || segment === '..')) return null;
  return segments.join('/');
}

export interface ExtensionHostOptions {
  /** 插件安装根目录，形如 <userData>/plugins */
  readonly installRoot: string;
  /** Skill 安装根目录；缺省为 installRoot 的兄弟目录 skills（spec/24 §2.5.1） */
  readonly skillInstallRoot?: string;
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
  readonly installed: readonly InstalledPackage[];
}

const INSTALLED_FILE = 'installed.json';

/** 启停状态单独记账：不改写 installed.json，避免安装记录与用户开关互相覆盖 */
const ENABLED_FILE = 'enabled.json';

interface EnabledFile {
  readonly schemaVersion: 1;
  /** 显式禁用的 packageId 集合；未出现即视为启用 */
  readonly disabled: readonly string[];
}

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
  private readonly skillInstallRoot: string;
  private readonly allowedRoots: readonly string[];
  private readonly trustedKeys: Readonly<Record<string, string>>;
  private readonly auditSink: AuditSink | undefined;
  private readonly maxFileBytes: number;
  private readonly invokeTimeoutMs: number;
  private readonly now: () => number;
  private readonly sandboxWorkerPath: string | undefined;
  private readonly dataDirRoot: string;
  private readonly workers = new Map<string, SandboxWorker>();
  /** invokeId → 本次调用登记的授权集合；invoke 结束即删除（AC-17 前提） */
  private readonly inputAuthorizations = new Map<string, Map<string, InputAuthorization>>();
  /**
   * 已结束的 invoke：worker 若仍拿着旧 invokeId 发起读取，审计必须记 invokeRevoked，
   * 不能因为授权集合已清空而退化成 fileNotGranted（否则会被误读成"路径越权"）
   */
  private readonly revokedInvokes = new Set<string>();
  private disposePromise: Promise<void> | undefined;

  constructor(options: ExtensionHostOptions) {
    this.installRoot = path.resolve(options.installRoot);
    this.skillInstallRoot = path.resolve(
      options.skillInstallRoot ?? path.join(this.installRoot, '..', 'skills'),
    );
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

  async list(): Promise<readonly InstalledPackage[]> {
    return (await this.readInstalled()).installed;
  }

  /**
   * 安装目录型资产包（plugin / skill）。
   * 顺序固定：清单解析 → 整包摘要/integrity/manifestHash → 先验 Ed25519（声明值）
   * → 再比对实算值 → 复制 → 记账；任何一步失败都不落地。
   * plugin 与 skill 共用同一算序，不再存在 `manifest + entry` 旧算法。
   */
  async install(sourceDir: string): Promise<InstallResult> {
    const parsed = await this.readManifest(sourceDir);
    const { manifest } = parsed;
    // plugin 沿用 M1 的 packageId 字段；skill/template 按规范用点号分层 id
    const packageId = parsed.kind === 'plugin' ? parsed.manifest.packageId : parsed.manifest.id;
    const version = manifest.version;

    const [digest, integrity, manifestHash, signature] = await Promise.all([
      computePackageDigest(sourceDir),
      computeContentIntegrity(sourceDir),
      computeManifestHash(sourceDir),
      this.readSignatureOrThrow(sourceDir),
    ]);

    if (this.trustedKeys[signature.keyId] === undefined) {
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId,
        version,
        details: { reason: 'keyUnknown', keyId: signature.keyId },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.KEY_UNKNOWN, '签名密钥不在当前信任环');
    }

    // 第一道：先验 Ed25519。签名只保护 signature.json 的声明字段，验签失败即终止，
    // 不得继续比对实算值，否则会把"签名被改"和"内容被改"混为一谈。
    if (!verifyPackageSignature(signature, this.trustedKeys)) {
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId,
        version,
        details: { reason: 'signature', keyId: signature.keyId },
      });
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.INTEGRITY_MISMATCH,
        `${parsed.kind} 包签名校验失败：signature`,
      );
    }

    // 第二道：验签通过后才比对实算值；三项各自落一条 deny 审计，失败原因必须可分别取证。
    const failures: string[] = [];
    if (manifest.integrity.hash !== integrity) {
      failures.push('integrityHash');
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId,
        version,
        details: { reason: 'integrityHash', expected: manifest.integrity.hash, actual: integrity },
      });
    }
    if (signature.digest !== digest) {
      failures.push('digest');
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId,
        version,
        details: { reason: 'digest', expected: signature.digest, actual: digest },
      });
    }
    if (signature.manifestHash !== undefined && signature.manifestHash !== manifestHash) {
      failures.push('manifestHash');
      await this.audit({
        action: 'market.install',
        result: 'deny',
        packageId,
        version,
        details: {
          reason: 'manifestHash',
          expected: signature.manifestHash,
          actual: manifestHash,
        },
      });
    }
    if (failures.length > 0) {
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.INTEGRITY_MISMATCH,
        `${parsed.kind} 包内容与签名不一致：${failures.join(', ')}`,
      );
    }

    const current = await this.readInstalled();
    const existing = current.installed.find(
      (item) => item.packageId === packageId && item.version === version,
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

    // plugin 落插件根；skill/template 同为数据资产，落数据资产根
    const root = parsed.kind === 'plugin' ? this.installRoot : this.skillInstallRoot;
    const target = path.join(root, packageId, version);
    try {
      await mkdir(target, { recursive: true });
      await cp(sourceDir, target, { recursive: true, force: true });
    } catch (error: unknown) {
      // 复制失败时清掉本次半成品目录：已安装的旧版本必须保持逐字节不变
      await rm(target, { recursive: true, force: true });
      throw error;
    }

    const base = {
      packageId,
      version,
      installedAt: new Date(this.now()).toISOString(),
      digest,
      keyId: signature.keyId,
    };
    const installed: InstalledPackage =
      parsed.kind === 'skill'
        ? { kind: 'skill', ...base, manifest: parsed.manifest }
        : parsed.kind === 'template'
          ? { kind: 'template', ...base, manifest: parsed.manifest }
          : { kind: 'plugin', ...base, manifest: parsed.manifest };
    const next: InstalledFile = {
      schemaVersion: 1,
      installed: [...current.installed, installed],
    };
    // 记账文件固定放在插件根目录；skill 目录在兄弟目录，需先确保记账根存在
    await this.writeInstalled(next);
    const event = await this.audit({
      action: 'market.install',
      result: 'allow',
      packageId,
      version,
      details: { digest, keyId: signature.keyId, kind: parsed.kind },
    });
    return { ...installed, alreadyInstalled: false, auditEventId: event.eventId };
  }

  /**
   * 更新到 sourceDir 指向的新版本。
   * 顺序固定：版本对比 → 验签安装（含复制到新版本目录）→ 删除旧版本目录与记账。
   * 验签/复制失败时 install 不落地，旧版本目录与 installed.json 保持逐字节不变；
   * 数据目录（文件快照 + 插件工作区）不动，用户配置继续沿用。
   */
  async update(packageId: string, sourceDir: string): Promise<UpdateResult> {
    const before = await this.readInstalled();
    const existing = before.installed.filter((item) => item.packageId === packageId);
    if (existing.length === 0) {
      await this.audit({
        action: 'market.update',
        result: 'deny',
        packageId,
        version: '',
        details: { reason: 'notInstalled' },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.INSTALL_FAILED, '插件尚未安装，无法更新');
    }
    const parsed = await this.readManifest(sourceDir);
    const incomingId = parsed.kind === 'plugin' ? parsed.manifest.packageId : parsed.manifest.id;
    const toVersion = parsed.manifest.version;
    const fromVersion = existing[existing.length - 1]?.version ?? null;
    if (incomingId !== packageId) {
      await this.audit({
        action: 'market.update',
        result: 'deny',
        packageId,
        version: fromVersion ?? '',
        details: { reason: 'packageIdMismatch', incomingId },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.INSTALL_FAILED, '更新包 packageId 不一致');
    }
    // 版本未变：不做任何落盘，只记一条"已是最新"审计；页面据 updated=false 收敛按钮
    if (existing.some((item) => item.version === toVersion)) {
      const event = await this.audit({
        action: 'market.update',
        result: 'allow',
        packageId,
        version: toVersion,
        details: { upToDate: true, fromVersion },
      });
      return { packageId, fromVersion, toVersion, updated: false, auditEventId: event.eventId };
    }

    const result = await this.install(sourceDir);
    const oldVersions = new Set(existing.map((item) => item.version));
    for (const old of existing) {
      const root = old.kind === 'plugin' ? this.installRoot : this.skillInstallRoot;
      await rm(path.join(root, packageId, old.version), { recursive: true, force: true });
      this.killWorkersFor(packageId, old.version);
    }
    // install 已把新旧两版都写进账本；这里一次性原子重写，只保留新版本记录
    const after = await this.readInstalled();
    await this.writeInstalled({
      schemaVersion: 1,
      installed: after.installed.filter(
        (item) => !(item.packageId === packageId && oldVersions.has(item.version)),
      ),
    });
    const event = await this.audit({
      action: 'market.update',
      result: 'allow',
      packageId,
      version: toVersion,
      details: { fromVersion, digest: result.digest, keyId: result.keyId },
    });
    return { packageId, fromVersion, toVersion, updated: true, auditEventId: event.eventId };
  }

  /**
   * 真卸载：删各版本包目录、清启停状态、回滚插件数据目录（含文件快照 inputs 与 work）。
   * 审计必须在删除之后写，确保 details 反映真实结果而不是意图。
   */
  async uninstall(packageId: string): Promise<UninstallResult> {
    const current = await this.readInstalled();
    const targets = current.installed.filter((item) => item.packageId === packageId);
    if (targets.length === 0) {
      await this.audit({
        action: 'market.uninstall',
        result: 'deny',
        packageId,
        version: '',
        details: { reason: 'notInstalled' },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.INSTALL_FAILED, '插件尚未安装，无法卸载');
    }
    const removedVersions: string[] = [];
    for (const target of targets) {
      const root = target.kind === 'plugin' ? this.installRoot : this.skillInstallRoot;
      await rm(path.join(root, packageId, target.version), { recursive: true, force: true });
      this.killWorkersFor(packageId, target.version);
      removedVersions.push(target.version);
    }
    // 文件快照回滚：dataDir 下只有宿主写入的 inputs/** 与插件 work/**，整目录删除即恢复原状
    let dataDirRemoved = false;
    try {
      await stat(path.join(this.dataDirRoot, packageId));
      await rm(path.join(this.dataDirRoot, packageId), { recursive: true, force: true });
      dataDirRemoved = true;
    } catch {
      // 从未产生快照的插件没有数据目录，属正常情形
    }
    await this.writeInstalled({
      schemaVersion: 1,
      installed: current.installed.filter((item) => item.packageId !== packageId),
    });
    const disabled = await this.readDisabled();
    if (disabled.includes(packageId)) {
      await this.writeDisabled(disabled.filter((id) => id !== packageId));
    }
    const event = await this.audit({
      action: 'market.uninstall',
      result: 'allow',
      packageId,
      version: removedVersions.join(','),
      details: { removedVersions, dataDirRemoved },
    });
    return { packageId, removedVersions, dataDirRemoved, auditEventId: event.eventId };
  }

  /** 未出现在 enabled.json 的 disabled 集合即视为启用（默认开启） */
  async isEnabled(packageId: string): Promise<boolean> {
    return !(await this.readDisabled()).includes(packageId);
  }

  async setEnabled(packageId: string, enabled: boolean): Promise<EnableResult> {
    const installed = await this.readInstalled();
    if (!installed.installed.some((item) => item.packageId === packageId)) {
      await this.audit({
        action: 'market.setEnabled',
        result: 'deny',
        packageId,
        version: '',
        details: { reason: 'notInstalled', enabled },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.INSTALL_FAILED, '插件尚未安装，无法启停');
    }
    const disabled = await this.readDisabled();
    const next = enabled
      ? disabled.filter((id) => id !== packageId)
      : disabled.includes(packageId)
        ? disabled
        : [...disabled, packageId];
    await this.writeDisabled(next);
    const event = await this.audit({
      action: 'market.setEnabled',
      result: 'allow',
      packageId,
      version: installed.installed.find((item) => item.packageId === packageId)?.version ?? '',
      details: { enabled },
    });
    return { packageId, enabled, auditEventId: event.eventId };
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
    // skill/template 是数据资产：错用 invoke 必须给出独立错误码，不能伪装成"宿主启动被拒"
    if (target.kind !== 'plugin') {
      await this.audit({
        action: 'market.invoke',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        details: { commandId: input.commandId, reason: 'skillNotExecutable' },
      });
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.SKILL_NOT_EXECUTABLE,
        'Skill 是声明式数据资产，不支持 invoke',
      );
    }
    const command = target.manifest.commands.find((item) => item.id === input.commandId);
    if (command === undefined) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.HOST_START_REJECTED, '命令未在清单中声明');
    }
    // 启停开关在命令解析之后判定：禁用是"用户显式关闭"，不能被误报成命令不存在
    if (!(await this.isEnabled(target.packageId))) {
      await this.audit({
        action: 'market.invoke',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        details: { commandId: input.commandId, reason: 'disabled' },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.DISABLED, '插件已被禁用，拒绝调用');
    }

    const invokeId = randomUUID();
    const startedAt = this.now();
    let byParam: Record<string, FileInputRef>;
    let firstSnapshot: InvokeSnapshot | null;
    try {
      const prepared = await this.snapshotFiles(invokeId, target, input.files ?? {});
      byParam = prepared.byParam;
      firstSnapshot = prepared.first;
    } catch (error: unknown) {
      // 快照任一步失败：本次 invoke 的 inputs 目录与授权集合一并作废
      await this.cleanupInputs(target, invokeId);
      throw error;
    }
    // 只传纯数据：跨进程后不存在宿主 realm 引用，constructor 链拿不回主进程
    const payload = {
      packageId: target.packageId,
      version: target.version,
      commandId: command.id,
      // 文件参数只暴露逻辑相对路径与摘要，正文由 broker 按本次授权读取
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
    } finally {
      // 授权按 invoke 生效：调用结束即撤销授权并删除 inputs/<invokeId>
      await this.cleanupInputs(target, invokeId);
    }

    const durationMs = this.now() - startedAt;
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

  /**
   * 读取已安装 Skill 的 SKILL.md 正文与 skill.yaml 元数据。
   *
   * 只允许按 packageId/version 定位，不接受路径入参；正文不写入任何审计事件。
   * 未安装、缺文件、元数据与清单不一致一律 `SKILL-LOAD-FAILED`。
   */
  async loadSkill(input: {
    readonly packageId: string;
    readonly version?: string;
  }): Promise<LoadedSkill> {
    const installed = await this.readInstalled();
    const candidates = installed.installed.filter(
      (item): item is InstalledSkill =>
        item.kind === 'skill' &&
        item.packageId === input.packageId &&
        (input.version === undefined || item.version === input.version),
    );
    if (candidates.length === 0) {
      await this.audit({
        action: 'skills.load',
        result: 'deny',
        packageId: input.packageId,
        version: input.version ?? '',
        details: { reason: 'notInstalled' },
      });
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.SKILL_LOAD_FAILED,
        'Skill 未安装或版本不存在',
      );
    }
    // 无显式 version 时取最近安装的版本（M1 未实现 active 指针，按 installedAt 兜底）
    const target = candidates.reduce((latest, item) =>
      item.installedAt > latest.installedAt ? item : latest,
    );

    try {
      const dir = path.join(this.skillInstallRoot, target.packageId, target.version);
      const body = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
      const yaml = parseSkillYaml(await readFile(path.join(dir, 'skill.yaml'), 'utf8'));
      if (yaml.id !== target.manifest.id || yaml.version !== target.manifest.version) {
        throw new Error('skill.yaml 的 id/version 与 manifest.json 不一致');
      }
      if (body.trim() === '') throw new Error('SKILL.md 正文为空');

      const metadata: SkillMetadata = {
        name: yaml.name['zh-CN'],
        summary:
          yaml.summary?.['zh-CN'] ?? target.manifest.summary?.['zh-CN'] ?? yaml.name['zh-CN'],
        whenToUse: yaml.whenToUse,
        whenNotToUse: yaml.whenNotToUse,
        classification: yaml.classification ?? target.manifest.classification,
        scope: yaml.scope,
      };
      const config = yaml.config.map((field) =>
        field.default === undefined
          ? {
              key: field.key,
              type: field.type,
              desc: field.desc,
              needsBusinessConfirmation: field.needsBusinessConfirmation,
            }
          : {
              key: field.key,
              type: field.type,
              default: field.default,
              desc: field.desc,
              needsBusinessConfirmation: field.needsBusinessConfirmation,
            },
      );
      // 审计只记元数据：正文、config 值一律不落
      const event = await this.audit({
        action: 'skills.load',
        result: 'ok',
        packageId: target.packageId,
        version: target.version,
        details: {
          digest: target.digest,
          bytes: Buffer.byteLength(body, 'utf8'),
          configKeys: config.map((field) => field.key),
        },
      });
      return {
        packageId: target.packageId,
        version: target.version,
        body,
        format: 'markdown',
        metadata,
        config,
        digest: target.digest,
        auditEventId: event.eventId,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await this.audit({
        action: 'skills.load',
        result: 'fail',
        packageId: target.packageId,
        version: target.version,
        details: { reason: 'loadFailed', message },
      });
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.SKILL_LOAD_FAILED,
        `Skill 加载失败：${message}`,
      );
    }
  }

  /** 按 manifest.kind 分支选 schema；skill 不复用 PluginManifestSchema */
  private async readManifest(sourceDir: string): Promise<ParsedManifest> {
    try {
      const raw = await readFile(path.join(sourceDir, 'manifest.json'), 'utf8');
      const parsed = JSON.parse(raw) as { kind?: unknown };
      if (parsed.kind === 'skill') {
        return { kind: 'skill', manifest: SkillManifestSchema.parse(parsed) };
      }
      if (parsed.kind === 'template') {
        return { kind: 'template', manifest: TemplateManifestSchema.parse(parsed) };
      }
      // 兼容 M1 旧 plugin 清单：无 kind 字段，只有 entry/commands
      if (parsed.kind === undefined || parsed.kind === 'plugin') {
        return { kind: 'plugin', manifest: PluginManifestSchema.parse(parsed) };
      }
      throw new Error(`不支持的资产类型：${String(parsed.kind)}`);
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
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.installed)) {
        return { schemaVersion: 1, installed: [] };
      }
      // M1 旧记账文件没有 kind；读取时补成 plugin，避免升级后列表把老插件当未知类型
      return {
        schemaVersion: 1,
        installed: parsed.installed.map((item) => ({
          ...item,
          kind: item.kind === 'skill' ? 'skill' : item.kind === 'template' ? 'template' : 'plugin',
        })) as readonly InstalledPackage[],
      };
    } catch {
      // 首次运行没有记账文件，按空清单处理
      return { schemaVersion: 1, installed: [] };
    }
  }

  /**
   * 记账写入采用 tmp + rename：安装/更新/卸载要么整体生效，要么保持旧文件，
   * 避免进程中断留下半截 JSON 让下次启动把已安装插件当成未安装。
   */
  private async writeInstalled(file: InstalledFile): Promise<void> {
    await mkdir(this.installRoot, { recursive: true });
    const target = path.join(this.installRoot, INSTALLED_FILE);
    const tmp = `${target}.tmp`;
    await writeFile(tmp, JSON.stringify(file, null, 2));
    await rename(tmp, target);
  }

  private async readDisabled(): Promise<readonly string[]> {
    try {
      const raw = await readFile(path.join(this.installRoot, ENABLED_FILE), 'utf8');
      const parsed = JSON.parse(raw) as EnabledFile;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.disabled)) return [];
      return parsed.disabled.filter((id): id is string => typeof id === 'string');
    } catch {
      // 没有启停文件 = 全部默认启用
      return [];
    }
  }

  private async writeDisabled(disabled: readonly string[]): Promise<void> {
    await mkdir(this.installRoot, { recursive: true });
    const target = path.join(this.installRoot, ENABLED_FILE);
    const tmp = `${target}.tmp`;
    await writeFile(tmp, JSON.stringify({ schemaVersion: 1, disabled }, null, 2));
    await rename(tmp, target);
  }

  /**
   * 把用户选中的文件复制到本插件的 inputs/<invokeId>/<paramName>/，并登记本次 invoke 的授权集合。
   * spec/47 §3.4.6：插件只看到 relPath，正文必须经 broker 读取。
   */
  private async snapshotFiles(
    invokeId: string,
    target: InstalledPlugin,
    files: Readonly<Record<string, string>>,
  ): Promise<{ byParam: Record<string, FileInputRef>; first: InvokeSnapshot | null }> {
    const byParam: Record<string, FileInputRef> = {};
    const authorizations = new Map<string, InputAuthorization>();
    this.inputAuthorizations.set(invokeId, authorizations);
    let first: InvokeSnapshot | null = null;
    for (const [paramName, filePath] of Object.entries(files)) {
      const input = await this.snapshotOne(invokeId, target, filePath, paramName, authorizations);
      byParam[paramName] = input;
      first ??= { relPath: input.relPath, bytes: input.size, sha256: input.sha256 };
    }
    return { byParam, first };
  }

  private async snapshotOne(
    invokeId: string,
    target: InstalledPlugin,
    filePath: string,
    paramName: string,
    authorizations: Map<string, InputAuthorization>,
  ): Promise<FileInputRef> {
    const absolute = path.resolve(filePath);
    // 用户选文件时的授权根校验（授权根由生产装配按配置注入）
    if (!this.allowedRoots.some((root) => isInside(root, absolute))) {
      await this.audit({
        action: 'market.file.snapshot',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        invokeId,
        details: { paramName, reason: 'fileNotGranted' },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED, '文件不在授权范围内');
    }
    // lstat 拒绝符号链接：避免用户选中的软链把授权扩到任意路径
    const info = await lstat(absolute).catch(() => null);
    if (info === null) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件不存在或不可读');
    }
    if (!info.isFile()) {
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '入参必须是常规文件');
    }
    // 50MB 上限在 main 侧按字节判定；超限既不复制也不登记授权
    if (info.size > this.maxFileBytes) {
      await this.audit({
        action: 'market.file.snapshot',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        invokeId,
        details: { paramName, reason: 'tooLarge', bytes: info.size },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件超过 50MB 上限');
    }

    const ext = path.extname(absolute).toLowerCase();
    const fileName = ext === '' ? 'input' : `input${ext}`;
    const destDir = path.join(this.inputsDirOf(target, invokeId), paramName);
    const destPath = path.join(destDir, fileName);
    await mkdir(destDir, { recursive: true });
    await cp(absolute, destPath);
    // 复制后复核，防止复制期间源文件被替换或放大
    const copied = await lstat(destPath).catch(() => null);
    if (copied === null || !copied.isFile() || copied.size > this.maxFileBytes) {
      await this.audit({
        action: 'market.file.snapshot',
        result: 'deny',
        packageId: target.packageId,
        version: target.version,
        invokeId,
        details: { paramName, reason: 'tooLarge' },
      });
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件超过 50MB 上限');
    }
    const bytes = await readFile(destPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const canonicalPath = await realpath(destPath);
    const relPath = `inputs/${invokeId}/${paramName}/${fileName}`;
    authorizations.set(relPath, {
      paramName,
      relPath,
      canonicalPath,
      size: bytes.byteLength,
      sha256,
    });
    // 审计不落绝对路径（spec/47：renderer 与审计均只看到逻辑路径）
    await this.audit({
      action: 'market.file.snapshot',
      result: 'allow',
      packageId: target.packageId,
      version: target.version,
      invokeId,
      details: { paramName, relPath, bytes: bytes.byteLength, sha256 },
    });
    return {
      relPath,
      name: path.basename(absolute).slice(0, 128),
      size: bytes.byteLength,
      sha256,
      mime: mimeForExtension(ext),
    };
  }

  /** invoke 结束（成功/失败/超时）统一撤销授权并清空 inputs/<invokeId> */
  private async cleanupInputs(target: InstalledPlugin, invokeId: string): Promise<void> {
    this.inputAuthorizations.delete(invokeId);
    // 记住已撤销的 invokeId（有界，仅用于审计归因）
    this.revokedInvokes.add(invokeId);
    if (this.revokedInvokes.size > 64) {
      const oldest = this.revokedInvokes.values().next().value;
      if (oldest !== undefined) this.revokedInvokes.delete(oldest);
    }
    await rm(this.inputsDirOf(target, invokeId), { recursive: true, force: true }).catch(
      () => undefined,
    );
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
      // existsSync 在 worker 侧本地判定（不能同步回主进程），只认本 invoke 已授权的 relPath
      const authorizedRelPaths = [...(this.inputAuthorizations.get(invokeId)?.keys() ?? [])];
      worker.child.send?.(
        { type: 'invoke', invokeId, entryPath, payload, authorizedRelPaths },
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
        // 注意：Node 22 的 permission model 没有网络维度（实测 --help 只有
        // addons/child-process/fs-read/fs-write/wasi/worker，不存在 --allow-net/--deny-net）。
        // 因此"子进程不能出网"不来自这里，而来自 sandbox-worker.cjs 第 3 节的全局摘除
        // + 本 execArgv 里 --permission 对 child_process/worker_threads 的原生拒绝（@sam）
        '--permission',
        `--allow-fs-read=${libRoot}`,
        `--allow-fs-read=${workDir}`,
        `--allow-fs-read=${workerPath}`,
        '--max-old-space-size=384',
      ],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // 同步桥评估结论：child_process 的 IPC 序列化不接受 SharedArrayBuffer
      //（实测报 "SharedArrayBuffer could not be cloned"），故保持 json；
      // 同步 fs API 改为"显式抛错 + prohibit 审计"（见 sandbox-worker.cjs）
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
    if (message['type'] === 'fsAudit') {
      this.onWorkerAudit(worker, message);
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
      // invoke 已结束（授权撤销）仍收到读取：代理面有拒绝就必须在审计面留痕
      const identity =
        active === null
          ? this.workerIdentity(worker)
          : { packageId: active.target.packageId, version: active.target.version };
      const invokeId = typeof message['invokeId'] === 'string' ? message['invokeId'] : undefined;
      await this.audit({
        action: 'market.file.read',
        result: 'deny',
        packageId: identity.packageId,
        version: identity.version,
        ...(invokeId === undefined ? {} : { invokeId }),
        details: { op: this.readOpOf(message), bytes: 0, reason: 'invokeRevoked' },
      });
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
    const op = this.readOpOf(message);
    const target = active.target;
    // 授权根必须与下发给子进程的 realpath 一致：/tmp → /private/tmp 场景下
    // 用未归一化的 installRoot 会把 lib 内的合法读取误判为越权（B4 回归暴露）
    const libRoot = realpathSync(path.join(this.installRoot, target.packageId, target.version));
    const workDir = realpathSync(this.workDirOf(target));
    const rawPath = String(message['path']);
    const relPath = normalizeInputRelPath(rawPath);

    // ctx.fs.read / createReadStream 分片只认本次 invoke 的授权集合
    if (op === 'read' || op === 'createReadStream') {
      const bytes = await this.readAuthorizedBytes(active, rawPath, op, message);
      return { base64: bytes.toString('base64'), bytes: bytes.byteLength };
    }
    // readFile 有两个来源：ctx.fs.readFile(relPath) 认授权集合；
    // require('fs').readFile(lib/work 路径) 走放行根（插件自身资源，B4 依赖此路径）
    if (op === 'readFile') {
      const authorized =
        relPath === null
          ? false
          : (this.inputAuthorizations.get(active.invokeId)?.has(relPath) ?? false);
      if (authorized) {
        const bytes = await this.readAuthorizedBytes(active, rawPath, op, message);
        return { base64: bytes.toString('base64'), bytes: bytes.byteLength };
      }
    }
    // 相对路径落在 inputs/ 但不在集合内（典型：新 invoke 读旧 relPath）→ 明确拒绝
    if (relPath !== null && relPath.startsWith('inputs/')) {
      await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.FILE_NOT_GRANTED,
        '文件不在本次调用的授权范围内',
      );
    }

    const candidate = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(workDir, rawPath);

    if (![libRoot, workDir].some((root) => isInside(root, candidate))) {
      await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED, '文件不在授权范围内');
    }

    switch (op) {
      case 'readFile': {
        const info = await stat(candidate).catch(() => null);
        if (info === null || !info.isFile() || info.size > this.maxFileBytes) {
          await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
          throw new ExtensionHostError(
            EXTENSION_HOST_ERROR.FILE_REJECTED,
            '文件不可读或超过 50MB 上限',
          );
        }
        const content = await readFile(candidate);
        await this.auditRead(active, 'ok', op, content.byteLength, 'ok');
        return { base64: content.toString('base64'), bytes: content.byteLength };
      }
      case 'stat':
      case 'lstat':
      case 'readdir':
      case 'realpath': {
        const info = await stat(candidate).catch(() => null);
        if (info === null) {
          await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
          throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件不存在或不可读');
        }
        if (op === 'stat' || op === 'lstat') {
          await this.auditRead(active, 'ok', op, 0, 'ok');
          return { size: info.size, isFile: info.isFile(), isDirectory: info.isDirectory() };
        }
        if (op === 'readdir') {
          if (!info.isDirectory()) {
            await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
            throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '目标不是目录');
          }
          await this.auditRead(active, 'ok', op, 0, 'ok');
          return await readdir(candidate);
        }
        await this.auditRead(active, 'ok', op, 0, 'ok');
        return await realpath(candidate);
      }
      default:
        // 写操作与未列出的方法一律拒绝（D-13：不回退原生 fs）
        await this.auditRead(active, 'deny', op, 0, 'opUnsupported');
        throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED, '不支持的文件操作');
    }
  }

  /** 分片读取归一为一个可复算的 op：createReadStream 的每次分片都记同名 op */
  private readOpOf(message: Record<string, unknown>): string {
    return message['via'] === 'createReadStream'
      ? 'createReadStream'
      : String(message['op'] ?? 'read');
  }

  /**
   * broker 读取文件入参：只认本 invoke 的授权集合，路径/符号链接/大小/范围四重校验。
   * op='read'：分片读取（单次 ≤20MB）；op='readFile'：整文件（≤50MB）；
   * op='createReadStream'：worker 侧按 ≤1MB 分帧发起，语义同 'read'。
   */
  private async readAuthorizedBytes(
    active: ActiveInvoke,
    rawPath: string,
    op: string,
    message: Record<string, unknown>,
  ): Promise<Buffer> {
    // 归因优先：invoke 已结束（授权撤销）时 reason 必须是 invokeRevoked，
    // 不能落到 fileNotGranted —— 否则复查会把"授权已过期"误读成"路径越权"。
    // 该判定必须前置于授权集合匹配，覆盖流存活到 invoke 结束后的迟到读请求。（@sam）
    const requestInvokeId =
      typeof message['invokeId'] === 'string' && message['invokeId'].length > 0
        ? message['invokeId']
        : active.invokeId;
    if (this.revokedInvokes.has(requestInvokeId)) {
      await this.audit({
        action: 'market.file.read',
        result: 'deny',
        packageId: active.target.packageId,
        version: active.target.version,
        invokeId: requestInvokeId,
        details: { op, bytes: 0, reason: 'invokeRevoked' },
      });
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.HOST_START_REJECTED,
        '调用已结束，文件授权已撤销',
      );
    }

    const relPath = normalizeInputRelPath(rawPath);
    const entry =
      relPath === null ? undefined : this.inputAuthorizations.get(active.invokeId)?.get(relPath);
    if (entry === undefined) {
      await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.FILE_NOT_GRANTED,
        '文件不在本次调用的授权范围内',
      );
    }
    // 登记后路径被替换/移动（含符号链接）一律拒绝
    const resolved = await realpath(entry.canonicalPath).catch(() => null);
    const info = resolved === null ? null : await lstat(resolved).catch(() => null);
    if (resolved !== entry.canonicalPath || info === null || !info.isFile()) {
      await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.FILE_NOT_GRANTED,
        '文件不在本次调用的授权范围内',
      );
    }
    if (info.size > this.maxFileBytes) {
      await this.auditRead(active, 'deny', op, 0, 'tooLarge');
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '文件超过 50MB 上限');
    }

    const range = this.resolveReadRange(message, op, info.size);
    if (range === null) {
      await this.auditRead(active, 'deny', op, 0, 'invalidRange');
      throw new ExtensionHostError(EXTENSION_HOST_ERROR.FILE_REJECTED, '读取范围非法');
    }
    const { offset, length } = range;
    if (length === 0) {
      await this.auditRead(active, 'ok', op, 0, 'ok');
      return Buffer.alloc(0);
    }
    // 只读请求窗口：流式分帧（1MB/次）时不做整文件重复读取
    const handle = await open(entry.canonicalPath, 'r').catch(() => null);
    if (handle === null) {
      await this.auditRead(active, 'deny', op, 0, 'fileNotGranted');
      throw new ExtensionHostError(
        EXTENSION_HOST_ERROR.FILE_NOT_GRANTED,
        '文件不在本次调用的授权范围内',
      );
    }
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      const chunk = buffer.subarray(0, bytesRead);
      await this.auditRead(active, 'ok', op, chunk.byteLength, 'ok');
      return chunk;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  /** 范围解析：readFile 读整文件；read/createReadStream 按 offset/length（单次 ≤20MB） */
  private resolveReadRange(
    message: Record<string, unknown>,
    op: string,
    size: number,
  ): { offset: number; length: number } | null {
    if (op === 'readFile') return { offset: 0, length: size };
    const rawOffset = message['offset'];
    const rawLength = message['length'];
    let offset = 0;
    let length = Math.min(MAX_INPUT_READ_BYTES, size);
    if (rawOffset !== undefined && rawOffset !== null) {
      if (!Number.isInteger(rawOffset) || (rawOffset as number) < 0) return null;
      offset = rawOffset as number;
    }
    if (rawLength !== undefined && rawLength !== null) {
      if (!Number.isInteger(rawLength) || (rawLength as number) <= 0) return null;
      if ((rawLength as number) > MAX_INPUT_READ_BYTES) return null;
      length = rawLength as number;
    }
    if (offset > size) offset = size;
    return { offset, length: Math.min(length, size - offset) };
  }

  /** worker 主动声明代理面的 ok/deny（同步 API / 写操作 / existsSync）：统一落 market.file.read */
  private onWorkerAudit(worker: SandboxWorker, message: Record<string, unknown>): void {
    const identity = this.workerIdentity(worker);
    const invokeId = typeof message['invokeId'] === 'string' ? message['invokeId'] : undefined;
    const op = String(message['op'] ?? 'unknown').slice(0, 64);
    /*
     * `net-` 前缀的拒绝不是"一次失败的文件读取"：出网越权必须落 market.plugin.violation。
     * 否则 §0 不可妥协项 #1（代码默认不出内网）的失败事件在审计里与文件读取同形，
     * 永远统计不到分母（v1 安全审查 B-1）。这里只做**已有通道的分流**，不新增协议。
     */
    if (op.startsWith('net-')) {
      const separator = op.indexOf(':');
      void this.audit({
        action: 'market.plugin.violation',
        result: 'deny',
        packageId: identity.packageId,
        version: identity.version,
        ...(invokeId === undefined || invokeId === '' ? {} : { invokeId }),
        details: {
          entry: (separator > 0 ? op.slice(0, separator) : op).slice(0, 64),
          attempted: op.slice(0, 120),
        },
      });
      return;
    }
    void this.audit({
      action: 'market.file.read',
      result: message['result'] === 'ok' ? 'ok' : 'deny',
      packageId: identity.packageId,
      version: identity.version,
      ...(invokeId === undefined || invokeId === '' ? {} : { invokeId }),
      details: {
        op,
        bytes: Number.isInteger(message['bytes']) ? (message['bytes'] as number) : 0,
        reason: String(message['reason'] ?? 'prohibited').slice(0, 64),
      },
    });
  }

  /** worker 存活但 invoke 已结束时，审计仍要能归属到插件（key 形如 packageId@version） */
  private workerIdentity(worker: SandboxWorker): { packageId: string; version: string } {
    const at = worker.key.lastIndexOf('@');
    return { packageId: worker.key.slice(0, at), version: worker.key.slice(at + 1) };
  }

  /** market.file.read 审计：ok 与 deny 都记，details 固定含 op/bytes/reason */
  private async auditRead(
    active: ActiveInvoke,
    result: 'ok' | 'deny',
    op: string,
    bytes: number,
    reason: string,
  ): Promise<void> {
    await this.audit({
      action: 'market.file.read',
      result,
      packageId: active.target.packageId,
      version: active.target.version,
      invokeId: active.invokeId,
      details: { op, bytes, reason },
    });
  }

  private workDirOf(target: InstalledPlugin): string {
    return path.join(this.dataDirRoot, target.packageId, target.version, 'work');
  }

  /** 本插件的文件入参根：dataDir/inputs，按 invoke 再分子目录 */
  private inputsDirOf(target: InstalledPlugin, invokeId: string): string {
    return path.join(this.dataDirRoot, target.packageId, target.version, 'inputs', invokeId);
  }

  private killWorker(worker: SandboxWorker): void {
    this.workers.delete(worker.key);
    if (worker.child.exitCode === null && worker.child.signalCode === null) {
      worker.child.kill('SIGKILL');
    }
  }

  /** 卸载/更新时按 packageId(+version) 回收沙箱进程，避免旧代码继续持有文件句柄 */
  private killWorkersFor(packageId: string, version?: string): void {
    const prefix = `${packageId}@`;
    for (const [key, worker] of [...this.workers.entries()]) {
      if (!key.startsWith(prefix)) continue;
      if (version !== undefined && key !== `${prefix}${version}`) continue;
      this.killWorker(worker);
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
