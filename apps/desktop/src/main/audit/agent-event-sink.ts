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

const ID_METADATA = new Set(['planId', 'batchId', 'callId', 'stepId', 'diffId', 'checkpointId']);
const HASH_METADATA = new Set(['sha256', 'baselineSha256', 'afterSha256']);
const NUMBER_METADATA = new Set([
  'callCount',
  'durationMs',
  'ok',
  'error',
  'denied',
  'timeout',
  'cancelled',
  'not_executed',
  'unknown_outcome',
  'added',
  'removed',
  'bytes',
  'startLine',
  'endLine',
  'totalLines',
  'totalBytes',
  'windowBytes',
  'nextOffsetLines',
]);
const BOOLEAN_METADATA = new Set(['applied', 'created', 'truncated', 'windowTruncated']);
const ENUM_METADATA: Readonly<Record<string, RegExp>> = {
  tool: /^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/u,
  code: /^ASTER-[A-Z0-9-]+$/u,
  reason: /^(?:approval_service_unavailable|checkpoint_required|checkpoint_not_found)$/u,
  risk: /^R[0-3]$/u,
  status: /^(?:ok|error|denied|timeout|cancelled|not_executed|unknown_outcome)$/u,
  coverage: /^(?:complete|partial)$/u,
  limitReason: /^line_exceeds_window_budget$/u,
};

function metadataPattern(key: string): RegExp | undefined {
  if (ID_METADATA.has(key)) return /^[A-Za-z0-9_-]{1,160}$/u;
  if (HASH_METADATA.has(key)) return /^[a-f0-9]{64}$/u;
  // 未知字段不得沿原型链取到函数，否则过滤过程本身会中断审计写入。
  return Object.hasOwn(ENUM_METADATA, key) ? ENUM_METADATA[key] : undefined;
}

function auditMetadata(payload: AgentEvent['payload']): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  // 工具结果的短正文同样敏感，长度上限不能充当安全边界；只持久化明确的关联与完整性元数据。
  // 路径、自由文本与未知字段一律不入链，事件信封和任务序号保持不变，保证重放与冷启动续写。
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string' && metadataPattern(key)?.test(value) === true)
      picked[key] = value;
    if (
      typeof value === 'number' &&
      NUMBER_METADATA.has(key) &&
      Number.isFinite(value) &&
      value >= 0
    )
      picked[key] = value;
    if (typeof value === 'boolean' && BOOLEAN_METADATA.has(key)) picked[key] = value;
  }
  return picked;
}

/** 持久审计只记录安全元数据；业务事件仍由原 EventJournal 返回，不改模型回灌和界面语义。 */
function recordOf(event: AgentEvent, source: string): Record<string, unknown> {
  return {
    eventId: event.eventId,
    taskId: event.taskId,
    taskSeq: event.seq,
    type: event.type,
    payload: auditMetadata(event.payload),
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
      appendChainedJsonl(filePath, recordOf(event, source));
      // 只有持久化成功才能推进序号，失败时内存状态必须仍与磁盘一致。
      counters.set(event.taskId, event.seq);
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
