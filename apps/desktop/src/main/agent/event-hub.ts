/**
 * Agent M→R 事件中心（K1）。
 *
 * 职责：
 * 1. 为宿主/未来 Agent 运行时生成事件信封（eventId、seq、ts）并按 turnId 维护严格 +1 的序号；
 * 2. 对来自运行时的原始事件做契约校验，坏事件丢弃并记录 ASTER-INTERNAL-EVENT-SCHEMA；
 * 3. 按发送端维护有界队列（背压），text.delta 合并、其余事件溢出丢最旧；
 * 4. renderer 注销订阅或窗口销毁后立即停止推送。
 *
 * 投递粒度是发送端而不是订阅 ID：`webContents.send` 在渲染进程内是广播，
 * 一条消息会命中该进程里所有同名通道监听器，所以同窗口的多个订阅必须共用一条
 * 投递通道（订阅只做引用计数），否则一次事件会被同一消费者收到 N 份。
 *
 * 作者：Sam（@sam）
 */
import {
  AGENT_EVENTS_CHANNEL,
  AgentPushEventSchema,
  createTraceId,
  type AgentEventName,
  type AgentPushEvent,
  type AgentPushEventName,
} from '@aster/contracts';
import type { Logger } from '../lifecycle/logger.js';

/**
 * runtime 运行时事件（spec/12 §6.2）→ M→R 11 类事件的投影表。
 *
 * 硬约束：M→R 只允许契约里已存在的 11 个事件名，因此：
 * - step.completed / step.failed 都投影为 step.finished（用 payload.status 区分停点）；
 * - tool.approval_required 投影为 approval.requested；
 * - diff.proposed / diff.applied / checkpoint.restored 投影为 tool.result；
 * - task.completed → task.settled，turn.ended → turn.done。
 * 运行时事件名本身不直接下发给 renderer，避免发明前端不认识的事件名。
 */
const RUNTIME_TO_PUSH: Partial<Record<AgentEventName, AgentPushEventName>> = {
  'plan.ready': 'plan.proposed',
  'step.started': 'step.started',
  'step.completed': 'step.finished',
  'step.failed': 'step.finished',
  'tool.started': 'tool.call',
  'tool.result': 'tool.result',
  'tool.approval_required': 'approval.requested',
  'diff.proposed': 'tool.result',
  'diff.applied': 'tool.result',
  'checkpoint.restored': 'tool.result',
  'task.completed': 'task.settled',
  'turn.ended': 'turn.done',
};

/**
 * 只暴露发送与存活判断，避免把 Electron WebContents 泄露到事件层。
 * `id` 是 webContents 的稳定标识：每次 IPC 事件给出的 sender 包装对象不保证是同一个
 * JS 引用，只有 id 能稳定判定「同一个窗口」，因此投递去重以 id 为键；
 * 夹具等没有 id 的实现退化为对象身份。
 */
export interface IpcEventSender {
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
  readonly id?: number;
}

export interface AgentEventInput {
  readonly type: AgentPushEventName;
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
  readonly payload: Record<string, unknown>;
}

export interface AgentEventHubOptions {
  readonly now?: () => number;
  readonly logger?: Logger;
  /** 单个订阅的队列上限；超出后合并 text.delta / 丢弃最旧事件 */
  readonly maxQueue?: number;
}

interface SubscriberState {
  /** 最近一次订阅拿到的发送端包装对象，投递时用它；同一窗口的多次订阅共用一条通道 */
  sender: IpcEventSender;
  queue: AgentPushEvent[];
  flushScheduled: boolean;
  dropped: number;
  /**
   * 该发送端上的订阅数。投递粒度是「发送端」而不是「订阅」：
   * `webContents.send` 在渲染进程内是广播，一次发送会命中该进程所有同名监听器，
   * 按订阅投递会让同窗口 N 个订阅互相放大成 N×N 次回调（E2 实测回答气泡正文翻倍）。
   */
  refs: number;
}

