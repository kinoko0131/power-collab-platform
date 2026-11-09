/**
 * 用量记录：Provider 计量缺失时按估算降级（spec/14 §5.6、spec/15 usage_records）。
 *
 * 记录字段与 `usage_records` 对齐；持久化由存储层（M2）接管，本模块只负责构造与去重判定。
 *
 * 作者：Sam（@sam）
 */
import type { EndpointConfig, ProviderRequestPort, UsageRecord } from './types.js';

/**
 * 实际发出模型的唯一真相来源：适配器解析覆盖优先级（项目覆盖 > 端点默认 > 全局）后写进
 * 请求体的 `model`。用量记录必须复用该值而非端点声明值，否则会出现「请求按 A 发、记录按 B 写」
 * 的计量/成本/合规归因错误（F-MDL-05、spec/45「每次请求记录实际使用的模型」）。
 * 绝不采用上游响应体回带的模型名：上游可能谎报名称，审计与分摊只能以本端真正发出的请求体为准；
 * 若日后需核对上游声明，另做诊断告警，不覆盖本字段。
 * 请求体缺失合法模型名时回落端点默认（最低优先级），保证记录仍为可判定字符串。
 */
export function resolveSentModel(request: ProviderRequestPort, endpoint: EndpointConfig): string {
  const bodyModel = request.body['model'];
  return typeof bodyModel === 'string' && bodyModel.trim() !== '' ? bodyModel : endpoint.model;
}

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
