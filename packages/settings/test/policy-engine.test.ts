/**
 * 企业策略引擎：装载 fail-closed、锁定裁决、冲突取更严格值（spec/34 F-SET-06 两条判据）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { SettingsError } from '../src/errors.js';
import { EnterprisePolicyEngine } from '../src/policy-engine.js';
import type { EnterprisePolicyDocument } from '../src/policy-document.js';
import { endpointLockKey } from '../src/policy-catalog.js';

const T0 = 1_700_000_000_000;

function engineOf(
  now = T0,
  options: {
    verifySignature?: (doc: EnterprisePolicyDocument) => boolean;
    trustUnsigned?: boolean;
  } = {},
): EnterprisePolicyEngine {
  return new EnterprisePolicyEngine({ now: () => now, ...options });
}

function rule(key: string, value: unknown, locked: boolean): Record<string, unknown> {
  return { key, value, locked };
}

function docOf(
  rules: Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { policyVersion: 'p-1', issuedAt: T0, rules, ...overrides };
}

describe('EnterprisePolicyEngine.install', () => {
  it('未签名文档默认拒绝装载：没签名不等于可信', async () => {
    const engine = engineOf(T0);
    await expect(
      engine.install(docOf([rule('telemetry.mode', 'off', true)])),
    ).rejects.toBeInstanceOf(SettingsError);
    expect(engine.active).toBe(false);
  });

  it('装配方显式声明可信来源时允许装载无签名引导策略', async () => {
    const engine = engineOf(T0, { trustUnsigned: true });
    const result = await engine.install(docOf([rule('telemetry.mode', 'off', true)]));
    expect(result).toMatchObject({ policyVersion: 'p-1', ruleCount: 1, lockedCount: 1 });
    expect(engine.active).toBe(true);
  });

  it('带签名但未注入校验器时拒绝装载', async () => {
    const engine = engineOf(T0);
    const signed = docOf([], {
      signature: { alg: 'ed25519', keyId: 'corp-2026', value: 'aGVsbG8td29ybGQtc2ln' },
    });
    await expect(engine.install(signed)).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-UNVERIFIED',
    });
  });

  it('签名校验不通过时拒绝装载，且原策略保持不变', async () => {
    let verified = true;
    const engine = engineOf(T0, { verifySignature: () => verified });
    const signature = { alg: 'ed25519', keyId: 'corp-2026', value: 'aGVsbG8td29ybGQtc2ln' };
    await engine.install(docOf([rule('telemetry.mode', 'off', true)], { signature }));
    verified = false;
    await expect(
      engine.install(
        docOf([rule('telemetry.mode', 'restricted', false)], {
          signature,
          issuedAt: T0 + 1000,
          policyVersion: 'p-2',
        }),
      ),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-SIGNATURE-INVALID' });
    expect(engine.policyVersion).toBe('p-1');
    expect(engine.lockFor('telemetry.mode')?.value).toBe('off');
  });

  it('一条非法规则使整份文档失效（不出现"坏规则被跳过、好规则仍生效"）', async () => {
    const engine = engineOf(T0, { trustUnsigned: true });
    await expect(
      engine.install(docOf([rule('telemetry.mode', 'off', true), rule('unknown.key', 'x', true)])),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-INVALID' });
    expect(engine.active).toBe(false);
  });

  it('拒绝未知字段、重复键、纯锁键不带锁、枚举序位外取值', async () => {
    const engine = engineOf(T0, { trustUnsigned: true });
    await expect(engine.install(docOf([], { extra: 1 }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-INVALID',
    });
    await expect(
      engine.install(
        docOf([rule('telemetry.mode', 'off', true), rule('telemetry.mode', 'restricted', false)]),
      ),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-INVALID' });
    // 纯锁键 comparator 为 null，locked=false 等于下发一条谁都不执行的规则
    await expect(
      engine.install(docOf([rule(endpointLockKey('dep.deepseek'), true, false)])),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-INVALID' });
    await expect(
      engine.install(docOf([rule('telemetry.mode', 'everything', true)])),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-INVALID' });
  });

  it('签发时间早于当前生效版本时拒绝降级（挡住"重放旧策略撤锁"）', async () => {
    const engine = engineOf(T0, { trustUnsigned: true });
    await engine.install(docOf([rule('telemetry.mode', 'off', true)]));
    await expect(
      engine.install(docOf([], { issuedAt: T0 - 1, policyVersion: 'p-0' })),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-VERSION-REGRESSION' });
    expect(engine.lockFor('telemetry.mode')).not.toBeNull();
  });

  it('文档过期后锁继续生效，只标记 stale', async () => {
    const engine = new EnterprisePolicyEngine({ now: () => T0 + 5_000, trustUnsigned: true });
    await engine.install(docOf([rule('telemetry.mode', 'off', true)], { expiresAt: T0 + 1_000 }));
    expect(engine.stale).toBe(true);
    expect(engine.lockFor('telemetry.mode')?.stale).toBe(true);
  });

  it('引擎不提供 uninstall：锁只能被更新的有效文档解除', () => {
    const engine = engineOf(T0) as EnterprisePolicyEngine & { uninstall?: unknown };
    expect(engine.uninstall).toBeUndefined();
  });
});

describe('EnterprisePolicyEngine 裁决', () => {
  async function installed(rules: Record<string, unknown>[]): Promise<EnterprisePolicyEngine> {
    const engine = engineOf(T0, { trustUnsigned: true });
    await engine.install(docOf(rules));
    return engine;
  }

  it('无策略时一律走本地值', () => {
    const engine = engineOf(T0);
    expect(engine.locks()).toEqual([]);
    expect(engine.resolve('telemetry.mode', 'restricted')).toEqual({
      status: 'local',
      value: 'restricted',
      lock: null,
    });
  });

  it('锁定项：lockFor 返回锁、assertWritable 抛出稳定错误码', async () => {
    const engine = await installed([rule('telemetry.mode', 'off', true)]);
    const lock = engine.lockFor('telemetry.mode');
    expect(lock).toMatchObject({ key: 'telemetry.mode', value: 'off', policyVersion: 'p-1' });
    expect(() => engine.assertWritable('telemetry.mode')).toThrowError(SettingsError);
    expect(() => engine.assertWritable('offline.graceHours')).not.toThrow();
    expect(engine.resolve('telemetry.mode', 'restricted')).toEqual({
      status: 'denied',
      value: null,
      lock: expect.objectContaining({ key: 'telemetry.mode' }),
    });
  });

  it('未锁定但企业值更严格：取企业值', async () => {
    const engine = await installed([rule('offline.graceHours', 24, false)]);
    expect(engine.resolve('offline.graceHours', 72)).toMatchObject({
      status: 'policy',
      value: 24,
    });
  });

  it('本地值更严格：保留本地值（企业策略只加严不放宽）', async () => {
    const engine = await installed([rule('offline.graceHours', 24, false)]);
    expect(engine.resolve('offline.graceHours', 8)).toMatchObject({ status: 'local', value: 8 });
  });

  it('未登记的键即便绕过 schema 注入也判不可解（fail-closed）', async () => {
    const engine = await installed([rule('telemetry.mode', 'off', false)]);
    // 注入手段：改写内在对象 `Map.prototype.get`，而不是按名字去掏引擎内部字段。
    // 内部索引已改成 ES 私有 `#rules`（按名访问拿不到，见 policy-store.test.ts 的 P1/P7 探针），
    // 名字层没有可写的把手；内在对象是运行期唯一还剩的注入面，也是最强的注入面。
    // 断言维持原样：裁决不依赖索引可信——索引里冒出来的未登记键一律判不可解，绝不判"没有策略"。
    const prototype = Map.prototype as unknown as { get: (key: unknown) => unknown };
    const original = prototype.get;
    try {
      prototype.get = function (injectedKey: unknown): unknown {
        if (injectedKey === 'ghost.key') return { key: 'ghost.key', value: 'x', locked: false };
        return original.call(this, injectedKey);
      };
      expect(engine.resolve('ghost.key', 'y')).toMatchObject({
        status: 'unresolved',
        reason: '策略键未登记',
      });
    } finally {
      prototype.get = original;
    }
  });

  it('locks() 只列锁定项，供设置页渲染锁标识', async () => {
    const engine = await installed([
      rule('telemetry.mode', 'off', true),
      rule('offline.graceHours', 24, false),
      rule(endpointLockKey('dep.deepseek'), true, true),
    ]);
    expect(engine.locks().map((lock) => lock.key)).toEqual([
      'telemetry.mode',
      'model.endpoint.dep.deepseek',
    ]);
  });
});
