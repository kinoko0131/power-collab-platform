/**
 * 终端事件订阅中心：把主进程的输出事件按订阅者分发到窗口。
 *
 * 与 AgentEventHub 同构但不共享队列：终端输出是高频流，订阅退订后立即停止推送。
 * 投递粒度是发送端：`webContents.send` 在渲染进程内会命中该进程所有同名监听器，
 * 按订阅 ID 投递会让同窗口的 N 个订阅互相放大成 N×N 次回调（终端行重复显示）。
 *
 * 作者：Sam（@sam）
 */
import { createTraceId, TERMINAL_EXIT_CHANNEL, TERMINAL_LINES_CHANNEL } from '@aster/contracts';
import type { TerminalEvent } from '@aster/contracts';
import { senderKeyOf, type IpcEventSender, type SenderKey } from '../agent/event-hub.js';

/** 一条投递通道：最近的发送端包装对象 + 该窗口上的订阅数 */
interface Sink {
  sender: IpcEventSender;
  refs: number;
}

export class TerminalEventHub {
  readonly #ids = new Map<string, SenderKey>();
  /** 发送端稳定键 → 投递通道；引用计数归零才停止投递 */
  readonly #sinks = new Map<SenderKey, Sink>();

  subscribe(sender: IpcEventSender): string {
    const key = senderKeyOf(sender);
    const existing = this.#sinks.get(key);
    if (existing === undefined) {
      this.#sinks.set(key, { sender, refs: 1 });
    } else {
      existing.sender = sender;
      existing.refs += 1;
    }
    const id = `term_sub_${createTraceId()}`;
    this.#ids.set(id, key);
    return id;
  }

  unsubscribe(subscriptionId: string): void {
    const key = this.#ids.get(subscriptionId);
    if (key === undefined) return;
    this.#ids.delete(subscriptionId);
    const sink = this.#sinks.get(key);
    if (sink === undefined) return;
    sink.refs -= 1;
    if (sink.refs > 0) return;
    this.#sinks.delete(key);
  }

  publish(event: TerminalEvent): void {
    const channel =
      event.type === 'terminal.lines' ? TERMINAL_LINES_CHANNEL : TERMINAL_EXIT_CHANNEL;
    for (const [key, sink] of this.#sinks) {
      if (sink.sender.isDestroyed()) {
        this.#drop(key);
        continue;
      }
      try {
        sink.sender.send(channel, event);
      } catch {
        // 窗口已销毁：忽略，下次订阅重建
      }
    }
  }

  clear(): void {
    this.#ids.clear();
    this.#sinks.clear();
  }

  /** 摘除一个发送端及其全部订阅 ID */
  #drop(key: SenderKey): void {
    this.#sinks.delete(key);
    for (const [id, candidate] of this.#ids) {
      if (candidate === key) this.#ids.delete(id);
    }
  }
}