/** 发送端稳定键：优先 webContents id，其次对象身份（无 id 的测试夹具/内部实现） */
export type SenderKey = string | IpcEventSender;

export function senderKeyOf(sender: IpcEventSender): SenderKey {
  return typeof sender.id === 'number' ? `wc:${sender.id}` : sender;
}

const DEFAULT_MAX_QUEUE = 256;
const MAX_TEXT_DELTA_CHARS = 32_768;

function mergeTextDelta(target: AgentPushEvent, next: AgentPushEvent): AgentPushEvent {
  const previous = typeof target.payload['text'] === 'string' ? target.payload['text'] : '';
  const incoming = typeof next.payload['text'] === 'string' ? next.payload['text'] : '';
  const merged = `${previous}${incoming}`.slice(0, MAX_TEXT_DELTA_CHARS);
  // seq 取较大值：前端按 seq 排序时仍能确定这是同一段增量流的最后一个序号
  return {
    ...next,
    seq: Math.max(target.seq, next.seq),
    payload: { ...next.payload, text: merged },
  };
}

export class AgentEventHub {
  readonly #now: () => number;
  readonly #logger: Logger | undefined;
  readonly #maxQueue: number;
  readonly #subscribers = new Map<string, SubscriberState>();
  /** 每个发送端一份队列：投递按发送端稳定键去重，订阅只影响引用计数 */
  readonly #bySender = new Map<SenderKey, SubscriberState>();
  readonly #lastSeq = new Map<string, number>();

  constructor(options: AgentEventHubOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#logger = options.logger;
    this.#maxQueue = options.maxQueue ?? DEFAULT_MAX_QUEUE;
  }

  /** 登记一个订阅；同一窗口的多次订阅共用一条投递通道，互不影响取消。 */
  subscribe(sender: IpcEventSender): string {
    const key = senderKeyOf(sender);
    const existing = this.#bySender.get(key);
    const state: SubscriberState = existing ?? {
      sender,
      queue: [],
      flushScheduled: false,
      dropped: 0,
      refs: 0,
    };
    // 每次 IPC 事件的 sender 可能是新的包装对象，投递始终用最新拿到的那个
    if (existing !== undefined) state.sender = sender;
    state.refs += 1;
    this.#bySender.set(key, state);
    const subscriptionId = `sub_${createTraceId()}`;
    this.#subscribers.set(subscriptionId, state);
    return subscriptionId;
  }

  /** 幂等取消；返回是否确实移除了订阅。同一窗口的其它订阅继续接收。 */
  unsubscribe(subscriptionId: string): boolean {
    const state = this.#subscribers.get(subscriptionId);
    if (state === undefined) return false;
    this.#subscribers.delete(subscriptionId);
    state.refs -= 1;
    if (state.refs === 0) {
      this.#bySender.delete(senderKeyOf(state.sender));
      state.queue = [];
    }
    return true;
  }

  /** 是否存在可接收事件的窗口；审批服务据此判断“无应答者立即拒绝”。 */
  hasSubscribers(): boolean {
    for (const state of this.#bySender.values()) {
      if (state.sender.isDestroyed()) {
        this.#retire(state);
        continue;
      }
      return true;
    }
    return false;
  }

  /** 宿主/审批服务主动产生事件：自动分配 eventId、seq（严格 +1）与 ts。 */
  publish(input: AgentEventInput): AgentPushEvent | null {
    const previous = this.#lastSeq.get(input.turnId) ?? 0;
    const event: AgentPushEvent = {
      eventId: createTraceId(),
      type: input.type,
      seq: previous + 1,
      sessionId: input.sessionId,
      turnId: input.turnId,
      traceId: input.traceId,
      ts: this.#now(),
      payload: input.payload,
    };
    return this.#accept(event);
  }

