/**
 * 用量记录：Provider 计量缺失时按估算降级（spec/14 §5.6、spec/15 usage_records）。
 *
 * 记录字段与 `usage_records` 对齐；持久化由存储层（M2）接管，本模块只负责构造与去重判定。
 *
 * 作者：Sam（@sam）
 */
import type { UsageRecord } from './types.js';

export interface UsageDraft {
  requestId: string;
  endpointId: string;
  provider: string;
  model: string;
  traceId: string;
  sessionId: string;
  purpose: string;
  startedAt: number;
  latencyMs: number;
  attempt: number;
  status: UsageRecord['status'];
  /** 显式指定计量来源；缺省时按是否拿到 Provider usage 推断 */
  source?: UsageRecord['source'];
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  firstTokenMs?: number;
  httpStatus?: number;
  errorCode?: string;
}

export function buildUsageRecord(draft: UsageDraft): UsageRecord {
  const hasProviderUsage = draft.inputTokens !== undefined && draft.outputTokens !== undefined;
  const inputTokens = draft.inputTokens ?? 0;
  const outputTokens = draft.outputTokens ?? 0;
  const record: UsageRecord = {
    requestId: draft.requestId,
    endpointId: draft.endpointId,
    provider: draft.provider,
    model: draft.model,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    source: draft.source ?? (hasProviderUsage ? 'provider' : 'estimated'),
    status: draft.status,
    startedAt: draft.startedAt,
    latencyMs: draft.latencyMs,
    attempt: draft.attempt,
    traceId: draft.traceId,
    sessionId: draft.sessionId,
    purpose: draft.purpose,
  };
  if (draft.cachedTokens !== undefined) record.cachedTokens = draft.cachedTokens;
  if (draft.firstTokenMs !== undefined) record.firstTokenMs = draft.firstTokenMs;
  if (draft.httpStatus !== undefined) record.httpStatus = draft.httpStatus;
  if (draft.errorCode !== undefined) record.errorCode = draft.errorCode;
  return record;
}
