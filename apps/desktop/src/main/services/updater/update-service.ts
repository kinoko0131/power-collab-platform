/**
 * 客户端更新服务：检查 / 下载 / 校验 / 安装状态机（spec/29 §11）。
 *
 * 设计底线：
 * - 检查永不抛到启动路径，失败只记状态并按指数退避；
 * - 签名/防重放/降级失败零写入；
 * - 未签名产物只走 unsigned-handoff，绝不原地替换；
 * - MDM 管理设备只检查、不下载、不安装；
 * - 工作态 W-RUN 或有未应用 diff 时只挂起提示，不弹模态、不自动重启。
 *
 * 作者：Sam（@sam）
 */
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { UpdateEvent, UpdateStatus } from '@aster/contracts';
import { deviceHashPrefix, isInRollout, normalizeChannel } from './channel.js';
import { downloadArtifact } from './download.js';
import { detectInstallMode, type InstallModeDecision } from './install-mode.js';
import { evaluateManifest, type TrustedKey } from './manifest.js';
import {
  DEFAULT_UPDATER_TIMING,
  backoffDelay,
  initialDelay,
  type UpdaterTiming,
} from './scheduler.js';
import {
  acquireLock,
  loadUpdaterState,
  releaseLock,
  saveUpdaterState,
  type PersistedUpdaterState,
} from './state-store.js';
import { UpdaterError, isUpdaterError } from './updater-error.js';
import { compareVersions } from './version.js';

/** signed-managed 模式的替换器；测试注入替身，断言参数，不真动文件系统 */
export interface ManagedInstaller {
  apply(input: {
    readonly sourcePath: string;
    readonly targetPath: string;
    readonly quitStrategy: 'relaunch';
  }): Promise<void>;
}

export interface WorkState {
  readonly state: string;
  readonly dirty: boolean;
}

export interface UpdateServiceDeps {
  readonly baseUrl: string;
  readonly channel: string;
  readonly currentVersion: string;
  readonly currentBuild: number;
  readonly appPath: string;
  readonly workDir: string;
  readonly deviceId: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly trustedKeys: readonly TrustedKey[];
  readonly managed?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly codesign?: (appPath: string) => Promise<{ ok: boolean; output: string }>;
  readonly isWritable?: (path: string) => boolean;
  readonly freeBytes?: (dir: string) => Promise<number>;
  readonly installer?: ManagedInstaller;
  readonly emit?: (event: UpdateEvent) => void;
  readonly getWorkState?: () => WorkState;
  readonly secretsProbe?: () => Promise<boolean>;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly timing?: UpdaterTiming;
  readonly logger?: (message: string) => void;
  readonly departmentId?: string;
  readonly downloadIdleTimeoutMs?: number;
  /**
   * 清单路径。默认沿用静态源 `<channel>/manifest.json`；
   * 生产装配传入服务端通道端点 `updates/<platform>/<arch>/<channel>/manifest.json`。
   */
  readonly manifestPath?: (input: {
    readonly channel: string;
    readonly platform: NodeJS.Platform;
    readonly arch: string;
  }) => string;
}

const IDLE_WORK_STATES = new Set(['W-SETTLED', 'W-DRAFT', 'W-IDLE']);

