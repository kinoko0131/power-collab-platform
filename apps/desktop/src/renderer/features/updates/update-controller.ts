/**
 * 更新浮层的运行时控制器：轮询宿主状态、维护 skip 版本、把行为命令落到真实通道。
 *
 * 规则落点：
 * - W-RUN 由 `setRunning` 注入，运行期只输出 suppressed，不弹浮层；
 * - 关闭只写 `skippedVersion`，不关闭更新能力；手动检查会临时忽略 skip；
 * - 状态来自宿主持久化（下载完成未安装，下次启动 status 仍为 downloaded/restart-required）。
 *
 * 作者：Sam（@sam）
 */
import type { UpdateStatus } from '@aster/contracts';
import type { UpdateBridge } from './update-bridge.js';
import {
  deriveUpdateDecision,
  skippedVersionOf,
  type UpdateCardView,
  type UpdateDecision,
} from './update-model.js';

export const SKIPPED_VERSION_KEY = 'aster.update.skippedVersion';
/** 宿主未配置更新源时，status 返回 UNIMPLEMENTED：据此进入 disabled 并停止轮询 */
const UNCONFIGURED_CODE = 'ASTER-IPC-UNIMPLEMENTED';
/** 后台轮询间隔：60 秒起步，36 秒窗口内不会产生第二次调用 */
const DEFAULT_POLL_MS = 60_000;
const MAX_POLL_MS = 10 * 60_000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface UpdateControllerOptions {
  readonly bridge: UpdateBridge | null;
  readonly storage?: StorageLike | null;
  readonly pollIntervalMs?: number;
  readonly onChange: (decision: UpdateDecision) => void;
}

export class UpdateOverlayController {
  private readonly bridge: UpdateBridge | null;
  private readonly storage: StorageLike | null;
  private readonly pollIntervalMs: number;
  private readonly onChange: (decision: UpdateDecision) => void;

  private skippedVersion: string | null = null;
  private ignoreSkip = false;
  private dismissedState: UpdateStatus['state'] | null = null;
  private running = false;
  private status: UpdateStatus | null = null;
  private currentView: UpdateCardView | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private started = false;
  /** 无更新源：完全不轮询、不弹失败 */
  private disabled = false;
  private failures = 0;

  constructor(options: UpdateControllerOptions) {
    this.bridge = options.bridge;
    this.storage = options.storage ?? safeStorage();
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.onChange = options.onChange;
    this.skippedVersion = this.readSkippedVersion();
  }

  /** 启动时只探一次；无源即 disabled，有源按 30 秒起步并指数退避 */
  start(): void {
    if (this.bridge === null || this.started) return;
    this.started = true;
    void this.poll();
  }

  stop(): void {
    this.started = false;
    this.clearTimer();
  }

  get skipped(): string | null {
    return this.skippedVersion;
  }

  get isDisabled(): boolean {
    return this.disabled;
  }

  get lastStatus(): UpdateStatus | null {
    return this.status;
  }

  get view(): UpdateCardView | null {
    return this.currentView;
  }

  setRunning(running: boolean): void {
    if (this.running === running) return;
    this.running = running;
    this.emit();
  }

