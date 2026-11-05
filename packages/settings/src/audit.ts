/**
 * 设置变更审计（spec/31 §2.2）。
 *
 * 审计只记录"谁在何时把哪个字段从什么改成了什么"，
 * 任何疑似凭证字段一律替换为 `[REDACTED]`，API Key 单独用末四位遮罩。
 *
 * 作者：Sam（@sam）
 */
import type { AuditSink, SettingsAuditEvent, SettingsAction } from './types.js';

const SENSITIVE_FIELD =
  /api[_-]?key|secret|password|authorization|cookie|access[_-]?token|refresh[_-]?token/i;

/** 字段值脱敏：敏感字段不保留任何原文；已遮罩的值（••••/REDACTED）保持原样 */
export function redactFieldValue(field: string, value: string): string {
  if (value === '[REDACTED]' || value.startsWith('••••')) return value;
  return SENSITIVE_FIELD.test(field) ? '[REDACTED]' : value;
}

export interface AuditDraft {
  id: string;
  at: number;
  actor: string;
  action: SettingsAction;
  /** 策略级事件可以无端点上下文，见 `SettingsAuditEvent.endpointId` */
  endpointId?: string;
  result: 'ok' | 'rejected';
  changes: Array<{ field: string; from?: string; to?: string }>;
  secretStorageMode: SettingsAuditEvent['secretStorageMode'];
  policyKey?: string;
  policyVersion?: string;
}

export function auditEvent(draft: AuditDraft): SettingsAuditEvent {
  const changes = draft.changes.map((change) => {
    const redacted: { field: string; from?: string; to?: string } = {
      field: change.field,
      to: change.to === undefined ? '' : redactFieldValue(change.field, change.to),
    };
    if (change.from !== undefined) redacted.from = redactFieldValue(change.field, change.from);
    return redacted;
  });
  const event: SettingsAuditEvent = {
    id: draft.id,
    at: draft.at,
    actor: draft.actor,
    action: draft.action,
    result: draft.result,
    changes,
    secretStorageMode: draft.secretStorageMode,
  };
  // exactOptionalPropertyTypes：无值时不写键，避免审计 JSON 出现 null 目标
  if (draft.endpointId !== undefined) event.endpointId = draft.endpointId;
  if (draft.policyKey !== undefined) event.policyKey = draft.policyKey;
  if (draft.policyVersion !== undefined) event.policyVersion = draft.policyVersion;
  return event;
}

export interface MemoryAuditSink extends AuditSink {
  readonly events: SettingsAuditEvent[];
}

/** 内存审计：M3 先落地结构与脱敏；持久化由存储层（M2）接入，见 contract-requests */
export function createMemoryAuditSink(): MemoryAuditSink {
  const events: SettingsAuditEvent[] = [];
  return {
    events,
    append(event: SettingsAuditEvent): void {
      events.push(event);
    },
    list(): SettingsAuditEvent[] {
      return [...events];
    },
  };
}
