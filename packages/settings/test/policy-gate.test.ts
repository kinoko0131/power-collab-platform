/**
 * 企业策略守卫（装配层入口）单测：拒绝 + 审计 + fail-closed 必须同时成立
 * （spec/34 F-SET-06 判据一/二；桌面两条真实写路径共用本守卫）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createMemoryAuditSink } from '../src/audit.js';
import { endpointLockKey } from '../src/policy-catalog.js';
import { EnterprisePolicyEngine } from '../src/policy-engine.js';
import { PolicyDeniedError, createEnterprisePolicyGuard } from '../src/policy-gate.js';
import type { EnterprisePolicyGuard } from '../src/policy-gate.js';
import type { ModelSettingsInput } from '../src/types.js';

const T0 = 1_700_000_000_000;
const LOCKED_ID = 'dep.deepseek';

function inputOf(overrides: Partial<ModelSettingsInput> = {}): ModelSettingsInput {
  return {
    endpointId: LOCKED_ID,
    label: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    contextWindowLimit: 65_536,
    maxOutputTokens: 8_192,
    enabled: true,
    ...overrides,
  };
}

function rule(key: string, value: unknown, locked: boolean): Record<string, unknown> {
  return { key, value, locked };
}

interface Guarded {
  readonly guard: EnterprisePolicyGuard;
  readonly audit: ReturnType<typeof createMemoryAuditSink>;
  readonly engine: EnterprisePolicyEngine;
}

/**
 * 先装载策略文档再取守卫：守卫的 fail-closed 判定依赖 `engine.active`，
 * 因此"文档已生效"是多数用例的前提；未装载单独用 `bareGuard()` 覆盖反例。
 */
async function guardOf(rules: Array<Record<string, unknown>>): Promise<Guarded> {
  const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
  await engine.install({ policyVersion: 'p-1', issuedAt: T0, rules });
  const audit = createMemoryAuditSink();
  let tick = 0;
  const guard = createEnterprisePolicyGuard({
    engine,
    audit,
    // newId 先于 clock 取值（见 audit.ts 的构造顺序）：两者共用同一个自增计数，
    // 断言里 id 与 at 才能一一对上，出现"同秒两条审计"时也不会撞 id
    clock: { now: () => T0 + tick },
    newId: () => `audit-${(tick += 1)}`,
    storageMode: 'system-keychain',
  });
  return { guard, audit, engine };
}

/** 未装载任何文档的守卫：对应"下发链路故障"，不是"没有策略所以放行" */
function bareGuard(): Guarded {
  const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
  const audit = createMemoryAuditSink();
  return {
    guard: createEnterprisePolicyGuard({
      engine,
      audit,
      clock: { now: () => T0 },
      newId: () => 'audit-0',
      storageMode: 'encrypted-file',
    }),
    audit,
    engine,
  };
}

/**
 * 断言"确实被策略拒绝"并取回错误：放行时必须失败，
 * 避免用 `toThrow()` 的宽松匹配把"抛了别的错"也当成判据一成立。
 */
function catchDenied(run: () => unknown): PolicyDeniedError {
  try {
    run();
  } catch (error) {
    expect(error, '策略拒绝必须是 PolicyDeniedError').toBeInstanceOf(PolicyDeniedError);
    return error as PolicyDeniedError;
  }
  throw new Error('期望被企业策略拒绝，实际放行了');
}

describe('守卫判据一：锁定项本地写 100% 拒绝且必留审计', () => {
  it('锁定端点写入：错误码稳定、锁引用可复核、审计逐字段落定', async () => {
    const { guard, audit } = await guardOf([rule(endpointLockKey(LOCKED_ID), true, true)]);
    const denied = catchDenied(() =>
      guard.guardSave(inputOf({ model: 'deepseek-reasoner' }), false),
    );
    expect(denied.code).toBe('SETTINGS-POLICY-LOCKED');
    expect(denied.lock?.key).toBe(endpointLockKey(LOCKED_ID));
    expect(denied.lock?.policyVersion).toBe('p-1');
    expect(audit.list()).toEqual([
      {
        id: 'audit-1',
        at: T0 + 1,
        actor: 'local-user',
        action: 'policy.lock.denied',
        endpointId: LOCKED_ID,
        result: 'rejected',
        changes: [],
        secretStorageMode: 'system-keychain',
        policyKey: endpointLockKey(LOCKED_ID),
        policyVersion: 'p-1',
      },
    ]);
  });

  it('锁定端点的删除与凭证写入走同一条拒绝路径（不留"只锁配置不锁密钥"的缺口）', async () => {
    const { guard, audit } = await guardOf([rule(endpointLockKey(LOCKED_ID), true, true)]);
    expect(catchDenied(() => guard.guardDelete(LOCKED_ID)).code).toBe('SETTINGS-POLICY-LOCKED');
    expect(catchDenied(() => guard.guardCredential(LOCKED_ID)).code).toBe('SETTINGS-POLICY-LOCKED');
    expect(audit.list().map((event) => event.action)).toEqual([
      'policy.lock.denied',
      'policy.lock.denied',
    ]);
  });

  it('拒绝不改载荷：守卫从不"先改写再放行"锁定项', async () => {
    const { guard } = await guardOf([rule(endpointLockKey(LOCKED_ID), true, true)]);
    const original = inputOf();
    catchDenied(() => guard.guardSave(original, false));
    expect(original).toEqual(inputOf());
  });

  it('actor 可覆盖：内部写入必须在审计里与本地写入区分开', async () => {
    const { guard, audit } = await guardOf([rule(endpointLockKey(LOCKED_ID), true, true)]);
    catchDenied(() => guard.guardCredential(LOCKED_ID, 'migration-worker'));
    expect(audit.list().at(-1)?.actor).toBe('migration-worker');
  });
});

