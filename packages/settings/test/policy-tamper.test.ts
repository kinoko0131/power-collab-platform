/**
 * 企业策略锁的运行期防篡改探针：`#` 字段、冻结快照、冻结方法表与冻结登记表各自挡住哪一路，
 * 挡不住的（内在对象改写）以 fail-closed 兜底（spec/34 F-SET-06 判据一）。
 *
 * 为什么单独成文件：`policy-engine.test.ts` 测裁决语义，`policy-store.test.ts` 测写入面；
 * 这一份只测一件事——"拿到对象引用的代码能不能把锁拆掉"。断言一律写成"拆不动 / 拆了也拒"，
 * 不写成"访问不到"：访问得到（改了个无关的自有属性）正是 TS `private` 的失效方式。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createMemoryAuditSink } from '../src/audit.js';
import { SettingsError } from '../src/errors.js';
import { POLICY_KEY_SPEC, endpointLockKey } from '../src/policy-catalog.js';
import { EnterprisePolicyEngine } from '../src/policy-engine.js';
import type { EnterprisePolicyRule } from '../src/policy-document.js';
import { ModelSettingsStore } from '../src/store.js';
import type { ModelSettingsInput, SecretBackend } from '../src/types.js';

const T0 = 1_700_000_000_000;
const LOCKED_KEY = endpointLockKey('dep.deepseek');
const SECRET = 'sk-live-0123456789abcdef';

async function engineWith(
  rules: Array<{ key: string; value: unknown; locked: boolean }>,
): Promise<EnterprisePolicyEngine> {
  const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
  await engine.install({ policyVersion: 'p-1', issuedAt: T0, rules });
  return engine;
}

/** 只在测试作用域内改写内在对象并立刻复原：长期污染 `Map.prototype` 会波及整个 vitest worker */
function withPatchedMapGet<T>(body: () => T): T {
  const prototype = Map.prototype as unknown as {
    get: (this: Map<unknown, unknown>, key: unknown) => unknown;
  };
  const original = prototype.get;
  try {
    prototype.get = function (key: unknown): unknown {
      if (key === 'ghost.key') return { key: 'ghost.key', value: 'x', locked: true };
      if (key === LOCKED_KEY) return undefined;
      return original.call(this, key);
    };
    return body();
  } finally {
    prototype.get = original;
  }
}

/** 记录每一次密钥读写：锁定项的写入面必须一次都没碰到后端 */
function countingSecret(): {
  secret: SecretBackend;
  calls: { writes: number; deletes: number };
} {
  const values = new Map<string, string>();
  const calls = { writes: 0, deletes: 0 };
  const secret: SecretBackend = {
    mode: 'encrypted-file',
    degraded: false,
    async read(ref: string): Promise<string | null> {
      return values.get(ref) ?? null;
    },
    async write(ref: string, secretValue: string): Promise<void> {
      values.set(ref, secretValue);
      calls.writes += 1;
    },
    async delete(ref: string): Promise<void> {
      values.delete(ref);
      calls.deletes += 1;
    },
  };
  return { secret, calls };
}

function endpointInput(overrides: Partial<ModelSettingsInput> = {}): ModelSettingsInput {
  return {
    endpointId: 'dep.deepseek',
    label: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-reasoner',
    contextWindowLimit: 65536,
    maxOutputTokens: 8192,
    enabled: true,
    ...overrides,
  };
}

