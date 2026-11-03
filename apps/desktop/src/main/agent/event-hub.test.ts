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
});
