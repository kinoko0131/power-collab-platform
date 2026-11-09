/**
 * TerminalEventHub 投递面用例：同窗口多订阅不重复投递、引用计数、销毁清理。
 *
 * `webContents.send` 在渲染进程内是广播：一条消息命中该进程所有同名监听器。
 * 早期实现按订阅 ID 各发一条，同窗口 N 个订阅会让每个消费者收到 N 份终端输出行。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  TERMINAL_EXIT_CHANNEL,
  TERMINAL_LINES_CHANNEL,
  type TerminalEvent,
} from '@aster/contracts';
import type { IpcEventSender } from '../agent/event-hub.js';
import { TerminalEventHub } from './terminal-events.js';

function createSender(
  destroyed = false,
  id?: number,
): {
  sender: IpcEventSender;
  received: Array<{ channel: string; payload: unknown }>;
} {
  const received: Array<{ channel: string; payload: unknown }> = [];
  const sender: IpcEventSender = {
    send: (channel, payload) => {
      received.push({ channel, payload });
    },
    isDestroyed: () => destroyed,
    ...(id === undefined ? {} : { id }),
  };
  return { sender, received };
}

const lines: TerminalEvent = {
  type: 'terminal.lines',
  terminalId: 'term-1',
  sessionId: 'sess-1',
  seq: 1,
  stream: 'stdout',
  text: 'hello',
  truncated: false,
};

const exit: TerminalEvent = {
  type: 'terminal.exit',
  terminalId: 'term-1',
  sessionId: 'sess-1',
  seq: 2,
  code: 0,
  signal: null,
  cancelled: false,
  timedOut: false,
  truncated: false,
};

describe('TerminalEventHub', () => {
  it('同一窗口的两次订阅只投递一份，并按事件类型选择通道', () => {
    const hub = new TerminalEventHub();
    const { sender, received } = createSender();
    hub.subscribe(sender);
    hub.subscribe(sender);

    hub.publish(lines);
    hub.publish(exit);

    expect(received.map((item) => item.channel)).toEqual([
      TERMINAL_LINES_CHANNEL,
      TERMINAL_EXIT_CHANNEL,
    ]);
    expect(received[0]?.payload).toBe(lines);
  });

  it('同一 webContents id 的两个 sender 包装对象仍只投递一份（对象身份不可靠）', () => {
    const hub = new TerminalEventHub();
    const a = createSender(false, 7);
    const b = createSender(false, 7);
    hub.subscribe(a.sender);
    hub.subscribe(b.sender);

    hub.publish(lines);

    // router 每次 IPC 调用给出新的包装对象，只有 id 能判定「同一个窗口」
    expect(a.sender).not.toBe(b.sender);
    expect(a.received.length + b.received.length).toBe(1);
  });

  it('引用计数：退订其一仍继续投递，全部退订后停止', () => {
    const hub = new TerminalEventHub();
    const { sender, received } = createSender();
    const first = hub.subscribe(sender);
    const second = hub.subscribe(sender);

    hub.unsubscribe(first);
    hub.publish(lines);
    expect(received).toHaveLength(1);

    hub.unsubscribe(second);
    hub.publish(lines);
    expect(received).toHaveLength(1);
  });

  it('不同窗口各自投递一次；销毁窗口当场摘除且不影响存活窗口', () => {
    const hub = new TerminalEventHub();
    const a = createSender();
    const b = createSender();
    hub.subscribe(a.sender);
    const bId = hub.subscribe(b.sender);

    hub.publish(lines);
    expect(a.received).toHaveLength(1);
    expect(b.received).toHaveLength(1);

    // b 的窗口销毁后，publish 顺带清理其订阅登记，再退订应是幂等空操作
    b.sender.isDestroyed = () => true;
    hub.publish(lines);
    expect(a.received).toHaveLength(2);
    expect(b.received).toHaveLength(1);
    expect(() => hub.unsubscribe(bId)).not.toThrow();
  });
});