describe('运行期封堵：按名字掏内部字段', () => {
  it('方括号与宽化视图改写 rules / document / #rules 都不影响锁', async () => {
    const engine = await engineWith([{ key: LOCKED_KEY, value: true, locked: true }]);
    const hole = engine as unknown as Record<string, unknown>;
    hole['rules'] = new Map<string, unknown>();
    hole['document'] = null;
    hole['#rules'] = new Map<string, unknown>();
    hole['_rules'] = null;
    expect(engine.lockFor(LOCKED_KEY)).not.toBeNull();
    expect(engine.locks().map((lock) => lock.key)).toEqual([LOCKED_KEY]);
    expect(() => engine.assertWritable(LOCKED_KEY)).toThrowError(SettingsError);
  });

  it('枚举、序列化、克隆都带不走规则内容', async () => {
    const engine = await engineWith([{ key: LOCKED_KEY, value: true, locked: true }]);
    expect(Object.keys(engine)).toEqual([]);
    expect(Object.getOwnPropertyNames(engine)).toEqual([]);
    expect(JSON.stringify(engine)).toBe('{}');
    const carried = structuredClone({ snapshot: { ...engine } });
    expect(Object.keys(carried.snapshot)).toEqual([]);
    expect(engine.lockFor(LOCKED_KEY)).not.toBeNull();
  });
});

describe('运行期封堵：改写规则对象与装载入参', () => {
  it('ruleFor 交出的规则是冻结的：改 locked 撤不掉锁', async () => {
    const engine = await engineWith([
      { key: LOCKED_KEY, value: true, locked: true },
      { key: 'offline.graceHours', value: 24, locked: false },
    ]);
    const rule = engine.ruleFor(LOCKED_KEY) as EnterprisePolicyRule;
    expect(Object.isFrozen(rule)).toBe(true);
    const mutable = rule as unknown as { locked: boolean };
    expect(() => {
      mutable.locked = false;
    }).toThrowError(TypeError);
    expect(Object.isFrozen(engine.ruleFor('offline.graceHours'))).toBe(true);
    expect(engine.lockFor(LOCKED_KEY)?.value).toBe(true);
    expect(() => engine.assertWritable(LOCKED_KEY)).toThrowError(SettingsError);
  });

  it('装载后再改写传给 install 的原始对象，不影响已生效的锁', async () => {
    const raw: {
      policyVersion: string;
      issuedAt: number;
      rules: Array<{ key: string; value: unknown; locked: boolean }>;
    } = {
      policyVersion: 'p-1',
      issuedAt: T0,
      rules: [{ key: LOCKED_KEY, value: true, locked: true }],
    };
    const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
    await engine.install(raw);
    raw.rules[0] = { key: LOCKED_KEY, value: true, locked: false };
    raw.rules.push({ key: 'telemetry.mode', value: 'everything', locked: false });
    expect(engine.lockFor(LOCKED_KEY)).not.toBeNull();
    expect(engine.resolve('telemetry.mode', 'off')).toMatchObject({ status: 'local' });
  });
});

describe('运行期封堵：改写内在对象与方法表', () => {
  it('Map.prototype.get 抹掉一条真锁：裁决仍以冻结快照为准（漏报无效）', async () => {
    const engine = await engineWith([{ key: LOCKED_KEY, value: true, locked: true }]);
    withPatchedMapGet(() => {
      expect(engine.lockFor(LOCKED_KEY)).not.toBeNull();
      expect(engine.resolve(LOCKED_KEY, false)).toMatchObject({ status: 'denied' });
      expect(() => engine.assertWritable(LOCKED_KEY)).toThrowError(SettingsError);
    });
    expect(engine.lockFor(LOCKED_KEY)).not.toBeNull();
  });

  it('Map.prototype.get 塞进一条未登记假锁：只会多拒一项，不会放行', async () => {
    const engine = await engineWith([{ key: 'telemetry.mode', value: 'off', locked: false }]);
    withPatchedMapGet(() => {
      expect(engine.resolve('ghost.key', 'y')).toMatchObject({
        status: 'unresolved',
        reason: '策略键未登记',
      });
      expect(() => engine.assertWritable('ghost.key')).toThrowError(SettingsError);
      // 索引被污染时，未被污染的键仍按快照正常裁决
      expect(engine.resolve('telemetry.mode', 'off')).toMatchObject({ status: 'local' });
      expect(engine.locks()).toEqual([]);
    });
  });

  it('类原型方法表已冻结：替换 lockFor 直接抛错，锁不会消失', async () => {
    const engine = await engineWith([{ key: LOCKED_KEY, value: true, locked: true }]);
    const prototype = Object.getPrototypeOf(engine) as Record<string, unknown>;
    expect(Object.isFrozen(prototype)).toBe(true);
    expect(() => {
      prototype['lockFor'] = () => null;
    }).toThrowError(TypeError);
    expect(engine.lockFor(LOCKED_KEY)).not.toBeNull();
  });

  it('登记表已冻结：注入未登记键的尝试抛错，索引里的 ghost 规则仍判不可解', async () => {
    const engine = await engineWith([{ key: 'telemetry.mode', value: 'off', locked: false }]);
    const catalog = POLICY_KEY_SPEC as unknown as Record<string, unknown>;
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(() => {
      catalog['ghost.key'] = { key: 'ghost.key', valueKind: 'string', comparator: null };
    }).toThrowError(TypeError);
    // 快照里没有该键的规则时，未登记键不参与策略；一旦索引冒出 ghost 规则即判不可解
    withPatchedMapGet(() => {
      expect(engine.resolve('ghost.key', 'y')).toMatchObject({
        status: 'unresolved',
        reason: '策略键未登记',
      });
    });
  });
});

