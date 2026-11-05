/**
 * 模型端点写入面的策略守卫：把 `EnterprisePolicyEngine` 的裁决翻译成 store 能执行的结论。
 *
 * 为什么单独成文件：`store.ts` 只管"校验 → 写密钥 → 审计"，
 * 策略语义（锁、上界、白名单）一旦混进去，两条关注点都会失控增长且难以逐个证伪。
 *
 * 返回失败描述而不是直接抛错：拒绝必须同时落审计，抛错会让调用方拿不到"该记哪条记录"的信息。
 *
 * fail-closed 落地：`resolve` 的任何非 `local` 结果（`denied` / `policy` / `unresolved`）
 * 都不允许"照原样写入"——要么按企业值改写，要么拒绝，没有第三条路。
 *
 * 作者：Sam（@sam）
 */
import { endpointLockKey } from './policy-catalog.js';
import type {
  EnterprisePolicyEngine,
  LockedSettingResolution,
  PolicyLock,
} from './policy-engine.js';
import type { ModelSettingsInput } from './types.js';

export interface PolicyFailure {
  readonly code: string;
  readonly message: string;
  readonly lock: PolicyLock | null;
}

export interface PolicyValueChange {
  readonly field: string;
  readonly from: string;
  readonly to: string;
  readonly policyKey: string;
}

export type PolicyMergeOutcome =
  | { readonly ok: true; readonly value: ModelSettingsInput; readonly changes: PolicyValueChange[] }
  | { readonly ok: false; readonly failure: PolicyFailure };

type CeilingOutcome =
  | { readonly status: 'unchanged'; readonly value: ModelSettingsInput }
  | {
      readonly status: 'merged';
      readonly value: ModelSettingsInput;
      readonly change: PolicyValueChange;
    }
  | { readonly status: 'failure'; readonly failure: PolicyFailure };

/** 策略拒绝的三种形态各自的错误码：锁定 / 不可判定；`policy` 形态由调用方按语义单独处理 */
function refusalOf(outcome: LockedSettingResolution, fallback: string): PolicyFailure {
  if (outcome.status === 'unresolved') {
    return {
      code: 'SETTINGS-POLICY-UNCOMPARABLE',
      message: outcome.reason ?? fallback,
      lock: outcome.lock,
    };
  }
  return { code: 'SETTINGS-POLICY-LOCKED', message: fallback, lock: outcome.lock };
}

function hostOf(baseUrl: string): string {
  // baseUrl 已由 validateModelSettings 归一化；解析失败返回空串，交给白名单判拒（不放行）
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return '';
  }
}

/**
 * 身份级检查：端点是否被整体锁定、以及"新建"是否被允许。
 * 必须在 `validateModelSettings` 之前调用——锁定与载荷是否合法无关。
 */
export function guardEndpointIdentity(
  policy: EnterprisePolicyEngine,
  endpointId: string,
  isNew: boolean,
): PolicyFailure | null {
  const endpointLock = policy.lockFor(endpointLockKey(endpointId));
  if (endpointLock !== null) {
    return {
      code: 'SETTINGS-POLICY-LOCKED',
      message: `「${endpointLock.label}」由组织策略锁定，本地不可修改`,
      lock: endpointLock,
    };
  }
  if (!isNew) return null;
  const allowCustom = policy.resolve('model.endpoint.allowCustom', true);
  if (allowCustom.status === 'local') return null;
  // 企业值更严格 ⇒ 生效值为 false ⇒ 不允许新建（不是"锁"，是"取更严格值"的结果）
  if (allowCustom.status === 'policy') {
    return {
      code: 'SETTINGS-POLICY-CUSTOM-DISABLED',
      message: '组织策略不允许本地新增模型端点',
      lock: allowCustom.lock,
    };
  }
  return refusalOf(allowCustom, '组织策略禁止本地新增模型端点');
}

/** 上界型键：企业值更小则改写，本地值更小则保留，锁定/不可判定则拒绝 */
function applyCeiling(
  policy: EnterprisePolicyEngine,
  key: string,
  field: 'contextWindowLimit' | 'maxOutputTokens',
  value: ModelSettingsInput,
): CeilingOutcome {
  const current = value[field];
  if (current === undefined) return { status: 'unchanged', value };
  const outcome = policy.resolve(key, current);
  if (outcome.status === 'local') return { status: 'unchanged', value };
  if (outcome.status === 'policy') {
    // 比较器 `min` 保证企业值一定是 number；非 number 属于引擎误用，按不可判定拒绝
    if (typeof outcome.value !== 'number') {
      return {
        status: 'failure',
        failure: {
          code: 'SETTINGS-POLICY-UNCOMPARABLE',
          message: `${key} 的企业值不是数值，无法套用上限`,
          lock: outcome.lock,
        },
      };
    }
    return {
      status: 'merged',
      value: { ...value, [field]: outcome.value },
      change: {
        field,
        from: String(current),
        to: String(outcome.value),
        policyKey: key,
      },
    };
  }
  return { status: 'failure', failure: refusalOf(outcome, `${key} 由组织策略锁定`) };
}

/**
 * 取值合并：主机白名单 + 两个数值上界，最后按需重跑一次校验。
 *
 * 为什么要重跑：企业上界把 context 从 131072 压到 32768 时，
 * 本地已有的 `maxOutputTokens` 可能违反"不超过 context 一半"的自洽约束。
 * 这种"策略与本地值合不出合法配置"的情形必须拒绝写入（fail-closed），
 * 而不是悄悄留下一条不自洽的记录。
 */
export function mergePolicyValues(
  policy: EnterprisePolicyEngine,
  value: ModelSettingsInput,
  revalidate: (input: ModelSettingsInput) => boolean,
): PolicyMergeOutcome {
  const hostOutcome = policy.resolve('model.endpoint.allowedHosts', [hostOf(value.baseUrl)]);
  if (hostOutcome.status !== 'local') {
    return {
      ok: false,
      failure: {
        code: 'SETTINGS-POLICY-HOST-NOT-ALLOWED',
        message: '端点主机不在组织策略允许的白名单内',
        lock: hostOutcome.lock,
      },
    };
  }
  const context = applyCeiling(policy, 'model.contextWindowLimit.max', 'contextWindowLimit', value);
  if (context.status === 'failure') return { ok: false, failure: context.failure };
  const output = applyCeiling(
    policy,
    'model.maxOutputTokens.max',
    'maxOutputTokens',
    context.value,
  );
  if (output.status === 'failure') return { ok: false, failure: output.failure };

  const changes: PolicyValueChange[] = [];
  if (context.status === 'merged') changes.push(context.change);
  if (output.status === 'merged') changes.push(output.change);

  if (changes.length > 0 && !revalidate(output.value)) {
    return {
      ok: false,
      failure: {
        code: 'SETTINGS-POLICY-UNSATISFIABLE',
        message: '企业策略值与本地配置合不出自洽的端点配置，已拒绝写入',
        lock: null,
      },
    };
  }
  return { ok: true, value: output.value, changes };
}
