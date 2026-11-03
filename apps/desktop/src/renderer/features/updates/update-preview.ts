/**
 * `?screen=update` 的视觉预览：仅用于截图核对六态与 W-RUN 静默标记。
 *
 * 这里的数据是固定夹具，不接真实 updater；生产启动路径不会进入本模块。
 *
 * 作者：Sam（@sam）
 */
import type { UpdateInfo, UpdateStatus } from '@aster/contracts';
import { t } from '../workbench/i18n.js';
import { el } from '../workbench/views/primitives.js';
import { createUpdateCardElement, createUpdateOverlay } from './update-overlay.js';
import { deriveUpdateDecision, type UpdateCardView } from './update-model.js';

const PREVIEW_NOW = 1_762_000_000_000;

const INFO: UpdateInfo = {
  version: '1.9.0',
  build: 20261103,
  notes: '修复长会话内存增长；改进审批收口。',
  sizeBytes: 64 * 1024 * 1024,
  sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  sequence: 42,
  rolloutPercent: 100,
  minimumVersion: '1.9.0',
  artifactName: 'aster-1.9.0-darwin-arm64.zip',
  rollbackTo: null,
};

function status(partial: Partial<UpdateStatus> & Pick<UpdateStatus, 'state'>): UpdateStatus {
  return {
    state: partial.state,
    currentVersion: '1.8.2',
    currentBuild: 20261010,
    channel: 'stable',
    installMode: 'signed-managed',
    installModeReason: '已签名安装包，可在应用内替换',
    required: partial.required ?? false,
    update: partial.update === undefined ? INFO : partial.update,
    progress: partial.progress ?? null,
    lastCheckedAt: PREVIEW_NOW,
    lastError: partial.lastError ?? null,
    rollbackAvailable: false,
    managed: false,
    pendingPrompt: false,
    secretCheckOk: null,
  };
}

const PHASE_LABELS: Record<UpdateCardView['phase'], string> = {
  checking: 'checking · 极简旋转',
  downloading: 'downloading · 环状进度',
  ready: 'ready · 更新就绪',
  installing: 'installing · 不可关闭',
  failed: 'failed · 可重试',
  forced: 'forced · 无关闭入口',
};

function previewViews(): UpdateCardView[] {
  const base = {
    skippedVersion: null,
    ignoreSkip: false,
    dismissedState: null,
    running: false,
    cancelAvailable: false,
  } as const;

  const fixtures: UpdateStatus[] = [
    status({ state: 'checking' }),
    status({
      state: 'downloading',
      progress: { receivedBytes: 27 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, percent: 42 },
    }),
    status({ state: 'downloaded' }),
    status({
      state: 'installing',
      progress: { receivedBytes: 64 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, percent: 96 },
    }),
    status({
      state: 'failed',
      lastError: { code: 'ASTER-UPD-NETWORK', message: '更新包下载中断，请检查网络后重试' },
    }),
    status({ state: 'required', required: true }),
  ];

  return fixtures
    .map((fixture) => deriveUpdateDecision(fixture, base).view)
    .filter((view): view is UpdateCardView => view !== null);
}

function createPreviewCell(view: UpdateCardView): HTMLElement {
  const cell = el('div', { className: 'pc-update-preview__cell' });
  const label = el('span', {
    className: 'pc-update-preview__label',
    text: PHASE_LABELS[view.phase],
  });
  // 预览卡片复用生产组件；静态构建，不启动轮询
  cell.append(label, createUpdateCardElement(view));
  return cell;
}

export function mountUpdatePreview(root: HTMLElement): void {
  const params = new URLSearchParams(window.location.search);
  const single = params.get('state');
  const views = previewViews();

  // W-RUN 抑制态：浮层不出现，只在侧栏底部留静默标记（同时展示 logo 槽位回退）
  if (single === 'running') {
    const canvas = el('div', { className: 'pc-update-preview pc-update-preview--single' });
    const rail = el('div', {
      className: 'pc-update-preview__rail',
      attrs: { 'aria-hidden': 'true' },
    });
    const note = el('p', {
      className: 'pc-update-preview__single-note',
      text: 'W-RUN 期间：浮层不弹出，仅保留静默标记',
    });
    const marker = createUpdateOverlay({ bridge: null }).marker;
    marker.hidden = false;
    marker.classList.add('pc-update-preview__marker');
    canvas.append(rail, note, marker);
    root.replaceChildren(canvas);
    return;
  }

  if (single !== null) {
    const view = views.find((candidate) => candidate.phase === single);
    if (view !== undefined) {
      const canvas = el('div', { className: 'pc-update-preview pc-update-preview--single' });
      const rail = el('div', {
        className: 'pc-update-preview__rail',
        attrs: { 'aria-hidden': 'true' },
      });
      const note = el('p', {
        className: 'pc-update-preview__single-note',
        text: t('update.preview.note'),
      });
      canvas.append(rail, note, createUpdateCardElement(view));
      root.replaceChildren(canvas);
      return;
    }
  }

  const head = el('header', { className: 'pc-update-preview__head' });
  head.append(
    el('h1', { text: t('update.preview.title') }),
    el('p', { text: t('update.preview.note') }),
  );
  const grid = el('div', { className: 'pc-update-preview__grid' });
  for (const view of views) grid.append(createPreviewCell(view));
  const page = el('div', { className: 'pc-update-preview' });
  page.append(head, grid);
  root.replaceChildren(page);
}
