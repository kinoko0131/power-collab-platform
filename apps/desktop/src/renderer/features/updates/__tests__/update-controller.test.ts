// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 更新控制器：真实通道调用、skip 持久化、手动检查、W-RUN 抑制。
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '@aster/contracts';
import { UpdateOverlayController, SKIPPED_VERSION_KEY } from '../update-controller.js';
import type { StorageLike } from '../update-controller.js';
import type { UpdateBridge } from '../update-bridge.js';
import type { UpdateDecision } from '../update-model.js';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const INFO = {
  version: '1.9.0',
  build: 20261103,
  notes: '',
  sizeBytes: 1024,
  sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  sequence: 1,
  rolloutPercent: 100,
  minimumVersion: '1.9.0',
  artifactName: 'pkg.zip',
  rollbackTo: null,
} as const;

function downloaded(required = false): UpdateStatus {
  return {
    state: 'downloaded',
    currentVersion: '1.8.2',
    currentBuild: 1,
    channel: 'stable',
    installMode: 'signed-managed',
    installModeReason: '已签名',
    required,
    update: INFO,
    progress: null,
    lastCheckedAt: 1,
    lastError: null,
    rollbackAvailable: false,
    managed: false,
    pendingPrompt: false,
    secretCheckOk: null,
  };
}

function makeBridge(initial: UpdateStatus): {
  bridge: UpdateBridge;
  setStatus: (next: UpdateStatus) => void;
  install: ReturnType<typeof vi.fn>;
  check: ReturnType<typeof vi.fn>;
} {
  let current = initial;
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
  return {
    bridge,
    setStatus: (next) => {
      current = next;
    },
    install,
    check,
  };
}

function collect(): { onChange: (decision: UpdateDecision) => void; decisions: UpdateDecision[] } {
  const decisions: UpdateDecision[] = [];
  return {
    decisions,
    onChange: (decision) => {
      decisions.push(decision);
    },
  };
}

