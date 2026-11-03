// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 登录页组件：五态 DOM、按钮触达、错误播报与品牌回退。
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import { createAuthView } from '../auth-view.js';
import { deriveAuthView, type AuthState } from '../auth-model.js';

const BASE: Omit<AuthState, 'phase'> = {
  code: null,
  cancelAvailable: true,
  degraded: false,
};

function render(state: Partial<AuthState> & Pick<AuthState, 'phase'>) {
  const onAction = vi.fn();
  const view = createAuthView({ onAction });
  view.update(deriveAuthView({ ...BASE, ...state }));
  const primary = view.element.querySelector<HTMLButtonElement>('.pc-auth__primary');
  const secondary = view.element.querySelector<HTMLButtonElement>('.pc-auth__secondary');
  return { view, onAction, primary, secondary };
}

describe('登录页 DOM', () => {
  it('未登录渲染品牌位、说明与可键盘触达的扫码按钮', () => {
    const { view, onAction, primary } = render({ phase: 'unauthenticated' });

    expect(view.element.dataset['phase']).toBe('unauthenticated');
    expect(view.element.querySelector('.pc-auth__title')?.textContent).toBe('登录电力协作平台');
    expect(view.element.querySelector('.pc-auth__body')?.textContent).toBe(
      '使用钉钉扫码登录，身份由企业统一管理。',
    );
    expect(primary?.hidden).toBe(false);
    expect(primary?.textContent).toBe('钉钉扫码登录');
    expect(primary?.type).toBe('button');
    expect(primary?.disabled).toBe(false);

    primary?.click();
    expect(onAction).toHaveBeenCalledWith('login');
  });

  it('logo 文件缺失时回退文字标「电力协作平台」，不产生错误', () => {
    const { view } = render({ phase: 'unauthenticated' });
    const fallback = view.element.querySelector<HTMLElement>('.pc-brandslot__text');

    expect(fallback?.textContent).toBe('电力协作平台');
    expect(fallback?.hidden).toBe(false);
  });

  it('授权等待期隐藏主按钮，取消不可用时禁用并给出原因', () => {
    const { view, secondary } = render({
      phase: 'authorizing',
      cancelAvailable: false,
    });
    const panel = view.element.querySelector('.pc-auth__panel');

    expect(view.element.querySelector<HTMLElement>('.pc-auth__primary')?.hidden).toBe(true);
    expect(secondary?.hidden).toBe(false);
    expect(secondary?.textContent).toBe('取消');
    expect(secondary?.disabled).toBe(true);
    expect(secondary?.title).toBe('宿主尚未提供取消通道');
    expect(panel?.getAttribute('aria-busy')).toBe('true');
  });

  it('离线态使用警示色并给出重试出口', () => {
    const { view, onAction, primary } = render({ phase: 'offline', code: 'AUTH-2002' });

    expect(view.element.dataset['tone']).toBe('warning');
    expect(view.element.querySelector('.pc-auth__body')?.textContent).toContain('无需重新扫码');
    expect(primary?.textContent).toBe('重试');

    primary?.click();
    expect(onAction).toHaveBeenCalledWith('retry');
  });

  it('错误态通过 aria-live/alert 播报完整文案', () => {
    const { view } = render({ phase: 'error', code: 'AUTH-2008' });
    const live = view.element.querySelector('[role="alert"]');

    expect(view.element.dataset['tone']).toBe('danger');
    expect(live?.getAttribute('aria-live')).toBe('assertive');
    expect(live?.textContent).toContain('凭证已被撤销');
    expect(live?.textContent).toContain('安全策略');
  });

  it('恢复态不渲染任何按钮', () => {
    const { view } = render({ phase: 'restoring' });
    const buttons = Array.from(view.element.querySelectorAll<HTMLButtonElement>('button'));

    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button.hidden).toBe(true);
  });
});
