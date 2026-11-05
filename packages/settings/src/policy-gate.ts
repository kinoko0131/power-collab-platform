/**
 * 企业策略守卫（装配层入口）：把 `EnterprisePolicyEngine` 的裁决打包成
 * 「拒绝 + 审计 + 带锁引用」的一次调用，供应用侧真实写路径接入（spec/34 F-SET-06）。
 *
 * 为什么需要这一层，而不是让装配层直接调 `lockFor`/`resolve`：
 * 1. `guardEndpointIdentity` / `mergePolicyValues` 刻意**不出包入口**（见 index.ts 注释），
 *    否则每个调用点都能"自己判断完再写盘"，判据一的 100% 拒绝就退化成一堆散装 if。
 * 2. 拒绝必须同时留下审计（`policy.lock.denied`）。把两件事拆给调用点，
 *    漏掉任何一件都是"看着拒了、其实查无此事"。
 * 3. 桌面端有两条独立写路径（`settings.set` 与 `model.save/remove`），
 *    守卫是它们唯一的策略语义来源，避免两条路径各写一套判断而口径漂移。
 *
 * fail-closed 的三条落地（与 `store.ts` 同一姿态）：
 * - 引擎被运行期拆坏（`lockFor`/`resolve` 不再是函数）⇒ `SETTINGS-POLICY-UNCOMPARABLE` 拒绝；
 * - 注入了引擎却没有生效文档（`active === false`）⇒ 同样拒绝：
 *   "下发通道存在但策略没装上"不等于"本台机器不受治理"，否则坏一次下发就永久解锁；
 * - 裁决返回任何非 `local` 结果都不允许原样落盘（拒，或按企业值改写后落）。
 *
 * 「未注入守卫」与「注入但不可用」是两件事：前者是无后台的单机部署（spec/53 §9 明确 V1 不做
 * 组织级锁定），由装配层显式不传；后者一律拒。装配层不得用"传一个空引擎"来表达"不受治理"。
 *
 * 作者：Sam（@sam）
 */
import { auditEvent } from './audit.js';
import { SettingsError } from './errors.js';
import { guardEndpointIdentity, mergePolicyValues } from './policy-guard.js';
import type { PolicyFailure, PolicyValueChange } from './policy-guard.js';
import type { EnterprisePolicyEngine, PolicyLock } from './policy-engine.js';
import { validateModelSettings } from './validation.js';
import type { AuditSink, ModelSettingsInput, SecretStorageMode } from './types.js';

/** 策略拒绝：除错误码外必须携带锁引用，装配层据此填 `details.policyKey/policyVersion` */
export class PolicyDeniedError extends SettingsError {
  readonly lock: PolicyLock | null;

  constructor(failure: PolicyFailure) {
    super(failure.code, failure.message);
    this.name = 'PolicyDeniedError';
    this.lock = failure.lock;
  }
}

export interface EnterprisePolicyGuardOptions {
  readonly engine: EnterprisePolicyEngine;
  readonly audit: AuditSink;
  readonly clock: { now(): number };
  readonly newId: () => string;
  readonly storageMode: SecretStorageMode;
  /** 审计主体：IPC 路径记 `local-user`，后台/迁移等内部写入按实际主体传入 */
  readonly actor?: string;
}

/** 守卫放行时回传的改写结果：`changes` 非空即"企业值压过了本地值"，调用方需按新值落盘 */
export interface GuardedWrite {
  readonly value: ModelSettingsInput;
  readonly changes: readonly PolicyValueChange[];
}

export interface EnterprisePolicyGuard {
  /** 装配自检：与 `ModelSettingsStore.policyProtected` 同义，不留"静默未装配"的空间 */
  readonly protected: boolean;
  /** 端点记录写入（新建或更新）：身份锁 → allowCustom → 主机白名单 → 数值上界 */
  guardSave(input: ModelSettingsInput, isNew: boolean, actor?: string): GuardedWrite;
  /** 端点删除：锁定端点不得被"删掉再重建"绕开（与 store.remove 同一判据） */
  guardDelete(endpointId: string, actor?: string): void;
  /** 凭证写入/删除：只锁这一个端点，不涉及新建许可（`settings.set` 与 `deleteApiKey`） */
  guardCredential(endpointId: string, actor?: string): void;
  /** 当前生效锁：设置页据此把控件置灰并标注来源（spec/45 §4.2「锁定项只读并标注来源」） */
  locks(): PolicyLock[];
  readonly policyVersion: string | null;
}

