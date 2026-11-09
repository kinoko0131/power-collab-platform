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
import { senderKeyOf, type IpcEventSender, type SenderKey } from '../agent/event-hub.js';
import type { MarketChangeDraft } from './market-host.js';

export interface MarketEventHubOptions {
  readonly now?: () => number;
}

export class MarketEventHub {
  private readonly subscribers = new Map<string, SenderKey>();
  /** 发送端稳定键 → 投递通道：同窗口多次订阅只投递一份（IPC 在渲染进程内是广播） */
  private readonly sinks = new Map<SenderKey, { sender: IpcEventSender; refs: number }>();
  private readonly now: () => number;

  constructor(options: MarketEventHubOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  subscribe(sender: IpcEventSender): string {
    const key = senderKeyOf(sender);
    const existing = this.sinks.get(key);
    if (existing === undefined) {
      this.sinks.set(key, { sender, refs: 1 });
    } else {
      existing.sender = sender;
      existing.refs += 1;
    }
    const subscriptionId = randomUUID();
    this.subscribers.set(subscriptionId, key);
    return subscriptionId;
  }

  unsubscribe(subscriptionId: string): boolean {
    const key = this.subscribers.get(subscriptionId);
    if (key === undefined) return false;
    this.subscribers.delete(subscriptionId);
    const sink = this.sinks.get(key);
    if (sink === undefined) return true;
    sink.refs -= 1;
    if (sink.refs > 0) return true;
    this.sinks.delete(key);
    return true;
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
    for (const [key, sink] of [...this.sinks.entries()]) {
      if (sink.sender.isDestroyed()) {
        this.drop(key);
        continue;
      }
      sink.sender.send(marketEvents.name, event);
    }
  }

  /** 测试与回收用：清空全部订阅 */
  dispose(): void {
    this.subscribers.clear();
    this.sinks.clear();
  }

  private drop(key: SenderKey): void {
    this.sinks.delete(key);
    for (const [subscriptionId, candidate] of this.subscribers) {
      if (candidate === key) this.subscribers.delete(subscriptionId);
    }
  }
}
