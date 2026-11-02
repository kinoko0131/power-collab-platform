/**
 * SQLite 事件 sink（spec/15 `task_events`、spec/12 §9.3）。
 *
 * 不直接依赖 better-sqlite3：只要求注入一个最小连接（exec + prepare），
 * 由主进程把真实连接传进来，既保证「单写者」也避免运行时包直接碰数据库。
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
import type { EventSink } from './journal.js';

export const TASK_EVENTS_DDL = `
CREATE TABLE IF NOT EXISTS task_events (
  event_id    TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  type        TEXT NOT NULL,
  payload     TEXT NOT NULL,
  visibility  TEXT NOT NULL CHECK (visibility IN ('ui', 'internal')),
  created_at  INTEGER NOT NULL,
  UNIQUE (task_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_task_events_task_seq ON task_events (task_id, seq);
`;

export interface SqliteStatement {
  run(params: Readonly<Record<string, string | number>>): unknown;
  all(params: Readonly<Record<string, string | number>>): readonly Record<string, unknown>[];
}

export interface SqliteConnection {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const LAST_SEQ_SQL = 'SELECT MAX(seq) AS last_seq FROM task_events WHERE task_id = @taskId';
const INSERT_SQL = `INSERT INTO task_events (event_id, task_id, seq, type, payload, visibility, created_at)
VALUES (@eventId, @taskId, @seq, @type, @payload, @visibility, @createdAt)`;
const LIST_SQL = `SELECT event_id, task_id, seq, type, payload, visibility, created_at
FROM task_events WHERE task_id = @taskId AND seq > @afterSeq ORDER BY seq ASC`;

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'payload_not_text' });
  }
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'payload_not_object' });
  }
  return parsed as Record<string, unknown>;
}

function toEvent(row: Record<string, unknown>): AgentEvent {
  const type = String(row['type']);
  if (!(AGENT_EVENT_TYPES as readonly string[]).includes(type)) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'stored_unknown_event_type', type });
  }
  const visibility = String(row['visibility']);
  if (visibility !== 'ui' && visibility !== 'internal') {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'stored_visibility_invalid',
      visibility,
    });
  }
  return {
    eventId: String(row['event_id']),
    taskId: String(row['task_id']),
    seq: Number(row['seq']),
    type: type as AgentEventType,
    payload: parsePayload(row['payload']),
    visibility: visibility as EventVisibility,
    createdAt: Number(row['created_at']),
  };
}

/** 建表并返回 sink；重复调用安全（IF NOT EXISTS） */
export function createSqliteEventSink(db: SqliteConnection): EventSink {
  db.exec(TASK_EVENTS_DDL);
  return {
    lastSeq(taskId) {
      const rows = db.prepare(LAST_SEQ_SQL).all({ taskId });
      const value = rows[0]?.['last_seq'];
      return value === null || value === undefined ? 0 : Number(value);
    },
    append(event) {
      try {
        db.prepare(INSERT_SQL).run({
          eventId: event.eventId,
          taskId: event.taskId,
          seq: event.seq,
          type: event.type,
          payload: JSON.stringify(event.payload),
          visibility: event.visibility,
          createdAt: event.createdAt,
        });
      } catch (error) {
        // UNIQUE(task_id, seq) 冲突意味着存在第二个写者或重放错位，必须立刻失败
        const message = error instanceof Error ? error.message : 'unknown';
        throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'event_insert_failed', message });
      }
    },
    listByTask(taskId, afterSeq = 0) {
      return db.prepare(LIST_SQL).all({ taskId, afterSeq }).map(toEvent);
    },
  };
}