/** 真实磁盘可用字节；statfs 不可用时返回 Infinity 会放过预检，因此保守返回 0 */
async function defaultFreeBytes(dir: string): Promise<number> {
  try {
    const stats = await statfs(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return 0;
  }
}

export class UpdateService {
  private readonly deps: UpdateServiceDeps;
  private readonly timing: UpdaterTiming;
  private readonly statePath: string;
  private readonly lockPath: string;
  private persisted: PersistedUpdaterState;
  private status: UpdateStatus;
  private installMode: InstallModeDecision = {
    mode: 'unsigned-handoff',
    reason: '尚未完成安装模式检测',
    installDirWritable: false,
    managed: false,
  };
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightCheck: Promise<UpdateStatus> | null = null;
  private artifactPath: string | null = null;
  private lastProgressPercent = -1;
  /**
   * 本次启动内已主动提示过的清单（channel#sequence）。
   * 只做“同一进程内不抖动”的节流；不持久化，因此“提示过但没安装”的版本
   * 在下一次启动仍会再次提示，直到真正安装/升级为止。
   */
  private readonly promptedThisLaunch = new Set<string>();

  constructor(deps: UpdateServiceDeps) {
    this.deps = deps;
    this.timing = deps.timing ?? DEFAULT_UPDATER_TIMING;
    this.statePath = join(deps.workDir, 'updater-state.json');
    this.lockPath = join(deps.workDir, 'updater.lock');
    this.persisted = loadUpdaterState(this.statePath, deps.logger);
    const channel = normalizeChannel(deps.channel);
    this.status = {
      state: 'idle',
      currentVersion: deps.currentVersion,
      currentBuild: deps.currentBuild,
      channel,
      installMode: 'unsigned-handoff',
      installModeReason: '尚未完成安装模式检测',
      required: false,
      update: null,
      progress: null,
      lastCheckedAt: null,
      lastError: null,
      rollbackAvailable: false,
      managed: deps.managed === true,
      pendingPrompt: false,
      secretCheckOk: null,
    };
  }

  /** 启动：加载状态、崩溃计数、密钥自检，然后按 30s±20% 延迟安排首次检查 */
  async start(): Promise<void> {
    this.installMode = await detectInstallMode({
      platform: this.deps.platform,
      appPath: this.deps.appPath,
      managed: this.deps.managed === true,
      ...(this.deps.codesign === undefined ? {} : { codesign: this.deps.codesign }),
      ...(this.deps.isWritable === undefined ? {} : { isWritable: this.deps.isWritable }),
    });
    this.status = {
      ...this.status,
      installMode: this.installMode.mode,
      installModeReason: this.installMode.reason,
      managed: this.installMode.managed,
    };
    this.bootGuard();
    await this.secretCheck();
    this.schedule(initialDelay(this.timing, this.deps.random ?? Math.random));
  }

  stop(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  getStatus(): UpdateStatus {
    return { ...this.status, update: this.status.update };
  }

  /** 检查更新；并发调用复用同一个在途 Promise（单实例内互斥） */
  check(input: { readonly manual?: boolean } = {}): Promise<UpdateStatus> {
    if (this.inFlightCheck !== null) {
      return this.inFlightCheck;
    }
    this.inFlightCheck = this.runCheck(input.manual === true).finally(() => {
      this.inFlightCheck = null;
    });
    return this.inFlightCheck;
  }

  /** 网络恢复：清掉退避窗口，立即重试一次 */
  networkRecovered(): Promise<UpdateStatus> {
    this.stop();
    return this.check({ manual: true });
  }

  /** 工作态变化：空闲时才把挂起的提示放出去 */
  notifyWorkState(): void {
    if (!this.status.pendingPrompt || !this.isIdle()) {
      return;
    }
    this.status = { ...this.status, pendingPrompt: false };
    if (this.status.update !== null) {
      this.emitAvailable();
    }
  }

  /** 启动成功：清空 pending 标记与崩溃计数 */
  recordStartupSuccess(): void {
    if (this.persisted.pendingInstall === null && this.persisted.bootAttempts === 0) {
      return;
    }
    this.persisted = { ...this.persisted, pendingInstall: null, bootAttempts: 0 };
    this.status = { ...this.status, rollbackAvailable: false };
    this.persist();
  }

  async download(): Promise<UpdateStatus> {
    if (this.status.managed || this.status.installMode === 'managed') {
      throw new UpdaterError('ASTER-UPD-INSTALL-DENIED', '设备由企业策略管理，禁止自更新');
    }
    const update = this.status.update;
    // failed 允许重试：网络中断时保留 .part 走续传
    if (
      update === null ||
      (this.status.state !== 'available' &&
        this.status.state !== 'required' &&
        this.status.state !== 'failed' &&
        this.status.state !== 'downloading')
    ) {
      throw new UpdaterError('ASTER-UPD-NOT-READY', '没有可下载的更新');
    }

    const freeBytes = await (this.deps.freeBytes ?? defaultFreeBytes)(this.deps.workDir);
    // 2.5× 预检以本次签名清单声明的制品大小为准（size 随版本变化，禁止用写死估值）
    const requiredBytes = Math.ceil(update.sizeBytes * 2.5);
    if (freeBytes < requiredBytes) {
      throw new UpdaterError(
        'ASTER-UPD-DISK-FULL',
        `磁盘空间不足：需要约 ${formatMiB(requiredBytes)}，可用 ${formatMiB(freeBytes)}`,
        true,
      );
    }

    const lock = acquireLock(this.lockPath);
    if (lock === null) {
      throw new UpdaterError('ASTER-UPD-BUSY', '另一个更新任务正在进行', true);
    }
    const artifactName = update.artifactName;
    const partPath = join(this.deps.workDir, `${artifactName}.part`);
    const targetPath = join(this.deps.workDir, artifactName);
    try {
      this.status = {
        ...this.status,
        state: 'downloading',
        lastError: null,
        progress: { receivedBytes: 0, totalBytes: update.sizeBytes, percent: 0 },
      };
      this.lastProgressPercent = -1;
      this.artifactPath = await downloadArtifact({
        url: `${this.deps.baseUrl.replace(/\/$/, '')}/${this.status.channel}/${artifactName}`,
        partPath,
        artifactPath: targetPath,
        expectedSize: update.sizeBytes,
        expectedSha256: update.sha256,
        headers: this.requestHeaders(true),
        ...(this.deps.fetchImpl === undefined ? {} : { fetchImpl: this.deps.fetchImpl }),
        ...(this.deps.downloadIdleTimeoutMs === undefined
          ? {}
          : { idleTimeoutMs: this.deps.downloadIdleTimeoutMs }),
        onProgress: (received, total) => {
          const percent = total === 0 ? 0 : Math.min(100, Math.round((received / total) * 100));
          this.status = {
            ...this.status,
            progress: { receivedBytes: received, totalBytes: total, percent },
          };
          if (percent !== this.lastProgressPercent) {
            this.lastProgressPercent = percent;
            this.deps.emit?.({
              name: 'update.progress',
              version: update.version,
              receivedBytes: received,
              totalBytes: total,
              percent,
            });
          }
        },
      });
      this.status = { ...this.status, state: 'downloaded' };
      this.deps.emit?.({
        name: 'update.downloaded',
        version: update.version,
        installMode: this.status.installMode,
        packagePath: this.artifactPath,
      });
      return this.getStatus();
    } catch (error) {
      const mapped = this.toUpdaterError(error, 'ASTER-UPD-NETWORK', '更新包下载失败');
      this.status = {
        ...this.status,
        state: 'failed',
        lastError: { code: mapped.code, message: mapped.message },
      };
      this.emitFailure(mapped);
      throw mapped;
    } finally {
      releaseLock(this.lockPath, lock);
    }
  }

  async install(input: { readonly confirmQuit?: boolean } = {}): Promise<{
    readonly status: UpdateStatus;
    readonly action: 'none' | 'replace' | 'handoff' | 'blocked';
    readonly packagePath: string | null;
    readonly targetPath: string | null;
  }> {
    const update = this.status.update;
    if (this.status.managed || this.status.installMode === 'managed') {
      throw new UpdaterError('ASTER-UPD-INSTALL-DENIED', '设备由企业策略管理，请联系管理员安装');
    }
    if (update === null || this.artifactPath === null || this.status.state !== 'downloaded') {
      throw new UpdaterError('ASTER-UPD-NOT-READY', '更新包尚未下载或校验');
    }
    const sourcePath = this.artifactPath;

    if (
      this.status.installMode === 'unsigned-handoff' ||
      this.status.installMode === 'unverified'
    ) {
      this.markRestartRequired(update.version, update.build);
      return {
        status: this.getStatus(),
        action: 'handoff',
        packagePath: sourcePath,
        targetPath: this.deps.appPath,
      };
    }

    if (input.confirmQuit !== true) {
      return {
        status: this.getStatus(),
        action: 'blocked',
        packagePath: null,
        targetPath: null,
      };
    }
    if (this.deps.installer === undefined) {
      throw new UpdaterError('ASTER-UPD-INSTALL-FAILED', '缺少签名安装器实现');
    }
    try {
      await this.deps.installer.apply({
        sourcePath,
        targetPath: this.deps.appPath,
        quitStrategy: 'relaunch',
      });
    } catch {
      throw new UpdaterError('ASTER-UPD-INSTALL-FAILED', '更新安装失败，请重试或手动安装', true);
    }
    this.markRestartRequired(update.version, update.build);
    return {
      status: this.getStatus(),
      action: 'replace',
      packagePath: sourcePath,
      targetPath: this.deps.appPath,
    };
  }

  private async runCheck(manual: boolean): Promise<UpdateStatus> {
    this.stop();
    const priorState = this.status.state;
    this.status = { ...this.status, state: 'checking', lastError: null };
    try {
      const url = this.manifestUrl();
      const signal = AbortSignal.timeout(manual ? 10_000 : 20_000);
      let response = await (this.deps.fetchImpl ?? fetch)(url, {
        headers: this.requestHeaders(true),
        signal,
      });
      if (
        response.status === 304 &&
        this.status.update === null &&
        this.persisted.pendingInstall === null
      ) {
        // 304 表示内容未变，但跨启动时内存里没有上次的清单摘要。
        // 未安装且本次启动尚未提示过时，拿一次完整清单把提示恢复出来；
        // 同一进程内 status.update 已存在则继续走 304，不额外请求。
        response = await (this.deps.fetchImpl ?? fetch)(url, {
          headers: this.requestHeaders(false),
          signal,
        });
      }
      if (response.status === 304) {
        // 内容未变化：不重置 available/required，只更新检查时间
        this.failures = 0;
        this.status = {
          ...this.status,
          state: this.status.update === null ? 'up-to-date' : priorState,
          lastCheckedAt: this.now(),
        };
        this.schedule(this.timing.intervalMs);
        return this.getStatus();
      }
      if (response.status === 204) {
        // 服务端通道端点约定：通道停用 / 无未下架版本时返回 204。
        // 这不是失败，也不弹提示；同时清掉内存中的旧清单，确保下架后回到「无更新」。
        this.failures = 0;
        this.status = {
          ...this.status,
          state: this.status.managed ? 'managed' : 'up-to-date',
          update: null,
          required: false,
          lastCheckedAt: this.now(),
          lastError: null,
          pendingPrompt: false,
        };
        this.schedule(this.timing.intervalMs);
        return this.getStatus();
      }
      if (!response.ok) {
        throw new UpdaterError('ASTER-UPD-NETWORK', `更新源返回 ${response.status}`, true);
      }
      const raw: unknown = await response.json();
      const lastSequence = this.persisted.lastSequenceByChannel[this.status.channel] ?? 0;
      const evaluated = evaluateManifest(raw, this.deps.trustedKeys, {
        expectedChannel: this.status.channel,
        platform: this.deps.platform,
        arch: this.deps.arch,
        currentVersion: this.deps.currentVersion,
        currentBuild: this.deps.currentBuild,
        lastSequence,
        ...(this.persisted.lastSignatureByChannel?.[this.status.channel] === undefined
          ? {}
          : { lastSignature: this.persisted.lastSignatureByChannel[this.status.channel] }),
      });

      const etag = response.headers.get('etag');
      this.persisted = {
        ...this.persisted,
        lastSequenceByChannel: {
          ...this.persisted.lastSequenceByChannel,
          [this.status.channel]: evaluated.manifest.sequence,
        },
        lastSignatureByChannel: {
          ...(this.persisted.lastSignatureByChannel ?? {}),
          [this.status.channel]: evaluated.manifest.signature,
        },
        etagByChannel:
          etag === null
            ? this.persisted.etagByChannel
            : { ...this.persisted.etagByChannel, [this.status.channel]: etag },
      };
      this.persist();
      this.failures = 0;

      const info = {
        version: evaluated.manifest.version,
        build: evaluated.manifest.build,
        notes: evaluated.manifest.notes,
        sizeBytes: evaluated.manifest.size,
        sha256: evaluated.manifest.sha256,
        sequence: evaluated.manifest.sequence,
        rolloutPercent: evaluated.manifest.rollout.percent,
        minimumVersion: evaluated.manifest.minimumVersion,
        artifactName: evaluated.manifest.artifactName,
        rollbackTo: evaluated.manifest.rollback?.toVersion ?? null,
      };
      const inRollout = isInRollout(
        this.deps.deviceId,
        evaluated.manifest.version,
        evaluated.manifest.rollout,
        this.deps.departmentId === undefined ? {} : { departmentId: this.deps.departmentId },
      );

      if (evaluated.direction === 'same' && !evaluated.rollbackDirective) {
        this.status = {
          ...this.status,
          state: this.status.managed ? 'managed' : 'up-to-date',
          update: null,
          required: false,
          lastCheckedAt: this.now(),
        };
        this.schedule(this.timing.intervalMs);
        return this.getStatus();
      }
      if (!inRollout && !evaluated.required) {
        // 未命中灰度：不下发、不提示，但保留"已检查"事实
        this.status = {
          ...this.status,
          state: this.status.managed ? 'managed' : 'up-to-date',
          update: null,
          required: false,
          lastCheckedAt: this.now(),
        };
        this.schedule(this.timing.intervalMs);
        return this.getStatus();
      }

      this.status = {
        ...this.status,
        state: evaluated.required ? 'required' : this.status.managed ? 'managed' : 'available',
        update: info,
        required: evaluated.required,
        lastCheckedAt: this.now(),
        pendingPrompt: this.isIdle() ? false : true,
      };
      if (this.isIdle()) {
        this.emitAvailable();
      }
      this.schedule(this.timing.intervalMs);
      return this.getStatus();
    } catch (error) {
      const mapped = this.toCheckError(error);
      this.failures += 1;
      this.status = {
        ...this.status,
        state: 'failed',
        lastError: { code: mapped.code, message: mapped.message },
        lastCheckedAt: this.now(),
        pendingPrompt: false,
      };
      this.emitFailure(mapped);
      this.schedule(backoffDelay(this.failures, this.timing));
      return this.getStatus();
    }
  }

  private bootGuard(): void {
    const pending = this.persisted.pendingInstall;
    if (pending === null) {
      return;
    }
    const attempts = this.persisted.bootAttempts + 1;
    const rollbackAvailable = attempts >= 3;
    this.persisted = { ...this.persisted, bootAttempts: attempts, rollbackAvailable };
    this.status = { ...this.status, rollbackAvailable };
    this.persist();
    if (rollbackAvailable) {
      this.deps.emit?.({
        name: 'update.failed',
        code: 'ASTER-UPD-ROLLBACK-SUGGESTED',
        message: `连续 ${attempts - 1} 次启动失败，可回滚到 ${pending.fromVersion}`,
        retryable: true,
      });
    }
  }

  private async secretCheck(): Promise<void> {
    if (this.deps.secretsProbe === undefined) {
      return;
    }
    try {
      const ok = await this.deps.secretsProbe();
      this.status = { ...this.status, secretCheckOk: ok };
      if (!ok) {
        this.deps.emit?.({
          name: 'update.failed',
          code: 'ASTER-UPD-SECRET-CHECK',
          message: '更新后密钥不可用，请立即联系管理员',
          retryable: false,
        });
      }
    } catch {
      this.status = { ...this.status, secretCheckOk: false };
      this.deps.emit?.({
        name: 'update.failed',
        code: 'ASTER-UPD-SECRET-CHECK',
        message: '更新后密钥不可用，请立即联系管理员',
        retryable: false,
      });
    }
  }

  private markRestartRequired(version: string, build: number): void {
    const update = this.status.update;
    if (update !== null) {
      this.persisted = {
        ...this.persisted,
        pendingInstall: {
          fromVersion: this.deps.currentVersion,
          toVersion: version,
          toBuild: build,
          packagePath: this.artifactPath ?? '',
        },
        bootAttempts: 0,
      };
      this.persist();
    }
    this.status = { ...this.status, state: 'restart-required' };
    this.deps.emit?.({
      name: 'update.restart-required',
      version,
      installMode: this.status.installMode,
    });
  }

  private schedule(delay: number): void {
    this.stop();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check();
    }, delay);
    // 定时器不应阻止进程退出（Node 侧测试与主进程都适用）
    this.timer.unref?.();
  }

  /** 统一组装清单地址；路径由装配层决定，避免把服务端/静态源差异散落到检查逻辑 */
  private manifestUrl(): string {
    const base = this.deps.baseUrl.replace(/\/$/, '');
    const path = (this.deps.manifestPath ?? ((input) => `${input.channel}/manifest.json`))({
      channel: this.status.channel,
      platform: this.deps.platform,
      arch: this.deps.arch,
    });
    return `${base}/${path.replace(/^\//, '')}`;
  }

  private requestHeaders(includeEtag: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Aster-Version': this.deps.currentVersion,
      'X-Aster-Build': String(this.deps.currentBuild),
      'X-Aster-Channel': this.status.channel,
      // 只带设备哈希前 8 位，不带任何身份、路径或序列号
      'X-Aster-Device': deviceHashPrefix(this.deps.deviceId),
    };
    const etag = includeEtag ? this.persisted.etagByChannel[this.status.channel] : undefined;
    if (etag !== undefined) {
      headers['If-None-Match'] = etag;
    }
    return headers;
  }

  private isIdle(): boolean {
    const work = (this.deps.getWorkState ?? (() => ({ state: 'W-SETTLED', dirty: false })))();
    return !work.dirty && IDLE_WORK_STATES.has(work.state);
  }

  /**
   * 提示节流语义（配合 lastSequence 的“防重放”职责，二者不混用）：
   * - 同一 channel#sequence 在本次启动内最多主动提示一次，避免周期检查反复抖动；
   * - 不持久化“已提示”，因此提示过但未安装的版本，下次启动会再次提示；
   * - 同一版本已下载待重启（pendingInstall）后不再提示，避免“已装还催”。
   * lastSequence 只负责拒绝更旧/同序号不同签名的重放，不再充当“用户已看过”状态。
   */
  private claimPrompt(sequence: number): boolean {
    if (
      this.persisted.pendingInstall !== null &&
      this.persisted.pendingInstall.toVersion === this.status.update?.version
    ) {
      return false;
    }
    const key = `${this.status.channel}#${sequence}`;
    if (this.promptedThisLaunch.has(key)) {
      return false;
    }
    this.promptedThisLaunch.add(key);
    return true;
  }

  private emitAvailable(): void {
    const update = this.status.update;
    if (update === null || !this.claimPrompt(update.sequence)) {
      return;
    }
    this.deps.emit?.({
      name: 'update.available',
      version: update.version,
      build: update.build,
      notes: update.notes,
      required: this.status.required,
    });
    if (this.status.required) {
      this.deps.logger?.(`强制更新：最低可用版本 ${update.minimumVersion}`);
    }
  }

  private emitFailure(error: UpdaterError): void {
    this.deps.emit?.({
      name: 'update.failed',
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    });
  }

  private toUpdaterError(
    error: unknown,
    fallback: 'ASTER-UPD-NETWORK' | 'ASTER-UPD-INTERNAL',
    message: string,
  ): UpdaterError {
    if (isUpdaterError(error)) {
      return error;
    }
    return new UpdaterError(fallback, message, fallback === 'ASTER-UPD-NETWORK');
  }

  /** 检查阶段的错误分类：网络不可达/超时必须可重试；验签与清单错误保持宿主原码 */
  private toCheckError(error: unknown): UpdaterError {
    if (isUpdaterError(error)) {
      return error;
    }
    const name = (error as { name?: unknown } | null)?.name;
    if (error instanceof TypeError || name === 'AbortError' || name === 'TimeoutError') {
      return new UpdaterError('ASTER-UPD-NETWORK', '无法连接更新源，请检查网络后重试', true);
    }
    return new UpdaterError('ASTER-UPD-INTERNAL', '检查更新失败', false);
  }

  private persist(): void {
    saveUpdaterState(this.statePath, this.persisted);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

function formatMiB(bytes: number): string {
  const mib = Math.max(0, Math.round(bytes / (1024 * 1024)));
  return `${mib} MiB`;
}

/** 判断最低可用版本是否高于当前版本（供 UI 与测试复用） */
export function isMandatoryUpdate(currentVersion: string, minimumVersion: string): boolean {
  return compareVersions(minimumVersion, currentVersion) > 0;
}
