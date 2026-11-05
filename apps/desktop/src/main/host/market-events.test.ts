/**
 * MarketEventHub 推送面：订阅、退订、窗口销毁清理。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { MarketEventHub } from './market-events.js';

function sender(): {
  events: unknown[];
  destroyed: boolean;
  send: (channel: string, payload: unknown) => void;
  isDestroyed: () => boolean;
} {
  const events: unknown[] = [];
  const target = {
    events,
    destroyed: false,
    send: (_channel: string, payload: unknown) => {
      events.push(payload);
    },
    isDestroyed: () => target.destroyed,
  };
  return target;
}

describe('MarketEventHub', () => {
  it('订阅后收到带 eventId/at 的变化事件，退订即停止', () => {
    const hub = new MarketEventHub({ now: () => 42 });
    const target = sender();
    const subscriptionId = hub.subscribe(target);

    hub.publish({ type: 'uninstalled', packageId: 'pc.plugin.hello', version: '1.0.0' });
    expect(target.events).toHaveLength(1);
    expect(target.events[0]).toMatchObject({
      type: 'uninstalled',
      packageId: 'pc.plugin.hello',
      version: '1.0.0',
      at: 42,
    });
    expect((target.events[0] as { eventId: string }).eventId.length).toBeGreaterThan(0);

    expect(hub.unsubscribe(subscriptionId)).toBe(true);
    hub.publish({ type: 'enabled', packageId: 'pc.plugin.hello', version: '1.0.0' });
    expect(target.events).toHaveLength(1);
  });

  it('窗口销毁后自动摘除，不再发送', () => {
    const hub = new MarketEventHub();
    const target = sender();
    hub.subscribe(target);
    target.destroyed = true;
    hub.publish({ type: 'installed', packageId: 'pc.plugin.hello', version: '1.0.0' });
    expect(target.events).toHaveLength(0);
  });

  // 与 AgentEventHub 同一口径：`webContents.send` 在渲染进程内是广播，
  // 按订阅 ID 各发一条会让同窗口的两个消费者都收到两份事件。
  it('同一窗口的两次订阅只投递一份，退订其一不影响投递', () => {
    const hub = new MarketEventHub({ now: () => 42 });
    const target = sender();
    const first = hub.subscribe(target);
    hub.subscribe(target);

    hub.publish({ type: 'installed', packageId: 'pc.plugin.hello', version: '1.0.0' });
    expect(target.events).toHaveLength(1);

    expect(hub.unsubscribe(first)).toBe(true);
    hub.publish({ type: 'updated', packageId: 'pc.plugin.hello', version: '1.0.1' });
    expect(target.events).toHaveLength(2);
  });

  // router 每次 IPC 调用给出新的 sender 包装对象，同窗口只有 id 稳定；
  // 若退回对象身份去重，同窗口会登记两份、事件被 send 两次。
  it('同一 webContents id 的两个 sender 包装对象仍只投递一份', () => {
    const hub = new MarketEventHub({ now: () => 42 });
    const a = sender();
    const b = sender();
    hub.subscribe({ ...a, id: 7 });
    hub.subscribe({ ...b, id: 7 });

    hub.publish({ type: 'installed', packageId: 'pc.plugin.hello', version: '1.0.0' });
    expect(a.events.length + b.events.length).toBe(1);
  });
});
