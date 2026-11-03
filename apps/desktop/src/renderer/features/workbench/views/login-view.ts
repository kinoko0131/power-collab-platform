/**
 * 登录界面：logo 的唯一主秀场。
 * 入场：缩放 0.96→1 + 透明度 240ms；静止后单次 ≤2px 微呼吸（不循环）；
 * 加载态只用「围绕 logo 的描边进度环」，logo 本体不旋转、不做 shimmer。
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import { logoMark, BRAND_MARK_LG } from './brand-mark.js';
import { el } from './primitives.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface LoginView {
  readonly element: HTMLElement;
  showLoading(): void;
}

export function createLoginView(handlers: { onEnter: () => void }): LoginView {
  const element = el('main', {
    className: 'pc-login',
    attrs: { 'aria-label': t('login.title') },
  });
  const panel = el('div', { className: 'pc-login__panel' });

  const markWrap = el('div', { className: 'pc-login__markwrap' });
  const mark = logoMark('pc-logo pc-logo--lg');
  mark.style.width = `${String(BRAND_MARK_LG)}px`;
  mark.style.height = `${String(BRAND_MARK_LG)}px`;
  const ring = progressRing();
  // SVG 元素没有 hidden 属性，必须用 style 控制，否则默认态会露出进度环
  ring.style.display = 'none';
  markWrap.append(mark, ring);

  const title = el('h1', { className: 'pc-login__title', text: t('login.title') });
  const subtitle = el('p', { className: 'pc-login__sub', text: t('login.sub') });

  const form = el('div', { className: 'pc-login__form' });
  const enter = el('button', {
    className: 'pc-btn pc-btn--primary pc-login__enter',
    text: t('login.enter'),
    attrs: { type: 'button' },
  });
  enter.addEventListener('click', handlers.onEnter);
  const hint = el('p', { className: 'pc-login__hint', text: t('login.hint') });
  form.append(enter, hint);

  const loading = el('div', {
    className: 'pc-login__loading',
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  loading.hidden = true;
  loading.append(el('p', { className: 'pc-login__loadingtext', text: t('login.loading') }));

  panel.append(markWrap, title, subtitle, form, loading);
  element.append(panel);

  return {
    element,
    showLoading(): void {
      element.dataset['state'] = 'loading';
      form.hidden = true;
      loading.hidden = false;
      ring.style.display = 'block';
      // 焦点交给加载文案，避免焦点停留在已隐藏的按钮上
      loading.setAttribute('tabindex', '-1');
      loading.focus({ preventScroll: true });
    },
  };
}

/** 描边进度环：3/4 弧旋转；降级时静止为固定弧，不改变 logo 本身 */
function progressRing(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 176 176');
  svg.setAttribute('class', 'pc-login__ring');
  svg.setAttribute('aria-hidden', 'true');
  const radius = 72;
  const circumference = 2 * Math.PI * radius;
  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '88');
  track.setAttribute('cy', '88');
  track.setAttribute('r', String(radius));
  track.setAttribute('class', 'pc-login__ringtrack');
  const arc = document.createElementNS(SVG_NS, 'circle');
  arc.setAttribute('cx', '88');
  arc.setAttribute('cy', '88');
  arc.setAttribute('r', String(radius));
  arc.setAttribute('class', 'pc-login__ringarc');
  arc.setAttribute(
    'stroke-dasharray',
    `${String(circumference * 0.72)} ${String(circumference * 0.28)}`,
  );
  svg.append(track, arc);
  return svg;
}
