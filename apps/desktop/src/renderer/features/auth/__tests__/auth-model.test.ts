// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 登录状态模型：五态映射、按错误码渲染文案、离线不误导重扫。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { actionForError, deriveAuthView, type AuthState } from '../auth-model.js';

const BASE: Omit<AuthState, 'phase'> = {
  code: null,
  cancelAvailable: true,
  degraded: false,
};

function viewOf(state: Partial<AuthState> & Pick<AuthState, 'phase'>) {
  return deriveAuthView({ ...BASE, ...state });
}

describe('登录五态', () => {
  it('恢复中只显示加载，不给任何出口', () => {
    const view = viewOf({ phase: 'restoring' });
    expect(view.title).toBe('正在恢复登录状态');
    expect(view.busy).toBe(true);
    expect(view.primary).toBeNull();
    expect(view.secondary).toBeNull();
  });

  it('未登录给出钉钉扫码主按钮与说明', () => {
    const view = viewOf({ phase: 'unauthenticated' });
    expect(view.title).toBe('登录电力协作平台');
    // L-02：正文只留身份归属，取数方式不解释
    expect(view.body).toBe('身份由企业统一管理。');
    expect(view.primary?.kind).toBe('login');
    expect(view.primary?.label).toBe('钉钉扫码登录');
    expect(view.primary?.disabled).toBe(false);
    // L-03：登录方式说明移到按钮 tooltip，正文行不再出现
    expect(view.primary?.tooltip).toBe('点击后将在系统浏览器中打开钉钉授权页。');
    expect(view.hint).toBeNull();
  });

  it('登录中提示浏览器授权，并提供可取消入口', () => {
    const view = viewOf({ phase: 'authorizing' });
    expect(view.title).toBe('请在浏览器完成钉钉授权');
    expect(view.busy).toBe(true);
    expect(view.primary).toBeNull();
    expect(view.secondary?.kind).toBe('cancel');
    expect(view.secondary?.disabled).toBe(false);
  });

  it('取消通道缺失时按钮禁用并说明原因，不伪造成功', () => {
    const view = viewOf({ phase: 'authorizing', cancelAvailable: false });
    expect(view.secondary?.disabled).toBe(true);
    expect(view.secondary?.disabledReason).toBe('宿主尚未提供取消通道');
  });

  it('离线但凭证保留：提示稍后重试且无需重新扫码', () => {
    const view = viewOf({ phase: 'offline', code: 'AUTH-2002' });
    expect(view.title).toBe('当前离线');
    expect(view.body).toContain('无需重新扫码');
    expect(view.tone).toBe('warning');
    expect(view.primary?.kind).toBe('retry');
  });

  it('通道缺失时降级为未登录并显示降级说明', () => {
    const view = viewOf({ phase: 'unauthenticated', degraded: true });
    expect(view.hint).toBe('登录服务尚未接通；当前仅展示界面，不会伪造登录状态。');
    expect(view.primary?.kind).toBe('login');
  });
});

describe('按错误码渲染', () => {
  it('AUTH-2008 凭证撤销与 AUTH-2004 会话过期的文案必须区分', () => {
    const revoked = viewOf({ phase: 'error', code: 'AUTH-2008' });
    const expired = viewOf({ phase: 'error', code: 'AUTH-2004' });

    expect(revoked.title).toBe('凭证已被安全策略撤销');
    expect(revoked.body).toBe('如非本人操作，请联系管理员。');
    expect(expired.title).toBe('会话已过期');
    expect(revoked.body).not.toBe(expired.body);
    expect(revoked.tone).toBe('danger');
  });

  it('AUTH-2002 只要求重试，不要求重新扫码', () => {
    const view = viewOf({ phase: 'error', code: 'AUTH-2002' });
    expect(view.body).toBe('网关暂不可达，请稍后重试；无需重新扫码。');
    expect(view.primary?.kind).toBe('retry');
    expect(actionForError('AUTH-2002')).toBe('retry');
  });

  it('身份类错误出口为重新登录', () => {
    for (const code of ['AUTH-2003', 'AUTH-2004', 'AUTH-2005', 'AUTH-2008']) {
      const view = viewOf({ phase: 'error', code });
      expect(view.primary?.kind).toBe('relogin');
      expect(view.primary?.label).toBe('重新登录');
    }
  });

  it('AUTH-2013 开发态文案不暴露回调地址等内部细节', () => {
    const view = viewOf({ phase: 'error', code: 'AUTH-2013' });
    expect(view.title).toBe('登录暂不可用');
    expect(view.body).not.toContain('http');
    expect(view.body).not.toContain('端口');
  });

  it('未登记的错误码回退到通用文案，出口保守为重试', () => {
    const view = viewOf({ phase: 'error', code: 'ASTER-INTERNAL' });
    expect(view.title).toBe('登录失败');
    expect(view.primary?.kind).toBe('retry');
  });

  it('离线态不提供「重新登录」，也不出现扫码引导', () => {
    const view = viewOf({ phase: 'offline' });
    expect(view.primary?.kind).toBe('retry');
    expect(view.secondary).toBeNull();
    expect(view.body).not.toContain('扫码登录');
  });
});
