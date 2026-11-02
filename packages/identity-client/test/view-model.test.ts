/**
 * 登录视图模型单测：16 个错误码全覆盖且行动唯一（PBC-ACC-01/ACC-04、spec/27 §7.3）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AUTH_CODES, ORG_CODES } from '../src/errors.js';
import {
  AUTH_RECOVERY,
  buildLoginViewModel,
  describeSession,
  explainAuthError,
} from '../src/view-model.js';

const ALL_CODES = [...Object.values(AUTH_CODES), ...Object.values(ORG_CODES)];

describe('错误码 → 恢复动作映射', () => {
  it('恰好覆盖 spec/27 §9 的 16 个错误码', () => {
    const unique = new Set(ALL_CODES);
    expect(unique.size).toBe(16);
    expect(Object.keys(AUTH_RECOVERY).sort()).toEqual([...unique].sort());
  });

  it('每个错误码各只有 1 个主行动，文案非空', () => {
    for (const code of ALL_CODES) {
      const explanation = explainAuthError(code);
      expect(explanation.code).toBe(code);
      expect(explanation.title.length).toBeGreaterThan(0);
      expect(explanation.description.length).toBeGreaterThan(0);
      expect(explanation.actions.filter((item) => item.primary)).toHaveLength(1);
    }
  });

  it('不可重试的错误码给出管理员/设置类引导', () => {
    for (const code of [
      AUTH_CODES.ORG_NOT_ALLOWED,
      AUTH_CODES.DEVICE_LOCKED,
      ORG_CODES.ORG_DATA_INVALID,
      ORG_CODES.DIRECTORY_FORBIDDEN,
    ]) {
      const explanation = explainAuthError(code);
      expect(explanation.retryable).toBe(false);
      expect(
        explanation.actions.some(
          (item) => item.id === 'open_settings' || item.id === 'contact_admin',
        ),
      ).toBe(true);
    }
  });

  it('未识别错误码回落为可重试诊断路径', () => {
    const explanation = explainAuthError('AUTH-9999');
    expect(explanation.code).toBe('AUTH-9999');
    expect(explanation.retryable).toBe(true);
    expect(explanation.actions.map((item) => item.id)).toContain('copy_diagnostics');
  });

  it('连续失败 3 次后追加诊断入口', () => {
    const explanation = explainAuthError(AUTH_CODES.VALIDATION_FAILED, 3);
    expect(explanation.actions.map((item) => item.id)).toContain('copy_diagnostics');
  });
});

describe('登录页视图模型', () => {
  it('二维码加载中不提供可点击行动', () => {
    const model = buildLoginViewModel({ phase: 'qr_loading' });
    expect(model.actions).toHaveLength(0);
    expect(model.qr).toBeNull();
  });

  it('等待扫码展示二维码有效期与刷新/浏览器行动', () => {
    const model = buildLoginViewModel({
      phase: 'waiting_scan',
      qr: { imageDataUri: 'data:image/png;base64,AAA', expiresInSec: 180, refreshed: false },
    });
    expect(model.statusText).toContain('180');
    expect(model.actions.map((item) => item.id)).toEqual(['refresh_qr', 'use_browser']);
  });

  it('错误态使用错误码对应行动', () => {
    const model = buildLoginViewModel({ phase: 'error', errorCode: AUTH_CODES.ORG_NOT_ALLOWED });
    expect(model.error?.code).toBe(AUTH_CODES.ORG_NOT_ALLOWED);
    expect(model.actions[0]?.id).toBe('contact_admin');
  });
});

describe('离线状态横幅', () => {
  it('ONLINE 不展示降级行动', () => {
    expect(describeSession('ONLINE', 0).actions).toHaveLength(0);
  });

  it('OFFLINE_GRACE 展示剩余小时并提示仅本地能力', () => {
    const banner = describeSession('OFFLINE_GRACE', 71 * 3_600_000);
    expect(banner.text).toContain('71');
    expect(banner.text).toContain('仅本地能力');
    expect(banner.readOnlyOverlay).toBe(false);
  });

  it('OFFLINE_LOCKED 与 SIGNED_OUT 进入只读遮罩', () => {
    expect(describeSession('OFFLINE_LOCKED', 0).readOnlyOverlay).toBe(true);
    expect(describeSession('SIGNED_OUT', 0).readOnlyOverlay).toBe(true);
  });
});
