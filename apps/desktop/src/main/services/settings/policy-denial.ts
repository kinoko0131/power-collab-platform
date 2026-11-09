/**
 * 策略拒绝 → 契约错误：只在装配/IPC 边界做一次归一化。
 *
 * 为什么不新增契约错误码：`SETTINGS-POLICY-*` 与其余 `SETTINGS-*` 同属「设置页内联提示码」，
 * 既有登记（`packages/model-provider/test/contract-alignment.test.ts` F-SET-06 段）已写明
 * 「由装配适配层归一化到 `ASTER-SETTINGS-INVALID` 的 `details.reason`，不进契约闭集」。
 * 契约闭集扩容要走 spec/15 账本与契约冻结流程，不在本次写路径接线范围内。
 *
 * 为什么不把中文文案塞进 renderer：AGENTS.md §4.9。渲染侧只拿到稳定的 `code` +
 * `details.reason`，展示文案由设置页的 `explainError`（`packages/settings/src/view-model.ts`）
 * 按 reason 取，避免同一句提示在两处硬编码。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, type AppError } from '@aster/contracts';
import { PolicyDeniedError } from '@aster/settings';

/** 细节错误码 → details.reason；未知前缀一律按不可判定处理（fail-closed），绝不静默改码 */
const DENIAL_REASON: Readonly<Record<string, string>> = Object.freeze({
  'SETTINGS-POLICY-LOCKED': 'policy-locked',
  'SETTINGS-POLICY-CUSTOM-DISABLED': 'policy-custom-disabled',
  'SETTINGS-POLICY-HOST-NOT-ALLOWED': 'policy-host-not-allowed',
  'SETTINGS-POLICY-UNCOMPARABLE': 'policy-uncomparable',
  'SETTINGS-POLICY-UNSATISFIABLE': 'policy-unsatisfiable',
});

export function isPolicyDenied(error: unknown): error is PolicyDeniedError {
  return error instanceof PolicyDeniedError;
}

/**
 * `exactOptionalPropertyTypes`：锁引用可能为 null（未装载文档时），
 * 因此没有锁就不写这两个键，details 里不出现 undefined 值。
 */
export function toPolicyAppError(error: PolicyDeniedError, traceId: string): AppError {
  const reason = DENIAL_REASON[error.code] ?? 'policy-uncomparable';
  const details: Record<string, string | number | boolean> = {
    reason,
    policyCode: error.code,
  };
  if (error.lock !== null) {
    details['policyKey'] = error.lock.key;
    details['policyVersion'] = error.lock.policyVersion;
    details['policyStale'] = error.lock.stale;
  }
  return createAppError('ASTER-SETTINGS-INVALID', traceId, details);
}
