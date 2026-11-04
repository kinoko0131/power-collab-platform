/**
 * Agent 运行时事件 → 本地链式审计（E2/E4 的交点）。
 *
 * 为什么必须在写入时算链、而不是导出时现算：
 * 与 market/settings 审计同一口径——每条记录落盘即带 prevHash/hash，
 * 导出只做复核；单行被改、插入或删除都会让校验停在第一处断点。
 *
 * 为什么另建一个文件而不是复用市场审计：
 * 一条链对应一个来源，混写会让"哪条链被篡改"失去可指认性；
 * 导出时按 label 分别取源，市场链（E4 已 PASS）不受影响。
 *
 * 字段口径：任务内事件序号写成 `taskSeq`，因为 `seq` 是哈希链自己的全局序号，
 * 两者混用会让 appendChainedJsonl 覆盖事件 seq，链校验与重放同时对不上。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  AGENT_EVENT_TYPES,
  type AgentEvent,
  type AgentEventType,
  type EventSink,
  type EventVisibility,
} from '@aster/agent-runtime';
import { appendChainedJsonl } from './local-audit.js';

export interface AgentAuditSinkOptions {
  /** 审计来源标签，进入导出文件名与校验说明 */
  readonly source?: string;
}

/** 同进程内按文件路径共享任务计数器：多个回合运行时写同一条链也不会撞 seq */
const taskSeqCounters = new Map<string, Map<string, number>>();

function countersFor(filePath: string): Map<string, number> {
  const existing = taskSeqCounters.get(filePath);
  if (existing !== undefined) return existing;
  const seeded = new Map<string, number>();
  // 冷启动续写：从既有链里恢复每个任务的最大 seq，避免重启后从 1 重排
  if (existsSync(filePath)) {
    for (const line of readFileSync(filePath, 'utf8').split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        const taskId = parsed['taskId'];
        const taskSeq = parsed['taskSeq'];
        if (typeof taskId === 'string' && typeof taskSeq === 'number') {
          seeded.set(taskId, Math.max(seeded.get(taskId) ?? 0, taskSeq));
        }
      } catch {
        // 尾行损坏由导出校验负责报出，这里不猜内容
      }
    }
  }
  taskSeqCounters.set(filePath, seeded);
  return seeded;
}

function toEvent(record: Record<string, unknown>): AgentEvent | null {
  const { eventId, taskId, taskSeq, type, payload, visibility, createdAt } = record;
  const knownType =
    typeof type === 'string' && (AGENT_EVENT_TYPES as readonly string[]).includes(type);
  const knownVisibility = visibility === 'ui' || visibility === 'internal';
  if (
    typeof eventId !== 'string' ||
    typeof taskId !== 'string' ||
    typeof taskSeq !== 'number' ||
    typeof createdAt !== 'number' ||
    !knownType ||
    !knownVisibility ||
    payload === null ||
    typeof payload !== 'object'
  ) {
    return null;
  }
  return {
    eventId,
    taskId,
    seq: taskSeq,
    type: type as AgentEventType,
    payload: payload as Record<string, unknown>,
    visibility: visibility as EventVisibility,
    createdAt,
  };
}

/** 只搬运事件本身：不拼接文件正文、令牌、密钥，导出前的密钥字段扫描仍由 local-audit 兜底 */
function recordOf(event: AgentEvent, source: string): Record<string, unknown> {
  return {
    eventId: event.eventId,
    taskId: event.taskId,
    taskSeq: event.seq,
    type: event.type,
    payload: event.payload,
    visibility: event.visibility,
    createdAt: event.createdAt,
    source,
    // 定位用指纹：同一文件在多进程并发写时可被指认，不记录任何绝对路径
    writer: createHash('sha256').update(`${process.pid}`).digest('hex').slice(0, 8),
  };
}

/**
 * 构造落盘的 EventSink。
 * 写入是同步的（与 market 审计同一实现），回合内并发批次靠主进程单写者保证顺序。
 */
export function createAgentAuditEventSink(
  filePath: string,
  options: AgentAuditSinkOptions = {},
): EventSink {
  const source = options.source ?? 'agent';
  const counters = countersFor(filePath);
  return {
    lastSeq(taskId) {
      return counters.get(taskId) ?? 0;
    },
    append(event) {
      counters.set(event.taskId, event.seq);
      appendChainedJsonl(filePath, recordOf(event, source));
    },
    listByTask(taskId, afterSeq = 0) {
      if (!existsSync(filePath)) return [];
      const events: AgentEvent[] = [];
      for (const line of readFileSync(filePath, 'utf8').split('\n')) {
        if (line.trim().length === 0) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (parsed['taskId'] !== taskId) continue;
        const event = toEvent(parsed);
        if (event !== null && event.seq > afterSeq) events.push(event);
      }
      return events;
    },
  };
}

/** 供装配根与测试复位进程内计数器（不影响已落盘的链） */
export function resetAgentAuditCounters(filePath?: string): void {
  if (filePath === undefined) {
    taskSeqCounters.clear();
    return;
  }
  taskSeqCounters.delete(filePath);
}
