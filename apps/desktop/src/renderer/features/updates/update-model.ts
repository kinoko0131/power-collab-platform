/**
 * 更新就绪浮层的界面状态投影（纯函数，无 DOM）。
 *
 * 纪律：是否可更新、是否强制、安装模式全部由宿主 `UpdateStatus` 给出；
 * 本模块只做「状态 → 六态视图」的机械映射，不比较版本号、不推断灰度。
 *
 * 作者：Sam（@sam）
 */
import type { UpdateState, UpdateStatus } from '@aster/contracts';
import { t } from '../workbench/i18n.js';
import { formatBytes } from '../workbench/views/primitives.js';

/** 界面必须完整支持的六态；与宿主的 11 态不是同一套状态机 */
export type UpdatePhase = 'checking' | 'downloading' | 'ready' | 'installing' | 'failed' | 'forced';

export type UpdatePrimaryAction = 'download' | 'install' | 'retry' | 'cancel';

export interface UpdatePrimary {
  readonly label: string;
  readonly action: UpdatePrimaryAction;
  readonly disabled: boolean;
  /** 禁用原因：例如宿主没有 cancel 通道时，不伪造「取消成功」 */
  readonly disabledReason: string | null;
}

export interface UpdateCardView {
  readonly phase: UpdatePhase;
  readonly title: string;
  readonly body: string;
  readonly primary: UpdatePrimary | null;
  readonly canClose: boolean;
  readonly tone: 'brand' | 'warning';
  readonly version: string | null;
  /** 环状进度；null 表示不确定进度（checking）或纯状态图形（failed） */
  readonly percent: number | null;
}

export interface UpdateDecision {
  /** 需要展示的浮层内容；null 表示空闲/已跳过/不可展示 */
  readonly view: UpdateCardView | null;
  /** 有更新但当前处于 W-RUN，浮层不弹出，只在侧栏留静默标记 */
  readonly suppressed: boolean;
}

export interface UpdateDecisionOptions {
  /** 用户上次关闭时记录的版本（只跳过该版本，不全局关闭更新） */
  readonly skippedVersion: string | null;
  /** 用户手动检查后，本次会话内忽略 skippedVersion */
  readonly ignoreSkip: boolean;
  /** 用户关闭后到宿主状态变化前不再重复弹出 */
  readonly dismissedState: UpdateState | null;
  /** W-RUN：有任务正在运行 */
  readonly running: boolean;
  /** 宿主是否暴露 update.cancel；缺失时「取消」按钮显式禁用 */
  readonly cancelAvailable: boolean;
}

const IDLE: UpdateDecision = { view: null, suppressed: false };

function action(
  label: string,
  kind: UpdatePrimaryAction,
  disabled = false,
  disabledReason: string | null = null,
): UpdatePrimary {
  return { label, action: kind, disabled, disabledReason };
}

function progressBody(status: UpdateStatus): string {
  const progress = status.progress;
  if (progress === null || progress.totalBytes <= 0) return t('update.downloading.body');
  return t('update.downloading.body.progress', {
    percent: Math.round(progress.percent),
    received: formatBytes(progress.receivedBytes),
    total: formatBytes(progress.totalBytes),
  });
}

function forcedTitle(version: string | null): string {
  return version === null
    ? t('update.forced.title')
    : t('update.forced.title.version', { version });
}

/**
 * 把宿主状态投影为浮层六态。
 *
 * 关键取舍：
 * - `available`（已发现但尚未下载）也弹「更新就绪」：仅提示有更新，动作是用户点击后才下载；
 *   绝不自动下载/安装，也不自动重启；
 * - `downloaded` / `restart-required` 继续以 ready 出现，主操作复用「立即更新」；
 * - 强制更新（required）以 forced 出现；
 * - `failed` 在 required=true 时并入 forced（没有关闭入口）。
 */
