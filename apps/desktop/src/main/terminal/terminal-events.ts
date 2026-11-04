/**
 * 终端事件订阅中心：把主进程的输出事件按订阅者分发到窗口。
 *
 * 与 AgentEventHub 同构但不共享队列：终端输出是高频流，订阅退订后立即停止推送。
 *
 * 作者：Sam（@sam）
 */
import { createTraceId, TERMINAL_EXIT_CHANNEL, TERMINAL_LINES_CHANNEL } from '@aster/contracts';
import type { TerminalEvent } from '@aster/contracts';
import type { IpcEventSender } from '../agent/event-hub.js';

export class TerminalEventHub {
  readonly #sinks = new Map<string, IpcEventSender>();

  subscribe(sender: IpcEventSender): string {
    const id = `term_sub_${createTraceId()}`;
    this.#sinks.set(id, sender);
    return id;
  }

  unsubscribe(subscriptionId: string): void {
    this.#sinks.delete(subscriptionId);
  }

  publish(event: TerminalEvent): void {
    const channel =
      event.type === 'terminal.lines' ? TERMINAL_LINES_CHANNEL : TERMINAL_EXIT_CHANNEL;
    for (const [id, sender] of this.#sinks) {
      if (sender.isDestroyed()) {
        this.#sinks.delete(id);
        continue;
      }
      try {
        sender.send(channel, event);
      } catch {
        // 窗口已销毁：忽略，下次订阅重建
      }
    }
  }

  clear(): void {
    this.#sinks.clear();
  }
}
