/**
 * 登录页组件：白底 + 蓝色点缀，非模态、无遮罩。
 *
 * 只消费 AuthView（文案与动作已由 auth-model 决定），不在此处判断登录资格。
 * 品牌位只放图形标记，产品名仅由 H1 承担（L-01）。
 *
 * 作者：Sam（@sam）
 */
import { logoMark } from '../workbench/views/brand-mark.js';
import { el } from '../workbench/views/primitives.js';
import type { AuthAction, AuthActionKind, AuthView } from './auth-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface AuthViewHandlers {
  /** 动作语义由模型给出，视图只转发 */
  readonly onAction: (kind: AuthActionKind) => void;
}

export interface AuthViewElement {
  readonly element: HTMLElement;
  update(view: AuthView): void;
}

export function createAuthView(handlers: AuthViewHandlers): AuthViewElement {
  const element = el('main', {
    className: 'pc-auth',
    attrs: { 'aria-labelledby': 'pc-auth-title' },
  });
  const panel = el('section', { className: 'pc-auth__panel' });

  const brand = el('div', { className: 'pc-auth__brand' });
  const logo = logoMark('pc-auth__logo');
  // 图形为装饰，产品名已在 H1 出现，避免读屏重复
  logo.alt = '';
  const ring = progressRing();
  ring.style.display = 'none';
  brand.append(logo, ring);

  const title = el('h1', {
    className: 'pc-auth__title',
    attrs: { id: 'pc-auth-title', 'aria-live': 'polite' },
  });
  const body = el('p', { className: 'pc-auth__body' });
  const actions = el('div', { className: 'pc-auth__actions' });

  const primary = el('button', {
    className: 'pc-btn pc-btn--primary pc-auth__primary',
    attrs: { type: 'button' },
  });
  const secondary = el('button', {
    className: 'pc-btn pc-btn--secondary pc-auth__secondary',
    attrs: { type: 'button' },
  });
  primary.hidden = true;
  secondary.hidden = true;
  actions.append(primary, secondary);

  const hint = el('p', { className: 'pc-auth__hint' });
  hint.hidden = true;

  // 读屏播报区：错误/离线时写入完整文案，其余状态保持为空
  const live = el('p', {
    className: 'pc-sr-only',
    attrs: { role: 'alert', 'aria-live': 'assertive' },
  });

  panel.append(brand, title, body, actions, hint, live);
  element.append(panel);

  let primaryKind: AuthActionKind | null = null;
  let secondaryKind: AuthActionKind | null = null;

  primary.addEventListener('click', () => {
    if (primaryKind !== null) handlers.onAction(primaryKind);
  });
  secondary.addEventListener('click', () => {
    if (secondaryKind !== null) handlers.onAction(secondaryKind);
  });

  function update(view: AuthView): void {
    element.dataset['phase'] = view.phase;
    element.dataset['tone'] = view.tone;
    panel.setAttribute('aria-busy', view.busy ? 'true' : 'false');

    title.textContent = view.title;
    body.textContent = view.body;
    // L-05：正文为空时整段隐藏，不留空行
    body.hidden = view.body === '';
    ring.style.display = view.busy ? 'block' : 'none';

    primaryKind = renderAction(primary, view.primary);
    secondaryKind = renderAction(secondary, view.secondary);

    hint.hidden = view.hint === null;
    hint.textContent = view.hint ?? '';

    live.textContent =
      view.tone === 'brand' || view.title === ''
        ? ''
        : [view.title, view.body].filter((part) => part !== '').join('。');
  }

  return { element, update };
}

function renderAction(button: HTMLButtonElement, action: AuthAction | null): AuthActionKind | null {
  if (action === null) {
    button.hidden = true;
    return null;
  }
  button.hidden = false;
  button.textContent = action.label;
  button.disabled = action.disabled;
  const tip = action.disabledReason ?? action.tooltip;
  if (tip === null) button.removeAttribute('title');
  else button.title = tip;
  return action.kind;
}

/** 描边进度环：3/4 弧旋转；降级为固定弧，不改变品牌位本身 */
function progressRing(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'pc-auth__ring');
  svg.setAttribute('aria-hidden', 'true');
  // 56/120 的半径在 104px 品牌框内留出约 3px 净空，避免进度环压住文字标
  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '60');
  track.setAttribute('cy', '60');
  track.setAttribute('r', String(radius));
  track.setAttribute('class', 'pc-auth__ringtrack');

  const arc = document.createElementNS(SVG_NS, 'circle');
  arc.setAttribute('cx', '60');
  arc.setAttribute('cy', '60');
  arc.setAttribute('r', String(radius));
  arc.setAttribute('class', 'pc-auth__ringarc');
  arc.setAttribute(
    'stroke-dasharray',
    `${String(circumference * 0.72)} ${String(circumference * 0.28)}`,
  );

  svg.append(track, arc);
  return svg;
}