export function deriveUpdateDecision(
  status: UpdateStatus | null,
  options: UpdateDecisionOptions,
): UpdateDecision {
  if (status === null || status.managed) return IDLE;

  const version = status.update?.version ?? null;
  const required = status.required;
  const skipped = options.skippedVersion === version && version !== null;
  const dismissed = options.dismissedState === status.state;

  if (!options.ignoreSkip && (skipped || dismissed)) return IDLE;

  let view: UpdateCardView | null = null;

  switch (status.state) {
    case 'idle':
    case 'up-to-date':
      return IDLE;

    case 'checking':
      view = {
        phase: 'checking',
        title: t('update.checking.title'),
        // U-02：标题已说明状态，不再补一句"请稍候"
        body: '',
        primary: null,
        canClose: true,
        tone: 'brand',
        version,
        percent: null,
      };
      break;

    case 'downloading':
      view = {
        phase: 'downloading',
        title: t('update.downloading.title'),
        body: progressBody(status),
        primary: action(
          t('update.action.cancel'),
          'cancel',
          !options.cancelAvailable,
          options.cancelAvailable ? null : t('update.cancel.unavailable'),
        ),
        canClose: true,
        tone: 'brand',
        version,
        percent: status.progress === null ? null : Math.round(status.progress.percent),
      };
      break;

    case 'downloaded':
    case 'restart-required':
      view = {
        phase: required ? 'forced' : 'ready',
        // U-01：就绪态不再解释"下载已完成"；版本已由卡片角标给出
        title: required ? forcedTitle(version) : t('update.ready.title'),
        body: '',
        primary: action(required ? t('update.action.upgrade') : t('update.action.now'), 'install'),
        canClose: !required,
        tone: required ? 'warning' : 'brand',
        version,
        percent: 100,
      };
      break;

    case 'installing':
      view = {
        phase: 'installing',
        title: t('update.installing.title'),
        // U-03：只保留一条操作约束
        body: t('update.installing.body'),
        primary: action(t('update.action.installing'), 'install', true),
        canClose: false,
        tone: 'brand',
        version,
        percent: status.progress === null ? null : Math.round(status.progress.percent),
      };
      break;

    case 'available':
      // 仅提示：不自动下载；用户点「立即更新」才走 download 通道
      view = {
        phase: 'ready',
        title: t('update.ready.title'),
        body: '',
        primary: action(t('update.action.now'), 'download'),
        canClose: true,
        tone: 'brand',
        version,
        percent: null,
      };
      break;

    case 'required':
      view = {
        phase: 'forced',
        // U-05：强制态标题直接给出目标版本，去掉正文解释
        title: forcedTitle(version),
        body: '',
        primary: action(t('update.action.upgrade'), 'download'),
        canClose: false,
        tone: 'warning',
        version,
        percent: null,
      };
      break;

    case 'failed':
      view = {
        phase: required ? 'forced' : 'failed',
        title: required ? forcedTitle(version) : t('update.failed.title'),
        // U-04：删掉固定解释，只保留宿主返回的真实错误
        body: status.lastError?.message ?? '',
        primary: action(t('update.action.retry'), 'retry'),
        canClose: !required,
        tone: 'warning',
        version,
        percent: null,
      };
      break;

    default:
      return IDLE;
  }

  return { view, suppressed: options.running };
}

/** 关闭提示时记录的版本：只跳过该版本，不关闭更新能力 */
export function skippedVersionOf(view: UpdateCardView): string | null {
  return view.version;
}

/**
 * 设置页「检查更新」的结果文案：只映射宿主的真实状态。
 * 有更新时返回空串——提示交给浮层，避免设置页与浮层重复表达。
 */
export function updateCheckMessage(status: UpdateStatus | null, disabled = false): string {
  // 未配置更新源是“禁用”，不是“检查失败”
  if (disabled) return t('update.settings.disabled');
  if (status === null) {
    return t('update.settings.failed', { message: t('update.settings.retry') });
  }
  if (status.managed) return t('update.settings.managed');
  if (status.state === 'failed') {
    return t('update.settings.failed', {
      message: status.lastError?.message ?? t('update.settings.retry'),
    });
  }
  if (status.state === 'up-to-date') return t('update.settings.up-to-date');
  return '';
}
