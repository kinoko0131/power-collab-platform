/**
 * 视图基础件：元素构造、单色线性图标、时间格式与审批时间环。
 * 图标均 aria-hidden 且旁边必有文本；状态不依赖颜色单独表达。
 * 作者：Sam（@sam）
 */
import type { WorkState } from '../types.js';
import { t } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type IconName =
  | 'back'
  | 'plus'
  | 'chevron-down'
  | 'chevron-right'
  | 'mic'
  | 'arrow-up'
  | 'arrow-right'
  | 'folder'
  | 'search'
  | 'filter'
  | 'refresh'
  | 'collapse'
  | 'panel'
  | 'plugin'
  | 'bolt'
  | 'template'
  | 'box'
  | 'settings'
  | 'user'
  | 'grid'
  | 'chat'
  | 'diff'
  | 'terminal'
  | 'check'
  | 'clock'
  | 'alert'
  | 'play'
  | 'stop'
  | 'file'
  | 'close'
  | 'spark'
  | 'more'
  | 'send'
  | 'plus-square'
  | 'eye';

/* 20×20 单色线性图标：只描述轮廓，不引入品牌资产 */
const ICON_PATHS: Record<IconName, string> = {
  back: 'M12 5l-5 5 5 5',
  plus: 'M10 5v10M5 10h10',
  'chevron-down': 'M7 8l3 3 3-3',
  'chevron-right': 'M8 7l3 3-3 3',
  mic: 'M10 4a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-5 0v-3A2.5 2.5 0 0 1 10 4zM5.5 10a4.5 4.5 0 0 0 9 0M10 14.5v2',
  'arrow-up': 'M10 15V6M6 9l4-4 4 4',
  'arrow-right': 'M4 10h11M11 6l4 4-4 4',
  folder: 'M3 6h5l1.5 2H3zM3 6v9h14V8H9.5',
  search: 'M9 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM13 13l3 3',
  filter: 'M3 5h14M6 10h8M9 15h2',
  refresh: 'M16 10a6 6 0 1 1-2-4.5M16 4v4h-4',
  collapse: 'M4 7h12M4 12h12M4 17h12',
  panel: 'M3 4h14v12H3zM8 4v12',
  plugin: 'M7 4h6v3h2v6h-2v3H7v-3H5V7h2z',
  bolt: 'M11 3L5 11h4l-1 6 6-8h-4z',
  template: 'M4 4h12v12H4zM4 8h12M8 8v8',
  box: 'M10 3l6 3v8l-6 3-6-3V6zM4 6l6 3 6-3M10 9v8',
  settings: 'M10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM10 3v2M10 15v2M3 10h2M15 10h2',
  user: 'M10 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 17c1.5-3 4-4 6-4s4.5 1 6 4',
  grid: 'M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z',
  chat: 'M4 5h12v8H10l-3 3v-3H4z',
  diff: 'M5 4h6l4 4v8H5zM7 9h6M7 12h4',
  terminal: 'M3 5h14v10H3zM6 9l3 2-3 2M11 13h3',
  check: 'M5 10l3 3 7-7',
  clock: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM10 7v3.5l2.5 1.5',
  alert: 'M10 3l6 12H4zM10 8v3M10 13h.01',
  play: 'M7 4l7 6-7 6z',
  stop: 'M5 5h10v10H5z',
  file: 'M5 3h7l3 3v11H5zM12 3v3h3',
  close: 'M6 6l8 8M14 6l-8 8',
  spark: 'M10 3v5M10 12v5M3 10h5M12 10h5M5.5 5.5l3 3M11.5 11.5l3 3M14.5 5.5l-3 3M8.5 11.5l-3 3',
  more: 'M6 10h.01M10 10h.01M14 10h.01',
  send: 'M4 10l12-5-4 5 4 5-12-5z',
  'plus-square': 'M4 4h12v12H4zM10 7v6M7 10h6',
  eye: 'M2.5 10s3-5 7.5-5 7.5 5-7.5 5-7.5-5zM10 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
};