  /**
   * 接收 Agent 运行时的原始事件名，并按 RUNTIME_TO_PUSH 投影为 M→R 信封。
   * 未登记映射的运行时事件直接丢弃（不发明前端不认识的事件名）。
   */
  publishRuntime(
    name: AgentEventName,
    input: Omit<AgentEventInput, 'type'>,
  ): AgentPushEvent | null {
    const type = RUNTIME_TO_PUSH[name];
    if (type === undefined) {
      this.#logger?.warn('agent.event_unmapped', { code: 'ASTER-INTERNAL', reason: name });
      return null;
    }
    return this.publish({ type, ...input });
  }

  /**
   * 接收 Agent 运行时的原始事件（未经本进程编号）。
   * 契约校验 + seq 严格 +1 校验失败即丢弃，避免前端收到乱序/坏结构。
   */
  publishRaw(raw: unknown): AgentPushEvent | null {
    const parsed = AgentPushEventSchema.safeParse(raw);
    if (!parsed.success) {
      this.#logger?.warn('agent.event_dropped', { code: 'ASTER-INTERNAL-EVENT-SCHEMA' });
      return null;
    }
    const expected = (this.#lastSeq.get(parsed.data.turnId) ?? 0) + 1;
    if (parsed.data.seq !== expected) {
      this.#logger?.warn('agent.event_dropped', {
        code: 'ASTER-AGENT-SEQ-INVALID',
        count: parsed.data.seq,
      });
      return null;
    }
    return this.#accept(parsed.data);
  }

  #accept(event: AgentPushEvent): AgentPushEvent | null {
    this.#lastSeq.set(event.turnId, event.seq);
    for (const state of this.#bySender.values()) {
      if (state.sender.isDestroyed()) {
        this.#retire(state);
        continue;
      }
      this.#enqueue(state, event);
    }
    return event;
  }

  /** 窗口销毁：该发送端的投递通道与全部订阅 ID 一起失效。 */
  #retire(state: SubscriberState): void {
    this.#bySender.delete(senderKeyOf(state.sender));
    for (const [subscriptionId, candidate] of this.#subscribers) {
      if (candidate === state) this.#subscribers.delete(subscriptionId);
    }
    state.refs = 0;
    state.queue = [];
  }

  /** 有界队列：text.delta 合并；溢出时优先丢弃最旧的 text.delta，其次丢最旧事件。 */
  #enqueue(state: SubscriberState, event: AgentPushEvent): void {
    if (event.type === 'text.delta') {
      const index = state.queue.findIndex(
        (queued) =>
          queued.type === 'text.delta' &&
          queued.sessionId === event.sessionId &&
          queued.turnId === event.turnId,
      );
      if (index !== -1) {
        const current = state.queue[index];
        if (current !== undefined) {
          state.queue[index] = mergeTextDelta(current, event);
          this.#scheduleFlush(state);
          return;
        }
      }
    }

    if (state.queue.length >= this.#maxQueue) {
      const droppable = state.queue.findIndex((queued) => queued.type === 'text.delta');
      state.queue.splice(droppable === -1 ? 0 : droppable, 1);
      state.dropped += 1;
      this.#logger?.warn('agent.event_backpressure', {
        code: 'ASTER-INTERNAL',
        count: state.dropped,
      });
    }
    state.queue.push(event);
    this.#scheduleFlush(state);
  }

  #scheduleFlush(state: SubscriberState): void {
    if (state.flushScheduled) return;
    state.flushScheduled = true;
    queueMicrotask(() => {
      this.#flush(state);
    });
  }

  #flush(state: SubscriberState): void {
    state.flushScheduled = false;
    if (state.sender.isDestroyed()) {
      this.#retire(state);
      return;
    }
    while (state.queue.length > 0) {
      const event = state.queue.shift();
      if (event === undefined) return;
      try {
        state.sender.send(AGENT_EVENTS_CHANNEL, event);
      } catch {
        // 发送失败（窗口正在销毁）不重试，直接清空避免堆积
        state.queue = [];
        this.#logger?.warn('agent.event_send_failed', { code: 'ASTER-INTERNAL' });
        return;
      }
    }
  }
}
