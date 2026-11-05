/**
 * 模型端点设置仓库：校验 → **企业策略裁决** → 写密钥 → 审计 → 返回可展示记录。
 *
 * 记录中只有 `keyRef`；明文密钥只在 `secret.write` 的调用栈内出现。
 * 变更审计不含明文，UI 通过 `maskSecret` 展示末四位。
 *
 * 策略守卫的位置（判据一「锁定项本地修改 100% 拒绝」的成立前提）：
 * `upsert` / `remove` 是本类仅有的两条变更路径，两者的策略检查都放在**任何 `await` 之前**。
 * 放在 await 之后会出现"密钥已写入、才发现不该写"的半成品；并发调用也会乘虚而入。
 * 未注入 `policy` 表示该实例不受企业策略约束（无后台的单机场景），
 * 而不是"有策略但可绕过"——装配时是否注入由组合根负责，本包不留第二条写入口。
 *
 * 组合根必须遵守的约束（本包无法自证的部分，实测探针 P4 记录在案）：
 * 同一个 `SecretBackend` 实例上再 `new` 一个不注入 `policy` 的 store，
 * 就能覆写锁定端点的 `model.<id>.api_key`。这不是"另一条 API"，而是绕开装配本身：
 * 装配层对每个密钥后端只能有一个受策略约束的 store 实例（用 `policyProtected` 自检）。
 *
 * 守卫不可用时的姿态：`lockFor`/`resolve` 任一不再是函数（引擎被运行期拆坏）即按
 * `SETTINGS-POLICY-UNCOMPARABLE` 拒绝写入——"取不到锁信息"永远不等于"没有锁"。
 *
 * 作者：Sam（@sam）
 */
import { auditEvent } from './audit.js';
import { SettingsError } from './errors.js';
import { maskSecret } from './mask.js';
import { guardEndpointIdentity, mergePolicyValues } from './policy-guard.js';
import type { PolicyFailure, PolicyMergeOutcome, PolicyValueChange } from './policy-guard.js';
import type { EnterprisePolicyEngine } from './policy-engine.js';
import { validateModelSettings } from './validation.js';
import type {
  AuditSink,
  FieldChange,
  ModelSettingsInput,
  ModelSettingsRecord,
  SecretBackend,
  SettingsAuditEvent,
  SettingsAction,
} from './types.js';

export interface ModelSettingsStoreOptions {
  secret: SecretBackend;
  audit: AuditSink;
  now(): number;
  newId(): string;
  storageMode?: SecretBackend['mode'];
  /** 企业策略引擎：注入后所有写入都必须过策略裁决（spec/34 F-SET-06） */
  policy?: EnterprisePolicyEngine;
}

interface ClockLike {
  now(): number;
}

const DIFF_FIELDS = [
  'label',
  'baseUrl',
  'model',
  'contextWindowLimit',
  'maxOutputTokens',
  'enabled',
] as const;

function diffFields(
  previous: ModelSettingsRecord | undefined,
  next: ModelSettingsInput,
): FieldChange[] {
  if (previous === undefined) {
    return [{ field: 'endpointId', to: next.endpointId }].concat(
      DIFF_FIELDS.map((field) => ({ field, to: String(next[field]) })),
    );
  }
  const changes: FieldChange[] = [];
  for (const field of DIFF_FIELDS) {
    const before = String(previous[field]);
    const after = String(next[field]);
    if (before !== after) changes.push({ field, from: before, to: after });
  }
  return changes;
}

export class ModelSettingsStore {
  /**
   * 内部状态与内部步骤一律用 ES 私有（`#`），不用 TS `private`：
   * `private` 只存在于类型层，运行时 `store['records'].set(锁定项, ...)`、
   * `store['policy'] = null` 都能直接改写锁定记录或摘掉守卫（实测可绕过），
   * 而"锁定项本地修改 100% 拒绝"（spec/34 F-SET-06 判据一）不能建立在编译期约定上。
   * `#` 字段/方法在语言层不可达，类型逃逸（`as any`、方括号访问）也碰不到。
   */
  readonly #records = new Map<string, ModelSettingsRecord>();
  readonly #secret: SecretBackend;
  readonly #audit: AuditSink;
  readonly #clock: ClockLike;
  readonly #newId: () => string;
  readonly #storageMode: SecretBackend['mode'];
  readonly #policy: EnterprisePolicyEngine | null;

