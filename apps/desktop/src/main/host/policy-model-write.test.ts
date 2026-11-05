/**
 * 企业策略锁 × 自定义模型写入面（`model.save` / `model.remove`）端到端（spec/34 F-SET-06）。
 *
 * 覆盖 TC-SET-06-A 盖不住的那一半：BYO 端点的新建/改写/删除是**另一条独立落盘路径**，
 * 只把 `settings.set` 接上守卫等于留一条"改不了配置但能整条重建"的后门。
 * 这里断言三件可复核的事：拒（错误码 + 磁盘/密钥零变化）、放（未锁定项照常可写）、记（审计落链）。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { isAppError, modelRemove, modelSave } from '@aster/contracts';
import type { AccountLicense, ModelSaveInput } from '@aster/contracts';

import {
  createUserEndpointStore,
  createModelSettingsHost,
  type UserEndpointRecord,
} from './model-settings-host.js';
import { assembleEnterprisePolicy } from '../services/enterprise-policy-assembly.js';
import type { SecretMetadata, SecretStore } from '../services/settings/secret-types.js';
import { verifyAuditFile } from '../audit/local-audit.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const CLOCK = 1_700_000_000_000;
const clock = { now: (): number => CLOCK };
const USER_ID = 'user-0000abcd';
const PRESET_ID = 'preset-1';
const SECRET = 'sk-corp-0123456789abcdef';
const ALLOW: readonly AccountLicense[] = [
  {
    resourceType: 'model.custom',
    resourceId: 'byo',
    label: '自定义模型（BYO）',
    effect: 'allow',
    reason: null,
  },
];

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function recordingSecrets(): { store: SecretStore; puts: string[]; deletes: string[] } {
  const entries = new Map<string, string>();
  const puts: string[] = [];
  const deletes: string[] = [];
  const meta = (id: string, plaintext: string): SecretMetadata => ({
    id,
    keyRef: `safeStorage://key/${id}`,
    algorithm: 'aes-256-gcm-safeStorage',
    backend: 'test',
    fingerprint: 'f',
    updatedAt: CLOCK,
    bytes: plaintext.length,
  });
  return {
    puts,
    deletes,
    store: {
      async put(id, plaintext) {
        puts.push(id);
        entries.set(id, plaintext);
        return { ok: true, value: meta(id, plaintext) };
      },
      async get(id) {
        return { ok: true, value: entries.get(id) ?? null };
      },
      async rotate(id, plaintext) {
        puts.push(id);
        entries.set(id, plaintext);
        return { ok: true, value: { metadata: meta(id, plaintext), rotated: true } };
      },
      async delete(id) {
        deletes.push(id);
        return { ok: true, value: { deleted: entries.delete(id) } };
      },
      async list() {
        return {
          ok: true,
          value: [...entries.entries()].map(([id, plaintext]) => meta(id, plaintext)),
        };
      },
    },
  };
}

interface Harness {
  readonly host: ReturnType<typeof createModelSettingsHost>;
  readonly dir: string;
  readonly auditFile: string;
  readonly secrets: ReturnType<typeof recordingSecrets>;
  readonly protectedState: string;
}

/**
 * 装配方式与组合根一致：文档 → `assembleEnterprisePolicy` → 一个守卫实例 → 注入 save/remove。
 * `rules` 为空数组即"策略已生效但没锁任何端点"，用来证明未锁定项仍可写。
 */
async function harness(
  rules: ReadonlyArray<{ key: string; value: unknown; locked: boolean }>,
  options: {
    readonly seed?: readonly UserEndpointRecord[];
    readonly trustUnsigned?: boolean;
  } = {},
): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-policy-model-'));
  dirs.push(dir);
  const auditFile = path.join(dir, 'settings-audit.jsonl');
  const assembly = await assembleEnterprisePolicy({
    document: { policyVersion: 'p-model-1', issuedAt: CLOCK, rules },
    auditFile,
    clock,
    storageMode: 'system-keychain',
    trustUnsigned: options.trustUnsigned ?? true,
  });

  const store = createUserEndpointStore({ dir, clock });
  if (options.seed !== undefined) {
    await writeFile(
      path.join(dir, 'user-endpoints.json'),
      JSON.stringify({ version: 1, records: options.seed }),
      'utf8',
    );
  }
  await store.prime();
  const secrets = recordingSecrets();
  const host = createModelSettingsHost({
    store,
    secrets: secrets.store,
    clock,
    auditFile: path.join(dir, 'host-audit.jsonl'),
    profile: 'dev',
    allowlist: new Set<string>(),
    presetIds: async () => [PRESET_ID],
    currentSelection: async () => USER_ID,
    selectModel: async () => undefined,
    licenses: async () => ALLOW,
    verify: async () => undefined,
    newId: () => USER_ID,
    policy: assembly.guard,
  });
  return { host, dir, auditFile, secrets, protectedState: assembly.protectedState };
}