describe('运行期封堵落到写入面', () => {
  it('锁定端点：写入面一次都没有触碰密钥后端', async () => {
    const engine = await engineWith([{ key: LOCKED_KEY, value: true, locked: true }]);
    const { secret, calls } = countingSecret();
    const store = new ModelSettingsStore({
      secret,
      audit: createMemoryAuditSink(),
      now: () => 1,
      newId: () => 'audit-1',
      policy: engine,
    });
    await expect(store.upsert(endpointInput({ apiKey: SECRET }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    await expect(store.remove('dep.deepseek')).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    expect(calls.writes).toBe(0);
    expect(calls.deletes).toBe(0);
    expect(store.get('dep.deepseek')).toBeUndefined();
  });

  it('守卫被拆坏（引擎方法整体不可用）时写入只能被拒，不会静默放行', async () => {
    const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
    const { secret, calls } = countingSecret();
    const store = new ModelSettingsStore({
      secret,
      audit: createMemoryAuditSink(),
      now: () => 1,
      newId: () => 'audit-1',
      policy: engine,
    });
    await store.upsert(endpointInput({ model: 'deepseek-chat', apiKey: SECRET }));
    const seededWrites = calls.writes;
    await engine.install({
      policyVersion: 'p-2',
      issuedAt: T0 + 1,
      rules: [{ key: LOCKED_KEY, value: true, locked: true }],
    });
    // 换掉实例原型：`lockFor`/`resolve` 都不再存在，守卫必须按"判定不可用"拒绝而不是当作没锁
    Object.setPrototypeOf(engine, Object.create(null));
    await expect(store.upsert(endpointInput({ model: 'other-model' }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-UNCOMPARABLE',
    });
    await expect(store.remove('dep.deepseek')).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-UNCOMPARABLE',
    });
    expect(store.get('dep.deepseek')?.model).toBe('deepseek-chat');
    expect(calls.writes).toBe(seededWrites);
    expect(calls.deletes).toBe(0);
  });

  it('内在对象被改写时，store 依然拒绝对锁定端点写入', async () => {
    // 真实时序：端点先存在，管理员后下发锁（先装锁就连播种都会被拒，那是判据一在生效）
    const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
    const { secret, calls } = countingSecret();
    const store = new ModelSettingsStore({
      secret,
      audit: createMemoryAuditSink(),
      now: () => 1,
      newId: () => 'audit-1',
      policy: engine,
    });
    await store.upsert(endpointInput({ model: 'deepseek-chat' }));
    await engine.install({
      policyVersion: 'p-1',
      issuedAt: T0,
      rules: [{ key: LOCKED_KEY, value: true, locked: true }],
    });
    await expect(
      withPatchedMapGet(() => store.upsert(endpointInput({ model: 'other-model' }))),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-LOCKED' });
    expect(store.get('dep.deepseek')?.model).toBe('deepseek-chat');
    expect(calls.writes).toBe(0);
    expect(calls.deletes).toBe(0);
  });
});