/**
 * 引擎可用性检查：拿不到锁信息永远不等于没有锁。
 * `active === false` 也在这里拒——注入引擎即声明"本部署受企业治理"，
 * 此时"策略还没装上"是下发链路的故障，不是豁免条件。
 */
function unavailable(engine: EnterprisePolicyEngine): string | null {
  const shape = engine as unknown as Record<string, unknown>;
  if (typeof shape['lockFor'] !== 'function' || typeof shape['resolve'] !== 'function') {
    return '企业策略守卫不可用，已拒绝写入';
  }
  if (!engine.active) return '企业策略引擎未装载生效文档，已按 fail-closed 拒绝写入';
  return null;
}

export function createEnterprisePolicyGuard(
  options: EnterprisePolicyGuardOptions,
): EnterprisePolicyGuard {
  const actor = options.actor ?? 'local-user';

  /**
   * 拒绝必须留下判据一的可复核记录（谁、何时、对哪个键、被哪份策略挡下）。
   * 策略取值本身不进审计，避免把治理数据写成第二条敏感面。
   */
  function deny(endpointId: string, failure: PolicyFailure, who: string): never {
    options.audit.append(
      auditEvent({
        id: options.newId(),
        at: options.clock.now(),
        actor: who,
        action: 'policy.lock.denied',
        endpointId,
        result: 'rejected',
        changes: [],
        secretStorageMode: options.storageMode,
        ...(failure.lock !== null
          ? { policyKey: failure.lock.key, policyVersion: failure.lock.policyVersion }
          : {}),
      }),
    );
    throw new PolicyDeniedError(failure);
  }

  /** 引擎不可用时的拒绝：没有锁引用可记，但仍必须留下被拒事实 */
  function denyUnavailable(endpointId: string, reason: string, who: string): never {
    deny(endpointId, { code: 'SETTINGS-POLICY-UNCOMPARABLE', message: reason, lock: null }, who);
  }

  /** 身份级裁决：端点锁 + （仅新建时）allowCustom；`isNew=false` 即"只判这一个端点" */
  function identity(endpointId: string, isNew: boolean, who: string): PolicyFailure | null {
    const engine = options.engine;
    const reason = unavailable(engine);
    if (reason !== null) denyUnavailable(endpointId, reason, who);
    return guardEndpointIdentity(engine, endpointId, isNew);
  }

  return {
    protected: true,

    guardSave(input, isNew, who = actor): GuardedWrite {
      const engine = options.engine;
      const failure = identity(input.endpointId, isNew, who);
      if (failure !== null) deny(input.endpointId, failure, who);

      const merged = mergePolicyValues(
        engine,
        input,
        (candidate) => validateModelSettings(candidate).ok,
      );
      if (!merged.ok) deny(input.endpointId, merged.failure, who);

      // 企业值压过本地值不是静默行为：先记 merge 审计，调用方才可能落盘（判据二）
      if (merged.changes.length > 0) {
        const first = merged.changes[0];
        const version = engine.policyVersion;
        options.audit.append(
          auditEvent({
            id: options.newId(),
            at: options.clock.now(),
            actor: who,
            action: 'policy.merge.applied',
            endpointId: input.endpointId,
            result: 'ok',
            changes: merged.changes.map((change) => ({
              field: change.field,
              from: change.from,
              to: change.to,
            })),
            secretStorageMode: options.storageMode,
            // exactOptionalPropertyTypes：没有锁引用/版本时不写键，审计 JSON 不出现 undefined
            ...(first !== undefined && version !== null
              ? { policyKey: first.policyKey, policyVersion: version }
              : {}),
          }),
        );
      }
      return { value: merged.value, changes: merged.changes };
    },

    guardDelete(endpointId, who = actor): void {
      const failure = identity(endpointId, false, who);
      if (failure !== null) deny(endpointId, failure, who);
    },

    guardCredential(endpointId, who = actor): void {
      const failure = identity(endpointId, false, who);
      if (failure !== null) deny(endpointId, failure, who);
    },

    locks: () => options.engine.locks(),
    get policyVersion(): string | null {
      return options.engine.policyVersion;
    },
  };
}