describe('UpdateOverlayController', () => {
  it('轮询真实 status 后投影为 ready', async () => {
    const { bridge } = makeBridge(downloaded());
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    await controller.refresh();
    expect(sink.decisions.at(-1)?.view?.phase).toBe('ready');
  });

  it('关闭写入 skippedVersion；重启后同版本仍保持静默', async () => {
    const { bridge } = makeBridge(downloaded());
    const storage = new MemoryStorage();
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge,
      storage,
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    await controller.refresh();
    controller.dismiss();
    expect(storage.getItem(SKIPPED_VERSION_KEY)).toBe('1.9.0');
    expect(sink.decisions.at(-1)?.view).toBeNull();

    const restarted = new UpdateOverlayController({
      bridge,
      storage,
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    await restarted.refresh();
    expect(sink.decisions.at(-1)?.view).toBeNull();
  });

  it('手动检查忽略 skip，让同版本重新出现', async () => {
    const { bridge, check } = makeBridge(downloaded());
    const storage = new MemoryStorage();
    storage.setItem(SKIPPED_VERSION_KEY, '1.9.0');
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge,
      storage,
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    await controller.refresh();
    expect(sink.decisions.at(-1)?.view).toBeNull();

    await controller.checkManually();
    expect(check).toHaveBeenCalledWith({ manual: true });
    expect(sink.decisions.at(-1)?.view?.phase).toBe('ready');
  });

  it('W-RUN 时只输出 suppressed，任务结束后浮层恢复', async () => {
    const { bridge } = makeBridge(downloaded());
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    await controller.refresh();
    controller.setRunning(true);
    expect(sink.decisions.at(-1)).toMatchObject({ suppressed: true });
    expect(sink.decisions.at(-1)?.view).not.toBeNull();

    controller.setRunning(false);
    expect(sink.decisions.at(-1)).toMatchObject({ suppressed: false });
  });

  it('「更新」走真实 install 通道并携带 confirmQuit', async () => {
    const { bridge, install } = makeBridge(downloaded());
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    await controller.refresh();
    await controller.install();
    expect(install).toHaveBeenCalledWith({ confirmQuit: true });
  });

  it('无 cancel 通道时 cancel 返回 false，不伪造成功', async () => {
    const { bridge } = makeBridge(downloaded());
    const controller = new UpdateOverlayController({
      bridge,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
      onChange: () => undefined,
    });
    await expect(controller.cancel()).resolves.toBe(false);
  });

  it('桥缺失时保持静默，不抛错', async () => {
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge: null,
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    controller.start();
    await controller.refresh();
    expect(sink.decisions).toHaveLength(0);
    controller.stop();
  });

  it('无更新源（UNIMPLEMENTED）：36 秒内只探一次，之后完全不轮询', async () => {
    vi.useFakeTimers();
    try {
      const status = vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'ASTER-IPC-UNIMPLEMENTED' as const,
          message: '未装配更新服务',
          retryable: false,
          recoverActions: [],
          traceId: 'test',
        },
      }));
      const sink = collect();
      const controller = new UpdateOverlayController({
        bridge: { status },
        storage: new MemoryStorage(),
        onChange: sink.onChange,
      });
      controller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.isDisabled).toBe(true);
      expect(sink.decisions.at(-1)?.view).toBeNull();
      await vi.advanceTimersByTimeAsync(36_000);
      expect(status).toHaveBeenCalledTimes(1);
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('有更新源时拉长间隔：36 秒内只轮询到个位数', async () => {
    vi.useFakeTimers();
    try {
      const status = vi.fn(async () => ({
        ok: true as const,
        value: downloaded(),
        traceId: 'test',
      }));
      const controller = new UpdateOverlayController({
        bridge: { status },
        storage: new MemoryStorage(),
        onChange: () => undefined,
      });
      controller.start();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(36_000);
      expect(status.mock.calls.length).toBeLessThanOrEqual(3);
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('状态失败时指数退避：60s → 120s，不再每秒重试', async () => {
    vi.useFakeTimers();
    try {
      const status = vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'ASTER-INTERNAL' as const,
          message: '状态不可用',
          retryable: true,
          recoverActions: [],
          traceId: 'test',
        },
      }));
      const controller = new UpdateOverlayController({
        bridge: { status },
        storage: new MemoryStorage(),
        onChange: () => undefined,
      });
      controller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(status).toHaveBeenCalledTimes(1);
      // 首次失败后间隔 60s 起步并翻倍：下一次在 t=120s
      await vi.advanceTimersByTimeAsync(60_000);
      expect(status).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(status).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(240_000);
      expect(status).toHaveBeenCalledTimes(3);
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('宿主返回 failed 状态：后台轮询不弹浮层，36 秒内不再轮询', async () => {
    vi.useFakeTimers();
    try {
      const failed: UpdateStatus = {
        state: 'failed',
        currentVersion: '1.8.2',
        currentBuild: 1,
        channel: 'stable',
        installMode: 'signed-managed',
        installModeReason: '已签名',
        required: false,
        update: null,
        progress: null,
        lastCheckedAt: 1,
        lastError: {
          code: 'ASTER-UPD-NETWORK',
          message: '无法连接更新源，请检查网络后重试',
        },
        rollbackAvailable: false,
        managed: false,
        pendingPrompt: false,
        secretCheckOk: null,
      };
      const status = vi.fn(async () => ({ ok: true as const, value: failed, traceId: 'test' }));
      const sink = collect();
      const controller = new UpdateOverlayController({
        bridge: { status },
        storage: new MemoryStorage(),
        onChange: sink.onChange,
      });
      controller.start();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
      // 后台看到 failed 只退避，不投影成「更新失败」浮层
      expect(sink.decisions.at(-1)?.view).toBeNull();
      await vi.advanceTimersByTimeAsync(36_000);
      expect(status).toHaveBeenCalledTimes(1);
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('手动检查失败：结果返回给设置页，浮层仍不弹失败卡片', async () => {
    const failedStatus: UpdateStatus = {
      state: 'failed',
      currentVersion: '1.8.2',
      currentBuild: 1,
      channel: 'stable',
      installMode: 'signed-managed',
      installModeReason: '已签名',
      required: false,
      update: null,
      progress: null,
      lastCheckedAt: 1,
      lastError: {
        code: 'ASTER-UPD-NETWORK',
        message: '无法连接更新源，请检查网络后重试',
      },
      rollbackAvailable: false,
      managed: false,
      pendingPrompt: false,
      secretCheckOk: null,
    };
    const sink = collect();
    const controller = new UpdateOverlayController({
      bridge: {
        status: async () => ({ ok: true, value: failedStatus, traceId: 'test' }),
        check: async () => ({ ok: true, value: failedStatus, traceId: 'test' }),
      },
      storage: new MemoryStorage(),
      pollIntervalMs: 0,
      onChange: sink.onChange,
    });
    const result = await controller.checkManually();
    expect(result?.state).toBe('failed');
    expect(sink.decisions.at(-1)?.view).toBeNull();
  });
});
