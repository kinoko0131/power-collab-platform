// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 「更新就绪」浮层验收：出现 / 关闭，以及严格「仅提示」——
 * 检查与浮层出现阶段不得调用 download / install 通道。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '@aster/contracts';
import { createUpdateOverlay } from '../update-overlay.js';
import { updateCheckMessage } from '../update-model.js';
import type { UpdateBridge } from '../update-bridge.js';
import { SKIPPED_VERSION_KEY } from '../update-controller.js';

const AVAILABLE: UpdateStatus = {
  state: 'available',
  currentVersion: '0.1.0',
  currentBuild: 10,
  channel: 'stable',
  installMode: 'signed-managed',
  installModeReason: '已签名',
  required: false,
  update: {
    version: '0.2.0',
    build: 12,
    notes: '',
    sizeBytes: 64 * 1024,
    sha256: 'a'.repeat(64),
    sequence: 1,
    rolloutPercent: 100,
    minimumVersion: '0.1.0',
    artifactName: 'PowerCollab-0.2.0-arm64.zip',
    rollbackTo: null,
  },
  progress: null,
  lastCheckedAt: 1,
  lastError: null,
  rollbackAvailable: false,
  managed: false,
  pendingPrompt: false,
  secretCheckOk: null,
};

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function makeBridge(): {
  bridge: UpdateBridge;
  download: ReturnType<typeof vi.fn>;
  install: ReturnType<typeof vi.fn>;
} {
  const download = vi.fn(async () => ({
    ok: true as const,
    value: { status: AVAILABLE },
    traceId: 'test',
  }));
  const install = vi.fn(async () => ({
    ok: true as const,
    value: { status: AVAILABLE },
    traceId: 'test',
  }));
  const bridge: UpdateBridge = {
    status: async () => ({ ok: true, value: AVAILABLE, traceId: 'test' }),
    check: async () => ({ ok: true, value: AVAILABLE, traceId: 'test' }),
    download,
    install,
  };
  return { bridge, download, install };
}

describe('「更新就绪」浮层：仅提示，不自动下载安装', () => {
  it('检测到新版本后出现，主按钮为「立即更新」，且未调用 download/install', async () => {
    const { bridge, download, install } = makeBridge();
    const overlay = createUpdateOverlay({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
    });

    await overlay.refresh();

    expect(overlay.element.hidden).toBe(false);
    expect(overlay.element.querySelector('.pc-update__title')?.textContent).toBe('更新就绪');
    expect(overlay.element.querySelector('.pc-update__action')?.textContent).toBe('立即更新');
    // 不静默安装：仅出现提示，不触发下载/安装通道
    expect(download).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();

    // 用户点击「立即更新」后才走 download
    (overlay.element.querySelector('.pc-update__action') as HTMLButtonElement).click();
    expect(download).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
  });

  it('可关闭：点击 × 后隐藏并只记录 skip 版本', async () => {
    const { bridge, download } = makeBridge();
    const storage = new MemoryStorage();
    const overlay = createUpdateOverlay({ bridge, storage, pollIntervalMs: 0 });
    await overlay.refresh();

    (overlay.element.querySelector('.pc-update__close') as HTMLButtonElement).click();
    expect(overlay.element.hidden).toBe(true);
    expect(storage.getItem(SKIPPED_VERSION_KEY)).toBe('0.2.0');
    expect(download).not.toHaveBeenCalled();
  });

  it('可键盘关闭：Esc 在焦点不在浮层内时同样生效', async () => {
    const { bridge } = makeBridge();
    const overlay = createUpdateOverlay({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
    });
    overlay.start();
    await overlay.refresh();
    expect(overlay.element.hidden).toBe(false);

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(overlay.element.hidden).toBe(true);
    overlay.stop();
  });
});

describe('设置页检查结果', () => {
  it('版本相同提示「无需更新」，失败时带宿主原因', () => {
    expect(updateCheckMessage({ ...AVAILABLE, state: 'up-to-date', update: null })).toBe(
      '无需更新',
    );
    expect(
      updateCheckMessage({
        ...AVAILABLE,
        state: 'failed',
        update: null,
        lastError: { code: 'ASTER-UPD-NETWORK', message: '无法连接更新源，请检查网络后重试' },
      }),
    ).toContain('检查失败：无法连接更新源');
  });
});
