/**
 * 市场控制器：只验状态推进与错误透传，不碰宿主实现。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createAppError, type ErrorCode, type IpcResult } from '@aster/contracts';
import type { MarketBridge } from './market-bridge.js';
import { MarketController } from './market-controller.js';
import { failureText, licenseLabel, type MarketItem } from './market-model.js';

const hello: MarketItem = {
  packageId: 'pc.plugin.hello',
  name: '示例插件',
  version: '1.0.0',
  summary: '把一个文本文件读成摘要。',
  installed: false,
  installedVersion: null,
  requiredLicense: null,
};

const pro: MarketItem = {
  ...hello,
  packageId: 'pc.plugin.pro',
  name: '团队插件',
  requiredLicense: 'license.pro',
};

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value, traceId: 'trace-1' };
}

function fail(code: ErrorCode): IpcResult<never> {
  return { ok: false, error: createAppError(code, 'trace-1') };
}

function bridgeWith(list: () => Promise<IpcResult<{ items: MarketItem[] }>>): MarketBridge {
  return {
    list,
    install: async () => fail('ASTER-MKT-NOT-ENTITLED'),
    invoke: async () => fail('ASTER-MKT-PLUGIN-ERROR'),
  } as unknown as MarketBridge;
}

describe('插件市场控制器', () => {
  it('列表回包原样进入状态，未选中项不预选', async () => {
    const controller = new MarketController(bridgeWith(async () => ok({ items: [hello, pro] })));
    await controller.load();
    const state = controller.getState();
    expect(state.phase).toBe('ready');
    expect(state.items.map((item) => item.packageId)).toEqual(['pc.plugin.hello', 'pc.plugin.pro']);
    expect(state.selectedId).toBeNull();
  });

  it('列表失败保留契约码与可读原因', async () => {
    const controller = new MarketController(bridgeWith(async () => fail('AUTH-2006')));
    await controller.load();
    const state = controller.getState();
    expect(state.phase).toBe('error');
    expect(state.error?.code).toBe('AUTH-2006');
    expect(failureText(state.error ?? { code: '', message: '' })).toMatch(/^AUTH-2006 · .+/);
  });

  it('安装成功后更新条目并回拉命令', async () => {
    let installed = false;
    const bridge = {
      list: async () =>
        ok({
          items: [
            installed
              ? {
                  ...hello,
                  installed: true,
                  installedVersion: '1.0.0',
                  commands: [{ id: 'greet', title: '打招呼' }],
                }
              : hello,
          ],
        }),
      install: async () => {
        installed = true;
        return ok({
          packageId: 'pc.plugin.hello',
          version: '1.0.0',
          digest: 'sha256-abc',
          keyId: 'k1',
          alreadyInstalled: false,
          auditEventId: 'audit-1',
        });
      },
      invoke: async () => fail('ASTER-MKT-PLUGIN-ERROR'),
    } as unknown as MarketBridge;

    const controller = new MarketController(bridge);
    await controller.load();
    await controller.install('pc.plugin.hello');
    const state = controller.getState();
    expect(state.installingId).toBeNull();
    expect(state.items[0]?.installed).toBe(true);
    expect(state.items[0]?.commands?.[0]?.id).toBe('greet');
  });

  it('安装失败按插件记录错误码，未获得许可不再进入安装中', async () => {
    const controller = new MarketController(bridgeWith(async () => ok({ items: [pro] })));
    await controller.load();
    await controller.install('pc.plugin.pro');
    const state = controller.getState();
    expect(state.installingId).toBeNull();
    expect(failureText(state.installErrors['pc.plugin.pro'] ?? { code: '', message: '' })).toMatch(
      /^ASTER-MKT-NOT-ENTITLED · 市场中没有该插件或当前组织无许可$/,
    );
  });

  it('调用成功保留 invokeId，失败只留一个错误通道', async () => {
    let mode: 'ok' | 'fail' = 'ok';
    const bridge = {
      list: async () =>
        ok({
          items: [
            {
              ...hello,
              installed: true,
              installedVersion: '1.0.0',
              commands: [{ id: 'greet', title: '打招呼' }],
            },
          ],
        }),
      install: async () => fail('ASTER-MKT-INSTALL-FAILED'),
      invoke: async () =>
        mode === 'ok'
          ? ok({
              invokeId: 'inv-1',
              result: { summary: 'ok' },
              snapshot: null,
              auditEventId: 'audit-2',
              durationMs: 12,
            })
          : fail('ASTER-MKT-FILE-NOT-GRANTED'),
    } as unknown as MarketBridge;

    const controller = new MarketController(bridge);
    await controller.load();
    await controller.invoke('pc.plugin.hello', 'greet', '/tmp/input.txt');
    expect(controller.getState().run?.output.invokeId).toBe('inv-1');

    mode = 'fail';
    await controller.invoke('pc.plugin.hello', 'greet', '');
    expect(failureText(controller.getState().invokeError ?? { code: '', message: '' })).toMatch(
      /^ASTER-MKT-FILE-NOT-GRANTED · .+/,
    );
  });

  it('通道缺失时进入可重试的错误态，不抛异常', async () => {
    const controller = new MarketController(null);
    await controller.load();
    const state = controller.getState();
    expect(state.channelAvailable).toBe(false);
    expect(state.phase).toBe('error');
    expect(failureText(state.error ?? { code: '', message: '' })).toBe(
      'ASTER-IPC-UNIMPLEMENTED · 宿主未提供市场通道',
    );
  });
});

describe('许可标记', () => {
  it('按网关字段显示，不自造文案', () => {
    expect(licenseLabel('license.pro')).toBe('需要 pro');
    expect(licenseLabel(null)).toBeNull();
    expect(licenseLabel(undefined)).toBeNull();
  });
});
