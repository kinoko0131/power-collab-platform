// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 更新浮层状态投影：六态映射、三条行为规则（W-RUN / skip 版本 / 下次启动复现）。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import type { UpdateStatus } from '@aster/contracts';
import {
  deriveUpdateDecision,
  skippedVersionOf,
  type UpdateCardView,
  type UpdateDecisionOptions,
} from '../update-model.js';

const INFO = {
  version: '1.9.0',
  build: 20261103,
  notes: '',
  sizeBytes: 64 * 1024 * 1024,
  sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  sequence: 42,
  rolloutPercent: 100,
  minimumVersion: '1.9.0',
  artifactName: 'pkg.zip',
  rollbackTo: null,
} as const;

function status(state: UpdateStatus['state'], overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    state,
    currentVersion: '1.8.2',
    currentBuild: 1,
    channel: 'stable',
    installMode: 'signed-managed',
    installModeReason: '已签名',
    required: false,
    update: INFO,
    progress: null,
    lastCheckedAt: 1,
    lastError: null,
    rollbackAvailable: false,
    managed: false,
    pendingPrompt: false,
    secretCheckOk: null,
    ...overrides,
  };
}

const BASE: UpdateDecisionOptions = {
  skippedVersion: null,
  ignoreSkip: false,
  dismissedState: null,
  running: false,
  cancelAvailable: false,
};

function viewOf(
  next: UpdateStatus,
  options: Partial<UpdateDecisionOptions> = {},
): UpdateCardView | null {
  return deriveUpdateDecision(next, { ...BASE, ...options }).view;
}

describe('deriveUpdateDecision 六态', () => {
  it('checking / downloading / downloaded / installing / failed 各自映射', () => {
    expect(viewOf(status('checking'))?.phase).toBe('checking');
    expect(
      viewOf(
        status('downloading', {
          progress: { receivedBytes: 10, totalBytes: 100, percent: 42 },
        }),
      )?.phase,
    ).toBe('downloading');
    expect(viewOf(status('downloaded'))?.phase).toBe('ready');
    expect(viewOf(status('restart-required'))?.phase).toBe('ready');
    expect(viewOf(status('installing'))?.phase).toBe('installing');
    expect(viewOf(status('failed'))?.phase).toBe('failed');
    expect(viewOf(status('required', { required: true }))?.phase).toBe('forced');
  });

  it('非强制的 available 弹「更新就绪」但只提示；idle / up-to-date / managed 保持静默', () => {
    const available = viewOf(status('available'));
    expect(available?.phase).toBe('ready');
    expect(available?.title).toBe('更新就绪');
    expect(available?.body).toBe('');
    expect(available?.primary).toMatchObject({ label: '立即更新', action: 'download' });
    expect(available?.canClose).toBe(true);
    expect(viewOf(status('idle'))).toBeNull();
    expect(viewOf(status('up-to-date'))).toBeNull();
    expect(viewOf(status('allowed' as UpdateStatus['state']))).toBeNull();
    expect(viewOf(status('managed', { managed: true }))).toBeNull();
  });

  it('ready 只留标题与「立即更新」，正文不再解释', () => {
    const view = viewOf(status('downloaded'));
    expect(view?.title).toBe('更新就绪');
    // U-01：下载已完成属于隐性事实，不再用正文复述
    expect(view?.body).toBe('');
    expect(view?.primary).toMatchObject({
      label: '立即更新',
      action: 'install',
      disabled: false,
    });
    expect(view?.canClose).toBe(true);
  });

  it('强制更新没有关闭入口，主操作按阶段取下载/安装', () => {
    const available = viewOf(status('required', { required: true }));
    expect(available?.phase).toBe('forced');
    expect(available?.canClose).toBe(false);
    expect(available?.primary?.action).toBe('download');

    const downloaded = viewOf(status('downloaded', { required: true }));
    expect(downloaded?.phase).toBe('forced');
    expect(downloaded?.canClose).toBe(false);
    expect(downloaded?.primary?.action).toBe('install');
    expect(downloaded?.tone).toBe('warning');
  });

  it('安装中禁用主操作且不可关闭', () => {
    const view = viewOf(status('installing'));
    expect(view?.phase).toBe('installing');
    expect(view?.canClose).toBe(false);
    expect(view?.primary?.disabled).toBe(true);
  });

  it('宿主缺失 cancel 通道时「取消」显式禁用，不伪造成功', () => {
    const view = viewOf(status('downloading'));
    expect(view?.primary?.action).toBe('cancel');
    expect(view?.primary?.disabled).toBe(true);
    expect(view?.primary?.disabledReason).toContain('取消通道');
  });
});

describe('三条行为规则', () => {
  it('W-RUN 期间不弹浮层，只输出 suppressed 标记', () => {
    const decision = deriveUpdateDecision(status('downloaded'), { ...BASE, running: true });
    expect(decision.view).not.toBeNull();
    expect(decision.suppressed).toBe(true);
  });

  it('关闭只记录版本；同一版本再次轮询不弹出', () => {
    const view = viewOf(status('downloaded'));
    expect(skippedVersionOf(view as UpdateCardView)).toBe('1.9.0');
    expect(viewOf(status('downloaded'), { skippedVersion: '1.9.0' })).toBeNull();
  });

  it('手动检查后已跳过版本可重新出现', () => {
    expect(viewOf(status('downloaded'), { skippedVersion: '1.9.0', ignoreSkip: true })?.phase).toBe(
      'ready',
    );
  });

  it('已下载未安装：新会话（无 skip）仍进入 ready，不重新下载', () => {
    const view = viewOf(status('downloaded'));
    expect(view?.phase).toBe('ready');
    expect(view?.primary?.action).toBe('install');
  });
});
