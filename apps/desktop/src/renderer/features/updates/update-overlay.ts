/**
 * 「更新就绪」常驻浮层（非模态）。
 *
 * 形态对齐用户提供的 Trae 截图：左侧环状下箭头图标（带进度环）、标题与副文案、
 * 右下主按钮、右上关闭。视觉沿用现有白色底 + 蓝色 token，不引入参考图的绿色。
 *
 * 作者：Sam（@sam）
 */
import type { UpdateStatus } from '@aster/contracts';
import { t } from '../workbench/i18n.js';
import { button, el, icon } from '../workbench/views/primitives.js';
import { createBrandSlot } from './brand-slot.js';
import { UpdateOverlayController, type StorageLike } from './update-controller.js';
import type { UpdateBridge } from './update-bridge.js';
import type { UpdateCardView, UpdateDecision } from './update-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface UpdateOverlayOptions {
  readonly bridge: UpdateBridge | null;
  readonly storage?: StorageLike | null;
  readonly pollIntervalMs?: number;
}

export interface UpdateOverlay {
  readonly element: HTMLElement;
  /** W-RUN 时显示的静默标记（侧栏底部） */
  readonly marker: HTMLElement;
  /** preload 是否暴露 update 通道；缺失时设置页不展示「检查更新」 */
  readonly available: boolean;
  /** 宿主未配置更新源：设置页显示禁用而不是“检查失败”，且不轮询 */
  readonly isDisabled: boolean;
  start(): void;
  stop(): void;
  setRunning(running: boolean): void;
  /** 手动检查并返回真实结果；设置页据此显示「无需更新 / 检查失败」 */
  checkManually(): Promise<UpdateStatus | null>;
  /** 主动刷新宿主状态（测试与手动入口均可复用） */
  refresh(): Promise<void>;
}

interface CardNodes {
  readonly element: HTMLElement;
  readonly iconWrap: HTMLElement;
  readonly title: HTMLElement;
  readonly body: HTMLElement;
  readonly close: HTMLButtonElement;
  readonly action: HTMLButtonElement;
  readonly live: HTMLElement;
}

