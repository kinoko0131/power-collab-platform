/**
 * 事件日志用例：seq 单调、按任务隔离、重启续写、重放一致、损坏检测。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import { EventJournal, createMemoryEventSink } from './journal.js';
import {
  createSqliteEventSink,
  type SqliteConnection,
  type SqliteStatement,
} from './sqlite-sink.js';

type Row = Record<string, string | number>;

/** 最小 SQLite 替身：只实现 sink 使用的三条语句语义，并强制 UNIQUE(task_id, seq) */
function createFakeDb(): { db: SqliteConnection; rows: Row[] } {
  const rows: Row[] = [];
  const statements: Record<string, (params: Row) => readonly Row[]> = {
    SELECT_MAX(params) {
      const matches = rows.filter((row) => row['task_id'] === params['taskId']);
      const last = matches.reduce((max, row) => Math.max(max, Number(row['seq'])), 0);
      return [{ last_seq: matches.length === 0 ? 0 : last }];
    },
    INSERT(params) {
      const duplicated = rows.some(
        (row) =>
          row['task_id'] === params['taskId'] && Number(row['seq']) === Number(params['seq']),
      );
      if (duplicated) {
        throw new Error('UNIQUE constraint failed: task_events.task_id, task_events.seq');
      }
      rows.push({
        event_id: String(params['eventId']),
        task_id: String(params['taskId']),
        seq: Number(params['seq']),
        type: String(params['type']),
        payload: String(params['payload']),
        visibility: String(params['visibility']),
        created_at: Number(params['createdAt']),
      });
      return [];
    },
    SELECT_LIST(params) {
      return rows
        .filter(
          (row) =>
            row['task_id'] === params['taskId'] && Number(row['seq']) > Number(params['afterSeq']),
        )
        .sort((left, right) => Number(left['seq']) - Number(right['seq']));
    },
  };
  const db: SqliteConnection = {
    exec() {
      // DDL 在真实 SQLite 中生效，这里只验证调用发生
    },
    prepare(sql): SqliteStatement {
      const key = sql.includes('MAX(seq)')
        ? 'SELECT_MAX'
        : sql.includes('INSERT INTO')
          ? 'INSERT'
          : sql.includes('SELECT event_id')
            ? 'SELECT_LIST'
            : '';
      const handler = statements[key];
      if (handler === undefined) {
        throw new Error(`unsupported sql: ${sql}`);
      }
      return { run: handler, all: handler };
    },
  };
  return { db, rows };
}

describe('事件日志', () => {
  it('同一任务 seq 从 1 严格递增，任务之间互不影响', () => {
    const journal = new EventJournal(createMemoryEventSink(), () => 1000);
    const first = journal.append({ taskId: 't1', type: 'task.created' });
    const second = journal.append({ taskId: 't1', type: 'plan.ready', payload: { steps: 3 } });
    const other = journal.append({ taskId: 't2', type: 'task.created' });
    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect(other.seq).toBe(1);
    expect(second.payload).toEqual({ steps: 3 });
    expect(first.visibility).toBe('ui');
  });

  it('重启后从持久化 lastSeq 续写，重放顺序一致且支持增量', () => {
    const { db, rows } = createFakeDb();
    const sink = createSqliteEventSink(db);
    const first = new EventJournal(sink, () => 10);
    first.append({ taskId: 't1', type: 'task.created' });
    first.append({ taskId: 't1', type: 'tool.started', visibility: 'internal' });
    // 模拟进程重启：新 journal 从 SQLite 恢复
    const second = new EventJournal(sink, () => 20);
    const resumed = second.append({ taskId: 't1', type: 'tool.result' });
    expect(resumed.seq).toBe(3);
    expect(second.replay('t1').map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(second.replay('t1', 1).map((event) => event.type)).toEqual([
      'tool.started',
      'tool.result',
    ]);
    expect(rows).toHaveLength(3);
  });

  it('第二个写者插入相同 seq 时失败，绝不覆盖已有事件', () => {
    const { db } = createFakeDb();
    const sink = createSqliteEventSink(db);
    const journal = new EventJournal(sink);
    journal.append({ taskId: 't1', type: 'task.created' });
    // 绕过 journal 直接写 seq=1，模拟并发写者
    expect(() =>
      sink.append({
        eventId: 'evt_conflict',
        taskId: 't1',
        seq: 1,
        type: 'task.created',
        payload: {},
        visibility: 'ui',
        createdAt: 1,
      }),
    ).toThrow(AgentRuntimeError);
  });

  it('未知事件类型与重入写被拒绝', () => {
    const base = createMemoryEventSink();
    let reentered = false;
    const holder: { journal?: EventJournal } = {};
    const reentrant = {
      lastSeq: base.lastSeq,
      listByTask: base.listByTask,
      append(event: Parameters<typeof base.append>[0]) {
        if (!reentered) {
          reentered = true;
          holder.journal?.append({ taskId: 't1', type: 'task.created' });
        }
        base.append(event);
      },
    };
    const journal = new EventJournal(reentrant);
    holder.journal = journal;
    expect(() => journal.append({ taskId: 't1', type: 'custom.event' as never })).toThrow(
      AgentRuntimeError,
    );
    expect(() => journal.append({ taskId: 't1', type: 'task.created' })).toThrow(AgentRuntimeError);
    expect(base.listByTask('t1')).toEqual([]);
  });

  it('检测 seq 空洞与存储内容损坏', () => {
    const { db, rows } = createFakeDb();
    const sink = createSqliteEventSink(db);
    const journal = new EventJournal(sink);
    journal.append({ taskId: 't1', type: 'task.created' });
    journal.append({ taskId: 't1', type: 'plan.ready' });
    rows.splice(0, 1);
    expect(() => journal.assertContiguous('t1')).toThrow(AgentRuntimeError);

    const corrupted: Row = {
      event_id: 'e',
      task_id: 't1',
      seq: 1,
      type: 'not.an.event',
      payload: '{}',
      visibility: 'ui',
      created_at: 1,
    };
    rows.splice(0, rows.length, corrupted);
    expect(() => sink.listByTask('t1')).toThrow(AgentRuntimeError);

    rows[0] = { ...corrupted, type: 'task.created', visibility: 'bad' };
    expect(() => sink.listByTask('t1')).toThrow(AgentRuntimeError);

    rows[0] = { ...corrupted, type: 'task.created', visibility: 'ui', payload: '[]' };
    expect(() => sink.listByTask('t1')).toThrow(AgentRuntimeError);

    rows[0] = { ...corrupted, type: 'task.created', visibility: 'ui', payload: 42 };
    expect(() => sink.listByTask('t1')).toThrow(AgentRuntimeError);
  });
});