function seededRecord(overrides: Partial<UserEndpointRecord> = {}): UserEndpointRecord {
  return {
    endpointId: USER_ID,
    label: '内网模型',
    provider: 'openai-compatible',
    baseUrl: 'https://llm.corp.example/v1',
    fullUrl: false,
    model: 'corp-chat',
    contextWindowLimit: 32_768,
    maxOutputTokens: 2_048,
    enabled: true,
    createdAt: CLOCK,
    updatedAt: CLOCK,
    ...overrides,
  };
}

async function recordsOf(dir: string): Promise<readonly UserEndpointRecord[]> {
  const parsed = JSON.parse(
    await readFile(path.join(dir, 'user-endpoints.json'), 'utf8').catch(() => '{"records":[]}'),
  ) as { records: UserEndpointRecord[] };
  return parsed.records;
}

/** 拒绝必须真发生：成功时直接判失败，而不是让后续断言空跑 */
async function rejected(
  promise: Promise<unknown>,
): Promise<{ code: string; reason: string | undefined }> {
  const outcome = await promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (outcome.ok) throw new Error('期望被企业策略拒绝，实际写入成功');
  expect(isAppError(outcome.error)).toBe(true);
  const appError = outcome.error as { code: string; details?: { reason?: string } };
  return { code: appError.code, reason: appError.details?.reason };
}

function saveInput(overrides: Partial<ModelSaveInput> = {}): ModelSaveInput {
  return {
    mode: 'create',
    label: '内网模型',
    provider: 'openai-compatible',
    baseUrl: 'https://llm.corp.example/v1',
    model: 'corp-chat',
    apiKey: SECRET,
    contextWindowLimit: 32_768,
    maxOutputTokens: 2_048,
    ...overrides,
  };
}

function saveRequest(input: ModelSaveInput): { traceId: string; input: ModelSaveInput } {
  return modelSave.request.parse({ traceId: TRACE_ID, input });
}

describe('判据一：锁定端点在 BYO 写入面上同样 100% 拒绝', () => {
  it('更新锁定端点：错误码稳定、磁盘记录不变、一个密钥字节都没落', async () => {
    const target = await harness(
      [{ key: `model.endpoint.${USER_ID}`, value: true, locked: true }],
      {
        seed: [seededRecord()],
      },
    );
    const denial = await rejected(
      target.host.save(
        saveRequest(saveInput({ mode: 'update', endpointId: USER_ID, model: 'changed-model' })),
        new AbortController().signal,
      ),
    );
    expect(denial.code).toBe('ASTER-SETTINGS-INVALID');
    expect(denial.reason).toBe('policy-locked');
    const [record] = await recordsOf(target.dir);
    expect(record?.model).toBe('corp-chat');
    expect(target.secrets.puts).toEqual([]);
  });

  it('删除锁定端点：记录与密钥都原样保留（堵住"删掉再重建"的绕过口）', async () => {
    const target = await harness(
      [{ key: `model.endpoint.${USER_ID}`, value: true, locked: true }],
      {
        seed: [seededRecord()],
      },
    );
    const request = modelRemove.request.parse({
      traceId: TRACE_ID,
      input: { endpointId: USER_ID },
    });
    const denial = await rejected(target.host.remove(request, new AbortController().signal));
    expect(denial.reason).toBe('policy-locked');
    expect((await recordsOf(target.dir)).map((record) => record.endpointId)).toEqual([USER_ID]);
    expect(target.secrets.deletes).toEqual([]);
  });

  it('allowCustom 取更严格值 false：新建被拒且拒在落盘之前', async () => {
    const target = await harness([
      { key: 'model.endpoint.allowCustom', value: false, locked: false },
    ]);
    const denial = await rejected(
      target.host.save(saveRequest(saveInput()), new AbortController().signal),
    );
    expect(denial.reason).toBe('policy-custom-disabled');
    expect(await recordsOf(target.dir)).toEqual([]);
    expect(target.secrets.puts).toEqual([]);
  });
});

describe('判据二：冲突取更严格值真的落盘，不是只写在提示里', () => {
  it('企业 context 上界更严格：落盘记录被收紧，且留 policy.merge.applied 审计', async () => {
    const target = await harness([
      { key: 'model.contextWindowLimit.max', value: 16_384, locked: false },
    ]);
    await target.host.save(
      saveRequest(saveInput({ contextWindowLimit: 32_768 })),
      new AbortController().signal,
    );
    const [record] = await recordsOf(target.dir);
    expect(record?.contextWindowLimit).toBe(16_384);
    const audit = await readFile(target.auditFile, 'utf8');
    expect(audit).toContain('policy.merge.applied');
    expect(audit).toContain('model.contextWindowLimit.max');
    expect(audit).toContain('p-model-1');
  });

  it('主机白名单：不在组织名单内的端点被拒，错误码与端点锁可区分', async () => {
    const target = await harness([
      { key: 'model.endpoint.allowedHosts', value: ['llm.corp.example'], locked: false },
    ]);
    const denial = await rejected(
      target.host.save(
        saveRequest(saveInput({ baseUrl: 'https://other.example/v1' })),
        new AbortController().signal,
      ),
    );
    expect(denial.reason).toBe('policy-host-not-allowed');
    expect(await recordsOf(target.dir)).toEqual([]);
  });
});

