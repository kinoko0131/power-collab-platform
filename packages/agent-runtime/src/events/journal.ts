/**
 * 事件日志（spec/12 §6、spec/15 task_events、spec/12 §9.3 单写者）。
 *
 * 约定：
 * - 一个 task 一条流，seq 严格 +1；崩溃后由 lastSeq 续写，绝不重排。
 * - 写入是同步的（SQLite 单写者）；并发调用靠 reentrancy 哨兵识别，不做异步重试。
 * - UI 投影只读 replay 结果，不允许在运行时侧维护第二份状态。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import {
  AGENT_EVENT_TYPES,
  type AgentEvent,
  type AgentEventType,
  type EventVisibility,
} from './types.js';

export interface EventSink {
  lastSeq(taskId: string): number;
  /** 必须拒绝重复 seq（UNIQUE(task_id, seq)），由 SQLite sink 保证 */
  append(event: AgentEvent): void;
  listByTask(taskId: string, afterSeq?: number): readonly AgentEvent[];
}

export interface AppendEventInput {
  readonly taskId: string;
  readonly type: AgentEventType;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly visibility?: EventVisibility;
}

let eventCounter = 0;

/** 事件 ID 只需进程内唯一；持久化排序依赖 (task_id, seq) */
function nextEventId(now: number): string {
  eventCounter = (eventCounter + 1) % 100000;
  return `evt_${now.toString(36)}_${eventCounter.toString(36).padStart(5, '0')}`;
}

export class EventJournal {
  private readonly sink: EventSink;
  private readonly now: () => number;
  private writing = false;

  constructor(sink: EventSink, now: () => number = () => Date.now()) {
    this.sink = sink;
    this.now = now;
  }

  /** 追加一条事件并返回落库后的完整信封 */
  append(input: AppendEventInput): AgentEvent {
    if (this.writing) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'journal_reentrant_write' });
    }
    if (!(AGENT_EVENT_TYPES as readonly string[]).includes(input.type)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'unknown_event_type',
        type: input.type,
      });
    }
    this.writing = true;
    try {
      const createdAt = this.now();
      const seq = this.sink.lastSeq(input.taskId) + 1;
      const event: AgentEvent = {
        eventId: nextEventId(createdAt),
        taskId: input.taskId,
        seq,
        type: input.type,
        payload: input.payload ?? {},
        visibility: input.visibility ?? 'ui',
        createdAt,
      };
      this.sink.append(event);
      return event;
    } finally {
      this.writing = false;
    }
  }

  /** 重放：UI/恢复流程只依赖该结果，afterSeq 用于增量投影 */
  replay(taskId: string, afterSeq = 0): readonly AgentEvent[] {
    return this.sink.listByTask(taskId, afterSeq);
  }

  /** 校验流连续（崩溃恢复前调用；发现空洞即拒绝继续） */
  assertContiguous(taskId: string): void {
    const events = this.sink.listByTask(taskId, 0);
    let expected = 1;
    for (const event of events) {
      if (event.seq !== expected) {
        throw new AgentRuntimeError('ASTER-INTERNAL', {
          reason: 'seq_gap',
          taskId,
          expected,
          actual: event.seq,
        });
      }
      expected += 1;
    }
  }
}

/** 内存 sink：仅用于测试与离线演示，生产必须用 SQLite sink */
export function createMemoryEventSink(): EventSink {
  const rows = new Map<string, AgentEvent[]>();
  return {
    lastSeq(taskId) {
      const list = rows.get(taskId);
      return list === undefined || list.length === 0 ? 0 : (list[list.length - 1]?.seq ?? 0);
    },
    append(event) {
      const list = rows.get(event.taskId) ?? [];
      if (event.seq !== (list[list.length - 1]?.seq ?? 0) + 1) {
        throw new Error('seq not contiguous');
      }
      list.push(event);
      rows.set(event.taskId, list);
    },
    listByTask(taskId, afterSeq = 0) {
      return (rows.get(taskId) ?? []).filter((event) => event.seq > afterSeq);
    },
  };
}
