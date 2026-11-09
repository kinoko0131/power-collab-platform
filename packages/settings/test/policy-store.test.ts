/**
 * 企业策略锁 × 端点写入面：锁定项本地写 100% 拒绝、冲突取更严格值（spec/34 F-SET-06）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createMemoryAuditSink } from '../src/audit.js';
import { SettingsError } from '../src/errors.js';
import { endpointLockKey } from '../src/policy-catalog.js';
import { EnterprisePolicyEngine } from '../src/policy-engine.js';
import { ModelSettingsStore } from '../src/store.js';
import type { ModelSettingsInput, SecretBackend, SecretStorageMode } from '../src/types.js';

const T0 = 1_700_000_000_000;
const SECRET = 'sk-live-0123456789abcdef';

interface TestBackend extends SecretBackend {
  values: Map<string, string>;
}

function memorySecret(mode: SecretStorageMode = 'system-keychain'): TestBackend {
  const values = new Map<string, string>();
  return {
    values,
    mode,
    degraded: false,
    async read(ref: string): Promise<string | null> {
      return values.get(ref) ?? null;
    },
    async write(ref: string, secret: string): Promise<void> {
      values.set(ref, secret);
    },
    async delete(ref: string): Promise<void> {
      values.delete(ref);
    },
  };
}

function inputOf(overrides: Partial<ModelSettingsInput> = {}): ModelSettingsInput {
  return {
    endpointId: 'dep.deepseek',
    label: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    contextWindowLimit: 65536,
    maxOutputTokens: 8192,
    enabled: true,
    ...overrides,
  };
}

interface Guarded {
  store: ModelSettingsStore;
  secret: TestBackend;
  audit: ReturnType<typeof createMemoryAuditSink>;
  engine: EnterprisePolicyEngine;
}

/**
 * 组装"注入策略引擎"的 store。
 * seed=true 时先写入一条端点、再装载策略——对应真实时序：端点先存在，管理员后下发锁。
 * 反过来（先装策略再播种）连播种都会被守卫判拒，那正是判据一在生效，不是夹具要的场景。
 */
async function storeOf(rules: Array<Record<string, unknown>>, seed = false): Promise<Guarded> {
  const engine = new EnterprisePolicyEngine({ now: () => T0, trustUnsigned: true });
  const secret = memorySecret();
  const audit = createMemoryAuditSink();
  let tick = 1;
  const store = new ModelSettingsStore({
    secret,
    audit,
    now: () => ++tick,
    newId: () => `audit-${tick}`,
    policy: engine,
  });
  if (seed) await store.upsert(inputOf());
  await engine.install({ policyVersion: 'p-1', issuedAt: T0, rules });
  return { store, secret, audit, engine };
}

function rule(key: string, value: unknown, locked: boolean): Record<string, unknown> {
  return { key, value, locked };
}