  constructor(options: ModelSettingsStoreOptions) {
    this.#secret = options.secret;
    this.#audit = options.audit;
    this.#clock = options;
    this.#newId = options.newId;
    this.#storageMode = options.storageMode ?? options.secret.mode;
    this.#policy = options.policy ?? null;
  }

  /** 存储模式一律取装配时声明的值（缺省回落到后端自报模式）：降级提示必须反映实际存储强度 */
  get secretStorageMode(): SecretBackend['mode'] {
    return this.#storageMode;
  }

  /** 供装配层与诊断包判断"这个实例到底受不受企业策略约束"，不留静默未装配的空间 */
  get policyProtected(): boolean {
    return this.#policy !== null;
  }

  get degraded(): boolean {
    return this.#secret.degraded;
  }

  async upsert(input: ModelSettingsInput, actor = 'local-user'): Promise<ModelSettingsRecord> {
    const previous = this.#records.get(input.endpointId);
    // 策略身份检查先于格式校验：锁定项无论载荷是否合法都必须被拒
    const identity = this.#enforceIdentity(input.endpointId, previous === undefined);
    if (identity !== null) {
      this.#denyByPolicy(actor, input.endpointId, identity);
      throw new SettingsError(identity.code, identity.message);
    }
    const checked = validateModelSettings(input);
    if (!checked.ok) {
      this.#appendRejected(
        actor,
        previous === undefined ? 'model.endpoint.create' : 'model.endpoint.update',
        input.endpointId,
      );
      throw new SettingsError(checked.error.code, checked.error.message);
    }
    const merged = this.#enforceValues(checked.value);
    if (!merged.ok) {
      this.#denyByPolicy(actor, input.endpointId, merged.failure);
      throw new SettingsError(merged.failure.code, merged.failure.message);
    }
    const value = merged.value;
    const keyRef = `model.${value.endpointId}.api_key`;
    if (value.apiKey !== undefined) {
      await this.#secret.write(keyRef, value.apiKey);
      this.#record({
        actor,
        action: 'model.api_key.set',
        endpointId: value.endpointId,
        result: 'ok',
        changes: [{ field: 'apiKey', to: maskSecret(value.apiKey) }],
      });
    }
    // 企业值改写本地值不是静默行为：先记一条 merge 审计，再记写入结果
    if (merged.changes.length > 0) {
      this.#recordPolicyMerge(actor, value, merged.changes);
    }
    const record: ModelSettingsRecord = {
      endpointId: value.endpointId,
      label: value.label,
      provider: value.provider,
      baseUrl: value.baseUrl,
      model: value.model,
      keyRef,
      contextWindowLimit: value.contextWindowLimit,
      maxOutputTokens:
        value.maxOutputTokens ?? Math.min(8192, Math.floor(value.contextWindowLimit / 4)),
      enabled: value.enabled,
      secretStorageMode: this.#storageMode,
      updatedAt: this.#clock.now(),
    };
    this.#records.set(record.endpointId, record);
    this.#record({
      actor,
      action: previous === undefined ? 'model.endpoint.create' : 'model.endpoint.update',
      endpointId: record.endpointId,
      result: 'ok',
      changes: diffFields(previous, value),
    });
    return { ...record };
  }

  async remove(endpointId: string, actor = 'local-user'): Promise<void> {
    // 删除同样是"修改锁定项"：锁定端点不得被"删掉再重建"绕过（重建另有 allowCustom 把关）
    const identity = this.#enforceIdentity(endpointId, false);
    if (identity !== null) {
      this.#denyByPolicy(actor, endpointId, identity);
      throw new SettingsError(identity.code, identity.message);
    }
    const previous = this.#records.get(endpointId);
    if (previous === undefined) {
      throw new SettingsError('SETTINGS-ENDPOINT-NOT-FOUND', '端点不存在');
    }
    await this.#secret.delete(previous.keyRef ?? `model.${endpointId}.api_key`);
    this.#records.delete(endpointId);
    this.#record({
      actor,
      action: 'model.endpoint.delete',
      endpointId,
      result: 'ok',
      changes: [{ field: 'endpointId', from: endpointId }],
    });
  }

  get(endpointId: string): ModelSettingsRecord | undefined {
    const record = this.#records.get(endpointId);
    return record === undefined ? undefined : { ...record };
  }

  list(): ModelSettingsRecord[] {
    return [...this.#records.values()].map((record) => ({ ...record }));
  }

  /** 仅在网关内存中调用；调用方负责用后清零 */
  async resolveSecret(endpointId: string): Promise<string | null> {
    const record = this.#records.get(endpointId);
    if (record === undefined) {
      throw new SettingsError('SETTINGS-ENDPOINT-NOT-FOUND', '端点不存在');
    }
    if (record.keyRef === undefined) return null;
    return this.#secret.read(record.keyRef);
  }

  /** 未注入策略引擎时返回 null（不受约束），注入后一律交给守卫判定 */
  #enforceIdentity(endpointId: string, isNew: boolean): PolicyFailure | null {
    const policy = this.#policy;
    if (policy === null) return null;
    // 守卫对象被运行期拆坏（实例原型被换掉、方法被替换成非函数）时按"判定不可用"拒绝：
    // 拿不到锁信息不等于没有锁（fail-closed）；同时避免裸 TypeError 跨模块边界（AGENTS §4.6）。
    const shape = policy as unknown as Record<string, unknown>;
    if (typeof shape['lockFor'] !== 'function' || typeof shape['resolve'] !== 'function') {
      throw new SettingsError('SETTINGS-POLICY-UNCOMPARABLE', '企业策略守卫不可用，已拒绝写入');
    }
    return guardEndpointIdentity(policy, endpointId, isNew);
  }

  /** 取值级合并：主机白名单 + 数值上界；策略未介入时原样返回 */
  #enforceValues(value: ModelSettingsInput): PolicyMergeOutcome {
    if (this.#policy === null) {
      return { ok: true, value, changes: [] };
    }
    return mergePolicyValues(
      this.#policy,
      value,
      (candidate) => validateModelSettings(candidate).ok,
    );
  }

  /** 判据一的可复核记录：谁、在何时、对哪个键、被哪条策略挡下（值本身不进审计） */
  #denyByPolicy(actor: string, endpointId: string, failure: PolicyFailure): void {
    const lock = failure.lock;
    this.#audit.append(
      auditEvent({
        id: this.#newId(),
        at: this.#clock.now(),
        actor,
        action: 'policy.lock.denied',
        endpointId,
        result: 'rejected',
        changes: [],
        secretStorageMode: this.#storageMode,
        ...(lock !== null ? { policyKey: lock.key, policyVersion: lock.policyVersion } : {}),
      }),
    );
  }

  /** 判据二的可复核记录：企业值压过本地值时改写了哪些字段，避免"静默取更严格" */
  #recordPolicyMerge(
    actor: string,
    value: ModelSettingsInput,
    changes: readonly PolicyValueChange[],
  ): void {
    const policyVersion = this.#policy?.policyVersion ?? null;
    const policyKey = changes[0]?.policyKey;
    this.#record({
      actor,
      action: 'policy.merge.applied',
      endpointId: value.endpointId,
      result: 'ok',
      changes: changes.map((change) => ({
        field: change.field,
        from: change.from,
        to: change.to,
      })),
      ...(policyVersion !== null && policyKey !== undefined ? { policyVersion, policyKey } : {}),
    });
  }

  #appendRejected(actor: string, action: SettingsAction, endpointId: string): void {
    this.#audit.append(
      auditEvent({
        id: this.#newId(),
        at: this.#clock.now(),
        actor,
        action,
        endpointId,
        result: 'rejected',
        changes: [],
        secretStorageMode: this.#storageMode,
      }),
    );
  }

  #record(input: {
    actor: string;
    action: SettingsAction;
    endpointId: string;
    result: 'ok';
    changes: Array<{ field: string; from?: string; to?: string }>;
    policyKey?: string;
    policyVersion?: string;
  }): SettingsAuditEvent {
    const event = auditEvent({
      id: this.#newId(),
      at: this.#clock.now(),
      actor: input.actor,
      action: input.action,
      endpointId: input.endpointId,
      result: input.result,
      changes: input.changes,
      secretStorageMode: this.#storageMode,
      // exactOptionalPropertyTypes：没有策略引用时不写这两个键，审计 JSON 不出现 undefined
      ...(input.policyKey !== undefined ? { policyKey: input.policyKey } : {}),
      ...(input.policyVersion !== undefined ? { policyVersion: input.policyVersion } : {}),
    });
    this.#audit.append(event);
    return event;
  }
}
