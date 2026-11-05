/**
 * Agent 事件中心用例（K1）：契约校验、seq 单调、背压、退订停止推送。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AGENT_EVENTS_CHANNEL, AgentPushEventSchema, createTraceId } from '@aster/contracts';
import type { Logger } from '../lifecycle/logger.js';
import { AgentEventHub, type AgentEventInput, type IpcEventSender } from './event-hub.js';

const FIXED_NOW = 1_700_000_000_000;

function createLogger(): { logger: Logger; warns: string[] } {
  const warns: string[] = [];
  const logger: Logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (event) => {
      warns.push(event);
    },
    error: () => undefined,
  };
  return { logger, warns };
}

function createSender(overrides: Partial<IpcEventSender> = {}): {
  sender: IpcEventSender;
  received: Array<{ channel: string; payload: unknown }>;
} {
  const received: Array<{ channel: string; payload: unknown }> = [];
  const sender: IpcEventSender = {
    send: (channel, payload) => {
      received.push({ channel, payload });
    },
    isDestroyed: () => false,
    ...overrides,
  };
  return { sender, received };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function event(type: AgentEventInput['type'], turnId = 'turn-1'): AgentEventInput {
  return {
    type,
    sessionId: 's-1',
    turnId,
    traceId: createTraceId(),
    payload: {},
  };
}

describe('AgentEventHub', () => {
  it('订阅后按 AGENT_EVENTS_CHANNEL 推送契约合法的信封', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender, received } = createSender();
    hub.subscribe(sender);

    const published = hub.publish(event('step.started'));
    await flush();

    expect(published).not.toBeNull();
    expect(received).toHaveLength(1);
    expect(received[0]?.channel).toBe(AGENT_EVENTS_CHANNEL);
    const payload = received[0]?.payload;
    expect(AgentPushEventSchema.safeParse(payload).success).toBe(true);
    expect(payload).toMatchObject({
      type: 'step.started',
      seq: 1,
      sessionId: 's-1',
      turnId: 'turn-1',
      ts: FIXED_NOW,
    });
  });

  it('同一 turn 的 seq 严格 +1，跨 turn 独立编号', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender, received } = createSender();
    hub.subscribe(sender);

    hub.publish(event('plan.proposed'));
    hub.publish(event('tool.call'));
    hub.publish(event('turn.done', 'turn-2'));
    await flush();

    expect(received.map((item) => (item.payload as { seq: number }).seq)).toEqual([1, 2, 1]);
  });

  it('publishRaw 拒绝非法结构与非连续 seq，并记录错误码', async () => {
    const { logger, warns } = createLogger();
    const hub = new AgentEventHub({ now: () => FIXED_NOW, logger });
    const { sender, received } = createSender();
    hub.subscribe(sender);

    expect(hub.publishRaw({ type: 'step.started' })).toBeNull();
    expect(warns).toContain('agent.event_dropped');

    const valid = hub.publish(event('step.started'));
    expect(valid?.seq).toBe(1);
    // 跳号：期望 2，实际 5
    expect(
      hub.publishRaw({
        ...(valid as object),
        eventId: createTraceId(),
        seq: 5,
        payload: {},
      }),
    ).toBeNull();
    await flush();
    expect(received).toHaveLength(1);
  });

  it('退订后 main 侧不再推送（renderer 断开订阅）', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender, received } = createSender();
    const subscriptionId = hub.subscribe(sender);
    hub.publish(event('step.started'));
    await flush();
    expect(received).toHaveLength(1);

    expect(hub.unsubscribe(subscriptionId)).toBe(true);
    hub.publish(event('step.finished'));
    await flush();
    expect(received).toHaveLength(1);
    // 幂等
    expect(hub.unsubscribe(subscriptionId)).toBe(false);
  });

  it('窗口销毁后自动清理订阅，hasSubscribers 为 false', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender } = createSender({ isDestroyed: () => true });
    hub.subscribe(sender);
    expect(hub.hasSubscribers()).toBe(false);
  });

  it('背压：队列超限丢弃最旧事件并记录 ASTER-INTERNAL', async () => {
    const { logger, warns } = createLogger();
    const hub = new AgentEventHub({ now: () => FIXED_NOW, logger, maxQueue: 2 });
    const { sender, received } = createSender();
    hub.subscribe(sender);

    hub.publish(event('plan.proposed'));
    hub.publish(event('step.started'));
    hub.publish(event('tool.call'));
    await flush();

    expect(received).toHaveLength(2);
    expect((received[0]?.payload as { type: string }).type).toBe('step.started');
    expect((received[1]?.payload as { type: string }).type).toBe('tool.call');
    expect(warns).toContain('agent.event_backpressure');
  });

  it('text.delta 在同一 turn 内合并，避免逐字风暴', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW, maxQueue: 2 });
    const { sender, received } = createSender();
    hub.subscribe(sender);

    hub.publish({ ...event('text.delta'), payload: { text: '你' } });
    hub.publish({ ...event('text.delta'), payload: { text: '好' } });
    await flush();

    expect(received).toHaveLength(1);
    const payload = received[0]?.payload as { payload: { text: string }; seq: number };
    expect(payload.payload.text).toBe('你好');
    // 合并后保留较新的 seq，便于前端排序去重
    expect(payload.seq).toBe(2);
  });

  /**
   * E2 生产态取证 D-1/D-2 的回归用例。
   * `webContents.send` 是进程内广播：一次发送会命中该进程里所有 `ipcRenderer.on` 监听器。
   * 因此按「订阅」投递会让同窗口的 N 个订阅产生 N×N 次回调（实测 2 订阅 → 每个消费者收到 2 份，
   * 回答气泡正文翻倍、终止态重复渲染出两行「已停止」）。投递粒度必须是「发送端」，订阅只做引用计数。
   */
  it('同窗口的两次订阅只投递一份（IPC 进程内广播，按订阅投递即重复）', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender, received } = createSender();
    hub.subscribe(sender);
    hub.subscribe(sender);

    hub.publish(event('turn.done'));
    await flush();

    expect(received).toHaveLength(1);
  });

  /**
   * E2 生产态实测证据：主进程每次 IPC 事件拿到的 `event.sender` 是新的包装对象，
   * 只用对象身份去重会在真实窗口里失效（88 次投递 / 44 个唯一 eventId）。
   * 因此投递键必须取 webContents id，而不是包装对象引用。
   */
  it('同一 webContents id 的两个 sender 包装对象仍只投递一份', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const a = createSender();
    const b = createSender();
    hub.subscribe({ ...a.sender, id: 7 });
    hub.subscribe({ ...b.sender, id: 7 });

    hub.publish(event('turn.done'));
    await flush();

    // 后一次订阅的包装对象承接投递，因此总投递数仍为 1
    expect(a.received.length + b.received.length).toBe(1);
  });

  it('不同 webContents id 各自投递一份', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const a = createSender();
    const b = createSender();
    hub.subscribe({ ...a.sender, id: 1 });
    hub.subscribe({ ...b.sender, id: 2 });

    hub.publish(event('plan.proposed'));
    await flush();

    expect(a.received).toHaveLength(1);
    expect(b.received).toHaveLength(1);
  });

  it('同窗口两次订阅下 text.delta 合并成一条正文，不出现翻倍文本', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender, received } = createSender();
    hub.subscribe(sender);
    hub.subscribe(sender);

    hub.publish({ ...event('text.delta'), payload: { text: '你' } });
    hub.publish({ ...event('text.delta'), payload: { text: '好' } });
    await flush();

    expect(received).toHaveLength(1);
    const payload = received[0]?.payload as { payload: { text: string } };
    expect(payload.payload.text).toBe('你好');
  });

  it('发送端引用计数：退订其一仍继续投递，全部退订才停止', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const { sender, received } = createSender();
    const first = hub.subscribe(sender);
    const second = hub.subscribe(sender);

    hub.unsubscribe(first);
    hub.publish(event('step.started'));
    await flush();
    expect(received).toHaveLength(1);
    expect(hub.hasSubscribers()).toBe(true);

    hub.unsubscribe(second);
    hub.publish(event('step.finished'));
    await flush();
    expect(received).toHaveLength(1);
    expect(hub.hasSubscribers()).toBe(false);
  });

  it('不同窗口各自投递一次，互不吞并', async () => {
    const hub = new AgentEventHub({ now: () => FIXED_NOW });
    const a = createSender();
    const b = createSender();
    hub.subscribe(a.sender);
    hub.subscribe(b.sender);
    hub.subscribe(b.sender);

    hub.publish(event('plan.proposed'));
    await flush();

    expect(a.received).toHaveLength(1);
    expect(b.received).toHaveLength(1);
  });
});