describe('未锁定项照常可写（防止"全都不能写"式蒙绿）', () => {
  it('策略已生效但没锁任何键：新建与更新都照常落盘', async () => {
    const target = await harness([]);
    await target.host.save(saveRequest(saveInput()), new AbortController().signal);
    expect((await recordsOf(target.dir)).map((record) => record.endpointId)).toEqual([USER_ID]);
    expect(target.secrets.puts).toEqual([`api-key.${USER_ID}`]);

    const updated = await target.host.save(
      saveRequest(saveInput({ mode: 'update', endpointId: USER_ID, model: 'corp-chat-2' })),
      new AbortController().signal,
    );
    expect(updated.model.model).toBe('corp-chat-2');
  });

  it('锁定别的端点不影响本端点：update 走通并落盘', async () => {
    const target = await harness(
      [{ key: 'model.endpoint.user-11111111', value: true, locked: true }],
      {
        seed: [seededRecord()],
      },
    );
    await target.host.save(
      saveRequest(saveInput({ mode: 'update', endpointId: USER_ID, model: 'corp-chat-3' })),
      new AbortController().signal,
    );
    const [record] = await recordsOf(target.dir);
    expect(record?.model).toBe('corp-chat-3');
  });
});

describe('fail-closed 与审计', () => {
  it('带签名但未注入校验器 ⇒ 整份文档拒装载 ⇒ 写入面一律拒（fail-closed）', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-policy-model-fail-'));
    dirs.push(dir);
    const auditFile = path.join(dir, 'settings-audit.jsonl');
    const assembly = await assembleEnterprisePolicy({
      document: {
        policyVersion: 'p-signed-1',
        issuedAt: CLOCK,
        rules: [{ key: `model.endpoint.${USER_ID}`, value: true, locked: true }],
        signature: { alg: 'ed25519', keyId: 'org-key', value: 'AAAAAADAAAAAAAAAAAAAAA' },
      },
      auditFile,
      clock,
      storageMode: 'system-keychain',
    });
    expect(assembly.protectedState).toBe('policy-unavailable');
    expect(assembly.installErrorCode).toBe('SETTINGS-POLICY-UNVERIFIED');

    const store = createUserEndpointStore({ dir, clock });
    await store.prime();
    const failSecrets = recordingSecrets();
    const host = createModelSettingsHost({
      store,
      secrets: failSecrets.store,
      clock,
      auditFile: path.join(dir, 'host-audit.jsonl'),
      profile: 'dev',
      allowlist: new Set<string>(),
      presetIds: async () => [PRESET_ID],
      currentSelection: async () => null,
      selectModel: async () => undefined,
      licenses: async () => ALLOW,
      verify: async () => undefined,
      newId: () => USER_ID,
      policy: assembly.guard,
    });
    const denial = await rejected(
      host.save(saveRequest(saveInput()), new AbortController().signal),
    );
    expect(denial.reason).toBe('policy-uncomparable');
    expect(await recordsOf(dir)).toEqual([]);
    expect(failSecrets.puts).toEqual([]);
    expect(await readFile(auditFile, 'utf8')).toContain('policy.lock.denied');
  });

  it('拒绝逐条落进哈希链审计，可用既有 verifyAuditFile 复核', async () => {
    const target = await harness(
      [{ key: `model.endpoint.${USER_ID}`, value: true, locked: true }],
      {
        seed: [seededRecord()],
      },
    );
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await rejected(
        target.host.save(
          saveRequest(saveInput({ mode: 'update', endpointId: USER_ID })),
          new AbortController().signal,
        ),
      );
    }
    const lines = (await readFile(target.auditFile, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.includes('"policy.lock.denied"'))).toBe(true);
    expect(verifyAuditFile(target.auditFile).valid).toBe(true);
    // 明文密钥不得出现在任何审计行里
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('未注入守卫（无后台单机部署）：写入面保持原样可写', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-policy-model-off-'));
    dirs.push(dir);
    const store = createUserEndpointStore({ dir, clock });
    await store.prime();
    const secrets = recordingSecrets();
    const host = createModelSettingsHost({
      store,
      secrets: secrets.store,
      clock,
      auditFile: path.join(dir, 'host-audit.jsonl'),
      profile: 'dev',
      allowlist: new Set<string>(),
      presetIds: async () => [PRESET_ID],
      currentSelection: async () => null,
      selectModel: async () => undefined,
      licenses: async () => ALLOW,
      newId: () => USER_ID,
    });
    await host.save(saveRequest(saveInput()), new AbortController().signal);
    expect((await recordsOf(dir)).map((record) => record.endpointId)).toEqual([USER_ID]);
    expect(secrets.puts).toEqual([`api-key.${USER_ID}`]);
  });
});