export interface ElementOptions {
  readonly className?: string;
  readonly text?: string;
  readonly attrs?: Record<string, string>;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: ElementOptions = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className !== undefined) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  for (const [key, value] of Object.entries(options.attrs ?? {})) {
    node.setAttribute(key, value);
  }
  return node;
}

export function icon(name: IconName, className = 'pc-icon'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICON_PATHS[name]);
  svg.appendChild(path);
  return svg;
}

export interface ButtonOptions {
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'text';
  readonly size?: 'sm' | 'md';
  readonly className?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly ariaLabel?: string;
  readonly iconOnly?: boolean;
  readonly onClick?: () => void;
}

export function button(label: string, options: ButtonOptions = {}): HTMLButtonElement {
  const size = options.size === 'sm' ? ' pc-btn--tiny' : '';
  const node = el('button', {
    className: `pc-btn pc-btn--${options.variant ?? 'secondary'}${size}${options.className === undefined ? '' : ` ${options.className}`}`,
    attrs: { type: 'button' },
  });
  node.textContent = label;
  node.disabled = options.disabled === true;
  if (options.title !== undefined) node.title = options.title;
  if (options.ariaLabel !== undefined) node.setAttribute('aria-label', options.ariaLabel);
  if (options.iconOnly === true) node.classList.add('pc-btn--icon');
  if (options.onClick !== undefined) node.addEventListener('click', options.onClick);
  return node;
}

/** 状态只显示一个小圆点 + 文案，不使用彩色胶囊 */
export function stateBadge(state: WorkState, label?: string): HTMLElement {
  const text = label ?? t(`state.${state}`);
  const container = el('span', { className: `pc-state pc-state--${state.toLowerCase()}` });
  const dot = el('span', { className: 'pc-state__dot', attrs: { 'aria-hidden': 'true' } });
  container.append(dot, el('span', { text }));
  container.setAttribute('aria-label', `状态：${text}`);
  return container;
}

export function skeleton(rows: number, label = t('common.loading')): HTMLElement {
  const wrap = el('div', {
    className: 'pc-skeleton',
    attrs: { role: 'status', 'aria-label': label },
  });
  for (let index = 0; index < rows; index += 1) {
    wrap.appendChild(
      el('span', {
        className: `pc-skeleton__line pc-skeleton__line--w${String((index % 4) + 1)}`,
      }),
    );
  }
  return wrap;
}

export function formatClock(ms: number): string {
  // 向下取整，保证 300s 窗口初始显示 05:00 而不是 05:01
  const total = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatTime(epoch: number): string {
  const date = new Date(epoch);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 审批剩余时间环：半径 22，周长由常量推导，避免视图里散落魔法数字 */
export function timeRing(remainingMs: number, totalMs: number, label: string): HTMLElement {
  const wrap = el('div', { className: 'pc-ring' });
  const ratio = totalMs <= 0 ? 0 : Math.max(0, Math.min(1, remainingMs / totalMs));
  const radius = 22;
  const circumference = 2 * Math.PI * radius;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 56 56');
  svg.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '28');
  track.setAttribute('cy', '28');
  track.setAttribute('r', String(radius));
  track.setAttribute('class', 'pc-ring__track');
  const value = document.createElementNS(SVG_NS, 'circle');
  value.setAttribute('cx', '28');
  value.setAttribute('cy', '28');
  value.setAttribute('r', String(radius));
  value.setAttribute('class', 'pc-ring__value');
  value.setAttribute('stroke-dasharray', String(circumference));
  value.setAttribute('stroke-dashoffset', String(circumference * (1 - ratio)));
  svg.append(track, value);
  wrap.append(svg, el('span', { className: 'pc-ring__label', text: label }));
  return wrap;
}

export function visuallyHidden(text: string): HTMLSpanElement {
  return el('span', { className: 'pc-sr-only', text });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