/** 环状下箭头/警示图标：checking 为不确定弧，下载/安装按百分比填充 */
function renderRing(view: UpdateCardView): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('class', `pc-update__ring pc-update__ring--${view.phase}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '18');
  track.setAttribute('cy', '18');
  track.setAttribute('r', String(radius));
  track.setAttribute('class', 'pc-update__ring-track');

  const arc = document.createElementNS(SVG_NS, 'circle');
  arc.setAttribute('cx', '18');
  arc.setAttribute('cy', '18');
  arc.setAttribute('r', String(radius));
  arc.setAttribute('class', 'pc-update__ring-value');
  arc.setAttribute('stroke-dasharray', String(circumference));

  if (view.phase === 'checking' || (view.percent === null && view.phase === 'installing')) {
    // 不确定进度：留 1/4 弧并旋转
    arc.setAttribute('stroke-dasharray', `${String(circumference / 4)} ${String(circumference)}`);
    arc.setAttribute('stroke-dashoffset', '0');
    arc.classList.add('pc-update__ring--spin');
  } else if (view.phase === 'failed' || view.phase === 'forced') {
    // 失败/强制：整环转警示色，与“一句可读原因”一起表达状态
    arc.setAttribute('stroke-dashoffset', '0');
  } else {
    const percent = Math.max(0, Math.min(100, view.percent ?? 0));
    arc.setAttribute('stroke-dashoffset', String(circumference * (1 - percent / 100)));
  }

  const glyph = document.createElementNS(SVG_NS, 'path');
  if (view.phase === 'failed' || view.phase === 'forced') {
    glyph.setAttribute('d', 'M18 11v7M18 23h.01');
    glyph.setAttribute('class', 'pc-update__glyph');
  } else {
    glyph.setAttribute('d', 'M18 11v8M14 16l4 4 4-4');
    glyph.setAttribute('class', 'pc-update__glyph');
  }

  svg.append(track, arc, glyph);
  return svg;
}

function createCardNodes(): CardNodes {
  const element = el('aside', {
    className: 'pc-update',
    attrs: { role: 'region', 'aria-label': t('update.region') },
  });
  element.hidden = true;

  const iconWrap = el('div', { className: 'pc-update__icon' });
  const text = el('div', { className: 'pc-update__text' });
  const title = el('h2', { className: 'pc-update__title' });
  const body = el('p', { className: 'pc-update__body' });
  text.append(title, body);

  const close = button('', {
    variant: 'ghost',
    iconOnly: true,
    className: 'pc-update__close',
    ariaLabel: t('update.close'),
  });
  close.appendChild(icon('close'));

  const action = button('', { variant: 'primary', className: 'pc-update__action' });
  action.hidden = true;

  const live = el('span', {
    className: 'pc-sr-only',
    attrs: { 'aria-live': 'polite', role: 'status' },
  });

  element.append(iconWrap, text, close, action, live);
  return { element, iconWrap, title, body, close, action, live };
}

export function createUpdateOverlay(options: UpdateOverlayOptions): UpdateOverlay {
  const nodes = createCardNodes();
  let mountedPhase: UpdateCardView['phase'] | null = null;
  let currentView: UpdateCardView | null = null;

  const controller = new UpdateOverlayController({
    bridge: options.bridge,
    storage: options.storage ?? null,
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
    onChange: (decision: UpdateDecision) => {
      const visible = decision.view !== null && !decision.suppressed;
      nodes.element.hidden = !visible;
      marker.hidden = !decision.suppressed;
      if (decision.view !== null) {
        currentView = decision.view;
        renderCard(nodes, decision.view);
        if (mountedPhase !== decision.view.phase) {
          mountedPhase = decision.view.phase;
          // 只在状态迁移时播报，避免进度百分比每秒打断读屏
          nodes.live.textContent = [decision.view.title, decision.view.body]
            .filter((part) => part !== '')
            .join('。');
        }
      }
    },
  });

  // 静默标记：W-RUN 期间浮层不弹，侧栏底部只留「有更新待处理」
  const marker = el('div', {
    className: 'pc-update__marker',
    attrs: { role: 'status', 'aria-live': 'polite', 'aria-label': t('update.marker') },
  });
  marker.hidden = true;
  const markerDot = el('span', {
    className: 'pc-update__marker-dot',
    attrs: { 'aria-hidden': 'true' },
  });
  const markerText = el('span', { className: 'pc-update__marker-text', text: t('update.marker') });
  marker.append(createBrandSlot({ className: 'pc-update__marker-brand' }), markerDot, markerText);

  nodes.close.addEventListener('click', () => {
    controller.dismiss();
  });
  nodes.action.addEventListener('click', () => {
    const action = currentView?.primary;
    if (action === undefined || action === null || action.disabled) return;
    if (action.action === 'install') void controller.install();
    else if (action.action === 'download') void controller.download();
    else if (action.action === 'cancel') void controller.cancel();
    else void controller.checkManually();
  });
  /** 键盘关闭：在文档级监听，焦点不在浮层内也能 Esc 关闭；不可关闭态直接忽略 */
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (currentView === null || !currentView.canClose) return;
    controller.dismiss();
  };
  let escaping = false;

  return {
    element: nodes.element,
    marker,
    available: options.bridge !== null,
    get isDisabled(): boolean {
      return controller.isDisabled;
    },
    start(): void {
      controller.start();
      if (!escaping) {
        nodes.element.ownerDocument.addEventListener('keydown', onEscape);
        escaping = true;
      }
    },
    stop(): void {
      controller.stop();
      if (escaping) {
        nodes.element.ownerDocument.removeEventListener('keydown', onEscape);
        escaping = false;
      }
    },
    setRunning(running: boolean): void {
      controller.setRunning(running);
    },
    checkManually(): Promise<UpdateStatus | null> {
      return controller.checkManually();
    },
    refresh(): Promise<void> {
      return controller.refresh();
    },
  };
}

function renderCard(nodes: CardNodes, view: UpdateCardView): void {
  // 显隐由 onChange 统一控制，这里不要重置 hidden，否则 W-RUN 抑制会被覆盖
  nodes.element.dataset['phase'] = view.phase;
  nodes.element.dataset['tone'] = view.tone;
  nodes.element.setAttribute(
    'aria-busy',
    view.phase === 'downloading' || view.phase === 'installing' ? 'true' : 'false',
  );
  nodes.iconWrap.replaceChildren(renderRing(view));

  nodes.title.textContent = view.title;
  // U-01/U-02/U-04/U-05：正文为空时整段隐藏，避免空行占位
  nodes.body.textContent = view.body;
  nodes.body.hidden = view.body === '';
  nodes.close.hidden = !view.canClose;

  const primary = view.primary;
  if (primary === null) {
    nodes.action.hidden = true;
  } else {
    nodes.action.hidden = false;
    nodes.action.textContent = primary.label;
    nodes.action.disabled = primary.disabled;
    nodes.action.dataset['action'] = primary.action;
    if (primary.disabledReason === null) nodes.action.removeAttribute('title');
    else nodes.action.title = primary.disabledReason;
  }
}

/** 供 `?screen=update` 视觉预览复用的静态卡片（无监听器、不接真实通道） */
export function createUpdateCardElement(view: UpdateCardView): HTMLElement {
  const nodes = createCardNodes();
  renderCard(nodes, view);
  nodes.element.hidden = false;
  return nodes.element;
}
