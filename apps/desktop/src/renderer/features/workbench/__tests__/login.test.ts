// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 登录页：标记尺寸、入场动画声明、加载态只用外圈进度环（logo 本体不转）。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import { createLoginView } from '../views/login-view.js';

beforeEach(() => {
  document.body.replaceChildren();
});

describe('登录页品牌标记', () => {
  it('渲染 96px 标记，标题与说明来自 i18n', () => {
    const onEnter = vi.fn();
    const view = createLoginView({ onEnter });
    document.body.append(view.element);

    const mark = view.element.querySelector<HTMLImageElement>('.pc-logo--lg');
    expect(mark).not.toBeNull();
    expect(mark?.style.width).toBe('96px');
    expect(mark?.style.height).toBe('96px');
    expect(mark?.alt).toBe(t('login.logoAlt'));
    expect(view.element.querySelector('.pc-login__title')?.textContent).toBe(t('login.title'));
    expect(view.element.querySelector('.pc-login__sub')?.textContent).toBe(t('login.sub'));
  });

  it('点击进入工作区触发回调', () => {
    const onEnter = vi.fn();
    const view = createLoginView({ onEnter });
    document.body.append(view.element);

    view.element.querySelector<HTMLButtonElement>('.pc-login__enter')?.click();
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('加载态：外圈进度环可见、表单隐藏、文案切到加载', () => {
    const view = createLoginView({ onEnter: () => undefined });
    document.body.append(view.element);

    const ring = view.element.querySelector<SVGSVGElement>('.pc-login__ring');
    expect(ring?.style.display).toBe('none');

    view.showLoading();

    expect(view.element.dataset['state']).toBe('loading');
    expect(ring?.style.display).toBe('block');
    expect(view.element.querySelector<HTMLElement>('.pc-login__form')?.hidden).toBe(true);
    expect(view.element.querySelector<HTMLElement>('.pc-login__loading')?.hidden).toBe(false);
    expect(view.element.querySelector('.pc-login__loadingtext')?.textContent).toBe(
      t('login.loading'),
    );
    // 进度环由 3/4 弧组成，logo 元素本身没有任何 rotate 动画
    expect(ring?.querySelectorAll('circle').length).toBe(2);
    expect(view.element.querySelector<HTMLImageElement>('.pc-logo--lg')?.className).not.toContain(
      'rotate',
    );
  });
});
