/**
 * 市场 M→R 事件中心。
 *
 * market.events 是推送类通道：renderer 先建立本地监听，再 invoke 登记订阅；
 * 主进程在安装/更新/卸载/启停完成后经同一通道名 send，页面据此刷新，不轮询。
 *
 * 事件低频且体量小，不做队列与合并；只做订阅登记、存活判断与坏发送端清理。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { marketEvents, type MarketChangeEvent } from '@aster/contracts';
import type { IpcEventSender } from '../agent/event-hub.js';
import type { MarketChangeDraft } from './market-host.js';

export interface MarketEventHubOptions {
  readonly now?: () => number;
}

export class MarketEventHub {
  private readonly subscribers = new Map<string, IpcEventSender>();
  private readonly now: () => number;

  constructor(options: MarketEventHubOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  subscribe(sender: IpcEventSender): string {
    const subscriptionId = randomUUID();
    this.subscribers.set(subscriptionId, sender);
    return subscriptionId;
  }

  unsubscribe(subscriptionId: string): boolean {
    return this.subscribers.delete(subscriptionId);
  }

  /** 推送变化；已销毁的窗口当场摘除，避免向死发送端反复 send */
  publish(draft: MarketChangeDraft): void {
    const event: MarketChangeEvent = {
      eventId: randomUUID(),
      type: draft.type,
      packageId: draft.packageId,
      version: draft.version,
      at: this.now(),
    };
    for (const [subscriptionId, sender] of [...this.subscribers.entries()]) {
      if (sender.isDestroyed()) {
        this.subscribers.delete(subscriptionId);
        continue;
      }
      sender.send(marketEvents.name, event);
    }
  }

  /** 测试与回收用：清空全部订阅 */
  dispose(): void {
    this.subscribers.clear();
  }
}