describe('守卫判据二与「未锁定仍可写」（防止把产品改成全都不能写）', () => {
  it('未锁定且无相关规则：原样放行，且不产生任何审计噪声', async () => {
    const { guard, audit } = await guardOf([rule(endpointLockKey('dep.other'), true, true)]);
    const outcome = guard.guardSave(inputOf(), false);
    expect(outcome.value).toEqual(inputOf());
    expect(outcome.changes).toEqual([]);
    expect(audit.list()).toEqual([]);
  });

  it('allowCustom=false 只拦新建，不拦对既有端点的改写', async () => {
    const { guard, audit } = await guardOf([rule('model.endpoint.allowCustom', false, false)]);
    // 未锁定的宽松/严格取值走"冲突取更严格值"：企业值 false 更严格 ⇒ 新建被拒（非"锁"）
    expect(catchDenied(() => guard.guardSave(inputOf(), true)).code).toBe(
      'SETTINGS-POLICY-CUSTOM-DISABLED',
    );
    expect(guard.guardSave(inputOf(), false).value).toEqual(inputOf());
    expect(audit.list().every((event) => event.result === 'rejected')).toBe(true);
  });

  it('allowCustom 被锁定时错误码与「未锁定但更严格」可区分', async () => {
    const { guard } = await guardOf([rule('model.endpoint.allowCustom', false, true)]);
    expect(catchDenied(() => guard.guardSave(inputOf(), true)).code).toBe('SETTINGS-POLICY-LOCKED');
  });

  it('企业上界更严格：返回收紧后的值并记 policy.merge.applied（不静默改值）', async () => {
    const { guard, audit } = await guardOf([rule('model.contextWindowLimit.max', 32_768, false)]);
    const outcome = guard.guardSave(inputOf(), false);
    expect(outcome.value.contextWindowLimit).toBe(32_768);
    expect(outcome.changes[0]).toMatchObject({
      field: 'contextWindowLimit',
      from: '65536',
      to: '32768',
    });
    expect(audit.list().at(-1)).toMatchObject({
      action: 'policy.merge.applied',
      result: 'ok',
      policyKey: 'model.contextWindowLimit.max',
      policyVersion: 'p-1',
      changes: [{ field: 'contextWindowLimit', from: '65536', to: '32768' }],
    });
  });

  it('本地值更严格时保留本地值：无改写、无审计', async () => {
    const { guard, audit } = await guardOf([rule('model.contextWindowLimit.max', 131_072, false)]);
    expect(guard.guardSave(inputOf(), false).value.contextWindowLimit).toBe(65_536);
    expect(audit.list()).toEqual([]);
  });

  it('主机白名单：不在名单内即拒，错误码可区分于端点锁', async () => {
    const { guard } = await guardOf([
      rule('model.endpoint.allowedHosts', ['llm.corp.example'], false),
    ]);
    expect(catchDenied(() => guard.guardSave(inputOf(), false)).code).toBe(
      'SETTINGS-POLICY-HOST-NOT-ALLOWED',
    );
  });

  it('企业上界与本地值合不出自洽配置时拒绝，不留"半套策略"的记录', async () => {
    const { guard } = await guardOf([rule('model.contextWindowLimit.max', 4_096, false)]);
    // 上界 4096 与本地 8192 输出上限违反"输出不超过 context 一半"，必须整笔拒
    expect(catchDenied(() => guard.guardSave(inputOf(), false)).code).toBe(
      'SETTINGS-POLICY-UNSATISFIABLE',
    );
  });
});

describe('守卫 fail-closed：拿不到锁信息永远不等于没有锁', () => {
  it('引擎未装载文档（下发链路故障）⇒ 受治理写入一律拒，并留审计', async () => {
    const { guard, audit } = bareGuard();
    expect(catchDenied(() => guard.guardSave(inputOf(), false)).code).toBe(
      'SETTINGS-POLICY-UNCOMPARABLE',
    );
    catchDenied(() => guard.guardDelete(LOCKED_ID));
    expect(audit.list().map((event) => event.result)).toEqual(['rejected', 'rejected']);
    expect(audit.list()[0]).not.toHaveProperty('policyKey');
  });

  it('引擎被运行期拆坏（方法不是函数）⇒ 按不可判定拒绝，不放行也不裸抛 TypeError', () => {
    const engine = {
      lockFor: null,
      resolve: null,
      active: true,
    } as unknown as EnterprisePolicyEngine;
    const audit = createMemoryAuditSink();
    const guard = createEnterprisePolicyGuard({
      engine,
      audit,
      clock: { now: () => T0 },
      newId: () => 'audit-x',
      storageMode: 'system-keychain',
    });
    expect(catchDenied(() => guard.guardSave(inputOf(), false)).code).toBe(
      'SETTINGS-POLICY-UNCOMPARABLE',
    );
    expect(audit.list().at(-1)).toMatchObject({ action: 'policy.lock.denied' });
  });

  it('守卫对外宣告自己受策略约束：不留"静默未装配"的空间', async () => {
    const { guard, engine } = await guardOf([]);
    expect(guard.protected).toBe(true);
    expect(guard.policyVersion).toBe('p-1');
    expect(guard.locks()).toEqual([]);
    expect(engine.active).toBe(true);
  });

  it('空规则文档也要能被设置页读出锁列表', async () => {
    const { guard } = await guardOf([rule(endpointLockKey('dep.a'), true, true)]);
    expect(guard.locks()).toEqual([
      {
        key: endpointLockKey('dep.a'),
        value: true,
        policyVersion: 'p-1',
        issuedAt: T0,
        label: '由组织策略锁定该模型端点',
        stale: false,
        note: null,
      },
    ]);
  });
});