  /**
   * 轮询宿主状态；disabled/页面隐藏时直接跳过，不制造无意义 IPC。
   * `silent` 用于后台自动轮询：失败的 status 只计入退避，不投影成浮层，
   * 错误留给用户手动「检查更新」的结果。
   */
  async refresh(options: { readonly silent?: boolean } = {}): Promise<void> {
    if (this.bridge === null || this.disabled || this.inFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.inFlight = true;
    try {
      const result = await this.bridge.status();
      if (result.ok) {
        const status = result.value;
        // 后台轮询看到 failed：只退避，不弹「更新失败」；强制更新仍如实展示
        if (options.silent === true && status.state === 'failed' && !status.required) {
          this.failures += 1;
          this.apply(null);
        } else {
          this.failures = 0;
          this.apply(status);
        }
      } else if (result.error.code === UNCONFIGURED_CODE) {
        this.disable();
      } else {
        this.failures += 1;
        this.apply(null);
      }
    } catch {
      this.failures += 1;
      this.apply(null);
    } finally {
      this.inFlight = false;
    }
  }

  /** 手动检查：本次会话忽略 skip；返回检查后的真实宿主状态，供设置页反馈 */
  async checkManually(): Promise<UpdateStatus | null> {
    if (this.disabled) return null;
    if (this.bridge?.check === undefined) return this.status;
    this.ignoreSkip = true;
    this.dismissedState = null;
    let observed: UpdateStatus | null = this.status;
    try {
      const result = await this.bridge.check({ manual: true });
      if (result.ok) {
        observed = result.value;
        // 手动失败只在设置页文案里出现，同样不弹浮层
        if (result.value.state === 'failed' && !result.value.required) {
          this.failures += 1;
          this.apply(null);
        } else {
          this.failures = 0;
          this.apply(result.value);
        }
      } else {
        await this.refresh();
        observed = null;
      }
    } catch {
      await this.refresh();
      observed = null;
    }
    return observed;
  }

  async download(): Promise<void> {
    if (this.bridge?.download === undefined) return;
    try {
      const result = await this.bridge.download();
      if (result.ok) this.apply(result.value.status);
      else await this.refresh();
    } catch {
      await this.refresh();
    }
  }

  async install(): Promise<void> {
    if (this.bridge?.install === undefined) return;
    try {
      const result = await this.bridge.install({ confirmQuit: true });
      if (result.ok) this.apply(result.value.status);
      else await this.refresh();
    } catch {
      await this.refresh();
    }
  }

  /** 宿主补齐 cancel 通道后自动生效；缺失时返回 false，界面按钮显式禁用 */
  async cancel(): Promise<boolean> {
    if (this.bridge?.cancel === undefined) return false;
    try {
      const result = await this.bridge.cancel();
      if (result.ok) this.apply(result.value);
      else await this.refresh();
    } catch {
      await this.refresh();
    }
    return true;
  }

  /** 单次轮询 + 调度下一次；失败次数驱动指数退避（60s → 120s → … → 10min） */
  private async poll(): Promise<void> {
    if (!this.started || this.disabled) return;
    await this.refresh({ silent: true });
    if (!this.started || this.disabled) return;
    this.scheduleNext();
  }

  private scheduleNext(): void {
    if (this.pollIntervalMs <= 0) return;
    const delay = Math.min(this.pollIntervalMs * 2 ** Math.min(this.failures, 5), MAX_POLL_MS);
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.poll();
    }, delay);
  }

  private disable(): void {
    this.disabled = true;
    this.clearTimer();
    this.apply(null);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** 关闭：写版本级 skip，不全局关闭更新 */
  dismiss(): void {
    if (this.currentView === null || !this.currentView.canClose) return;
    const version = skippedVersionOf(this.currentView);
    if (version !== null) {
      this.skippedVersion = version;
      this.writeSkippedVersion(version);
    }
    if (this.status !== null) this.dismissedState = this.status.state;
    this.ignoreSkip = false;
    this.emit();
  }

  private apply(status: UpdateStatus | null): void {
    this.status = status;
    this.emit();
  }

  private emit(): void {
    const decision = deriveUpdateDecision(this.status, {
      skippedVersion: this.skippedVersion,
      ignoreSkip: this.ignoreSkip,
      dismissedState: this.dismissedState,
      running: this.running,
      cancelAvailable: this.bridge?.cancel !== undefined,
    });
    this.currentView = decision.view;
    this.onChange(decision);
  }

  private readSkippedVersion(): string | null {
    try {
      return this.storage?.getItem(SKIPPED_VERSION_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private writeSkippedVersion(version: string): void {
    try {
      this.storage?.setItem(SKIPPED_VERSION_KEY, version);
    } catch {
      // 隐私模式/配额不足时只在会话内生效，不阻断界面
    }
  }
}

function safeStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}