describe('判据一：锁定项本地修改 100% 拒绝', () => {
  it('锁定端点：改配置被拒、记录不变、审计留痕', async () => {
    const { store, audit } = await storeOf(
      [rule(endpointLockKey('dep.deepseek'), true, true)],
      true,
    );
    await expect(store.upsert(inputOf({ model: 'deepseek-reasoner' }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    expect(store.get('dep.deepseek')?.model).toBe('deepseek-chat');
    const denial = audit.list().at(-1);
    expect(denial).toMatchObject({
      action: 'policy.lock.denied',
      result: 'rejected',
      endpointId: 'dep.deepseek',
      policyKey: 'model.endpoint.dep.deepseek',
      policyVersion: 'p-1',
    });
  });

  it('锁定端点：只带 apiKey 的写入同样被拒，且密钥一个字节都没落库', async () => {
    const { store, secret, audit } = await storeOf(
      [rule(endpointLockKey('dep.deepseek'), true, true)],
      true,
    );
    await expect(store.upsert(inputOf({ apiKey: SECRET }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    expect(secret.values.size).toBe(0);
    expect(audit.list().at(-1)?.action).toBe('policy.lock.denied');
    expect(JSON.stringify(audit.list()).includes(SECRET)).toBe(false);
  });

  it('锁定端点：删除也被拒（否则"删掉再建"就是绕过口）', async () => {
    const { store, audit } = await storeOf(
      [rule(endpointLockKey('dep.deepseek'), true, true)],
      true,
    );
    await expect(store.remove('dep.deepseek')).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    expect(store.get('dep.deepseek')).toBeDefined();
    expect(audit.list().at(-1)?.action).toBe('policy.lock.denied');
  });

  it('运行时改写内部成员撤不掉锁：守卫不建立在 TS private 上（反例探针 P1/P7 固化）', async () => {
    const { store, engine, secret } = await storeOf(
      [rule(endpointLockKey('dep.deepseek'), true, true)],
      true,
    );
    // TS `private` 只存在于类型层：方括号/宽化视图在运行时可达，因此内部成员一律用 ES `#`。
    // 这里刻意用宽化视图重放攻击面，断言"改了也不生效"，而不是断言"访问不到"（访问得到，但改的是无关属性）。
    const storeHole = store as unknown as Record<string, unknown>;
    storeHole['policy'] = null;
    storeHole['records'] = new Map<string, unknown>();
    const engineHole = engine as unknown as Record<string, unknown>;
    engineHole['rules'] = new Map<string, unknown>();
    engineHole['document'] = null;
    expect(store.policyProtected).toBe(true);
    expect(engine.lockFor(endpointLockKey('dep.deepseek'))).not.toBeNull();
    await expect(store.upsert(inputOf({ apiKey: SECRET }))).rejects.toBeInstanceOf(SettingsError);
    await expect(store.remove('dep.deepseek')).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    expect(secret.values.size).toBe(0);
    expect(store.get('dep.deepseek')?.model).toBe('deepseek-chat');
  });

  it('未锁定的端点照常可写：锁是逐键判定，不是一刀切禁用', async () => {
    const { store } = await storeOf([rule(endpointLockKey('dep.other'), true, true)], true);
    await expect(store.upsert(inputOf({ model: 'deepseek-reasoner' }))).resolves.toMatchObject({
      model: 'deepseek-reasoner',
    });
  });

  it('allowCustom 被锁为 false：本地新建端点被拒', async () => {
    const { store, audit } = await storeOf([rule('model.endpoint.allowCustom', false, true)]);
    await expect(store.upsert(inputOf({ endpointId: 'dep.byo' }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
    expect(store.get('dep.byo')).toBeUndefined();
    expect(audit.list().at(-1)?.action).toBe('policy.lock.denied');
  });

  it('allowCustom 未锁但企业值为 false：取更严格值 ⇒ 仍然不允许新建', async () => {
    const { store } = await storeOf([rule('model.endpoint.allowCustom', false, false)]);
    await expect(store.upsert(inputOf({ endpointId: 'dep.byo' }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-CUSTOM-DISABLED',
    });
  });

  it('主机白名单外的端点被拒（含"看起来更宽松"的自建 https 端点）', async () => {
    const { store } = await storeOf([
      rule('model.endpoint.allowedHosts', ['llm.corp.example'], false),
    ]);
    await expect(store.upsert(inputOf())).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-HOST-NOT-ALLOWED',
    });
    await expect(
      store.upsert(inputOf({ baseUrl: 'https://llm.corp.example/v1' })),
    ).resolves.toMatchObject({ endpointId: 'dep.deepseek' });
  });

  it('并发两次写同一锁定项：两条都被拒，没有一条抢到前面落盘', async () => {
    const { store, secret } = await storeOf(
      [rule(endpointLockKey('dep.deepseek'), true, true)],
      true,
    );
    const results = await Promise.allSettled([
      store.upsert(inputOf({ model: 'first' })),
      store.upsert(inputOf({ model: 'second', apiKey: SECRET })),
    ]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(store.get('dep.deepseek')?.model).toBe('deepseek-chat');
    expect(secret.values.size).toBe(0);
  });

  it('策略装载失败不会解锁既有锁定（坏文档不能当撤锁工具）', async () => {
    const { store, engine } = await storeOf(
      [rule(endpointLockKey('dep.deepseek'), true, true)],
      true,
    );
    await expect(
      engine.install({ policyVersion: 'p-2', issuedAt: T0 + 1, rules: [{ key: 'ghost' }] }),
    ).rejects.toBeInstanceOf(SettingsError);
    await expect(store.remove('dep.deepseek')).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
  });
});

describe('判据二：冲突取更严格值', () => {
  it('企业上限更严格：落库值取企业值，并留下 merge 审计', async () => {
    const { store, audit } = await storeOf([rule('model.contextWindowLimit.max', 32768, false)]);
    const record = await store.upsert(
      inputOf({ contextWindowLimit: 131072, maxOutputTokens: 16384 }),
    );
    expect(record.contextWindowLimit).toBe(32768);
    const merge = audit.list().find((event) => event.action === 'policy.merge.applied');
    expect(merge?.changes).toEqual([{ field: 'contextWindowLimit', from: '131072', to: '32768' }]);
    expect(merge).toMatchObject({
      policyKey: 'model.contextWindowLimit.max',
      policyVersion: 'p-1',
    });
  });

  it('本地值更严格：保留本地值，且不产生 merge 审计', async () => {
    const { store, audit } = await storeOf([rule('model.contextWindowLimit.max', 131072, false)]);
    const record = await store.upsert(inputOf({ contextWindowLimit: 32768 }));
    expect(record.contextWindowLimit).toBe(32768);
    expect(audit.list().some((event) => event.action === 'policy.merge.applied')).toBe(false);
  });

  it('两个上限同时命中：字段逐个改写', async () => {
    const { store } = await storeOf([
      rule('model.contextWindowLimit.max', 65536, false),
      rule('model.maxOutputTokens.max', 4096, false),
    ]);
    const record = await store.upsert(
      inputOf({ contextWindowLimit: 131072, maxOutputTokens: 8192 }),
    );
    expect(record).toMatchObject({ contextWindowLimit: 65536, maxOutputTokens: 4096 });
  });

  it('上限锁死某项时改写请求被拒而不是被改写', async () => {
    const { store } = await storeOf([rule('model.contextWindowLimit.max', 32768, true)]);
    await expect(store.upsert(inputOf({ contextWindowLimit: 131072 }))).rejects.toMatchObject({
      code: 'SETTINGS-POLICY-LOCKED',
    });
  });

  it('企业值与本地值合不出自洽配置时拒绝写入（不留下不自洽记录）', async () => {
    const { store } = await storeOf([rule('model.contextWindowLimit.max', 32768, false)]);
    await expect(
      store.upsert(inputOf({ contextWindowLimit: 131072, maxOutputTokens: 60000 })),
    ).rejects.toMatchObject({ code: 'SETTINGS-POLICY-UNSATISFIABLE' });
    expect(store.get('dep.deepseek')).toBeUndefined();
  });

  it('未注入策略引擎的实例不受约束：装配与否是唯一区分点，不留"注入了但可绕过"的缝', async () => {
    const secret = memorySecret();
    const audit = createMemoryAuditSink();
    const store = new ModelSettingsStore({ secret, audit, now: () => 1, newId: () => 'a' });
    expect(store.policyProtected).toBe(false);
    await expect(store.upsert(inputOf())).resolves.toMatchObject({ endpointId: 'dep.deepseek' });
  });
});
