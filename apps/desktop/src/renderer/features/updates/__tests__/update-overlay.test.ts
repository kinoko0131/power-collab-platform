// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 更新浮层组件：六态 DOM、关闭入口、静默标记、真实通道调用与无障碍。
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '@aster/contracts';
import { createUpdateCardElement, createUpdateOverlay } from '../update-overlay.js';
import { deriveUpdateDecision, type UpdateDecisionOptions } from '../update-model.js';
import { SKIPPED_VERSION_KEY } from '../update-controller.js';
import type { UpdateBridge } from '../update-bridge.js';

const INFO = {
  version: '1.9.0',
  build: 1,
  notes: '',
  sizeBytes: 64 * 1024 * 1024,
  sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  sequence: 1,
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

function cardFor(next: UpdateStatus) {
  const view = deriveUpdateDecision(next, BASE).view;
  if (view === null) throw new Error('expected view');
  return { view, element: createUpdateCardElement(view) };
}

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function makeBridge(initial: UpdateStatus) {
  const current = initial;
  const install = vi.fn(async () => ({
    ok: true as const,
    value: { status: current },
    traceId: 'test',
  }));
  const check = vi.fn(async () => ({ ok: true as const, value: current, traceId: 'test' }));
  const bridge: UpdateBridge = {
    status: async () => ({ ok: true, value: current, traceId: 'test' }),
    check,
    download: async () => ({ ok: true, value: { status: current }, traceId: 'test' }),
    install,
  };
  return { bridge, install, check };
}

describe('更新浮层六态 DOM', () => {
  it('ready 形态：标题、右下「重启并更新」、右上 ×，正文隐藏', () => {
    const { element } = cardFor(status('downloaded'));
    expect(element.getAttribute('role')).toBe('region');
    expect(element.querySelector('.pc-update__title')?.textContent).toBe('更新就绪');
    // U-01：正文为空时整段隐藏
    expect((element.querySelector('.pc-update__body') as HTMLElement).hidden).toBe(true);
    expect(element.querySelector('.pc-update__action')?.textContent).toBe('重启并更新');
    expect((element.querySelector('.pc-update__close') as HTMLButtonElement).hidden).toBe(false);
  });

  it('forced 无关闭入口，警示色，主操作「升级」', () => {
    const { element } = cardFor(status('required', { required: true }));
    expect(element.dataset['tone']).toBe('warning');
    expect((element.querySelector('.pc-update__close') as HTMLButtonElement).hidden).toBe(true);
    // U-05：强制态标题带目标版本，按钮只写动作
    expect(element.querySelector('.pc-update__title')?.textContent).toBe(
      '需要升级到 1.9.0 才能继续',
    );
    expect(element.querySelector('.pc-update__action')?.textContent).toBe('升级');
  });

  it('installing 无关闭入口且主操作禁用', () => {
    const { element } = cardFor(status('installing'));
    expect((element.querySelector('.pc-update__close') as HTMLButtonElement).hidden).toBe(true);
    expect((element.querySelector('.pc-update__action') as HTMLButtonElement).disabled).toBe(true);
    expect(element.getAttribute('aria-busy')).toBe('true');
  });

  it('downloading 展示百分比与体积，取消按钮因缺通道禁用', () => {
    const { element } = cardFor(
      status('downloading', {
        progress: { receivedBytes: 27 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, percent: 42 },
      }),
    );
    expect(element.querySelector('.pc-update__body')?.textContent).toContain('42%');
    expect(element.querySelector('.pc-update__body')?.textContent).toContain('MB');
    const cancel = element.querySelector('.pc-update__action') as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    expect(cancel.title).toContain('取消通道');
  });

  it('failed 展示可读原因并给「重试」', () => {
    const { element } = cardFor(
      status('failed', {
        lastError: { code: 'ASTER-UPD-NETWORK', message: '下载中断，请重试' },
      }),
    );
    expect(element.querySelector('.pc-update__body')?.textContent).toBe('下载中断，请重试');
    expect(element.querySelector('.pc-update__action')?.textContent).toBe('重试');
  });

  it('aria-live 状态区存在且不依赖颜色单独表达', () => {
    const { element } = cardFor(status('downloaded'));
    const live = element.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live?.getAttribute('role')).toBe('status');
    expect(element.querySelector('.pc-update__title')?.textContent).not.toBe('');
  });
});

describe('更新浮层运行时', () => {
  it('读取真实 status 后展示；× 只写版本并隐藏', async () => {
    const storage = new MemoryStorage();
    const { bridge } = makeBridge(status('downloaded'));
    const overlay = createUpdateOverlay({ bridge, storage, pollIntervalMs: 0 });
    await overlay.refresh();
    expect(overlay.element.hidden).toBe(false);
    expect(overlay.marker.hidden).toBe(true);

    (overlay.element.querySelector('.pc-update__close') as HTMLButtonElement).click();
    expect(storage.getItem(SKIPPED_VERSION_KEY)).toBe('1.9.0');
    expect(overlay.element.hidden).toBe(true);
  });

  it('W-RUN 时浮层隐藏，静默标记出现；任务结束浮层恢复', async () => {
    const { bridge } = makeBridge(status('downloaded'));
    const overlay = createUpdateOverlay({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
    });
    await overlay.refresh();
    overlay.setRunning(true);
    expect(overlay.element.hidden).toBe(true);
    expect(overlay.marker.hidden).toBe(false);
    expect(overlay.marker.textContent).toContain('有更新待处理');

    overlay.setRunning(false);
    expect(overlay.element.hidden).toBe(false);
    expect(overlay.marker.hidden).toBe(true);
  });

  it('「更新」按钮落到真实 install 通道', async () => {
    const { bridge, install } = makeBridge(status('downloaded'));
    const overlay = createUpdateOverlay({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
    });
    await overlay.refresh();
    (overlay.element.querySelector('.pc-update__action') as HTMLButtonElement).click();
    expect(install).toHaveBeenCalledWith({ confirmQuit: true });
  });

  it('无桥时保持隐藏，不产生错误', async () => {
    const overlay = createUpdateOverlay({
      bridge: null,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
    });
    await overlay.refresh();
    expect(overlay.element.hidden).toBe(true);
    expect(overlay.marker.hidden).toBe(true);
  });
});
