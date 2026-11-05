/**
 * 企业策略锁 × 真实写路径（`settings.set`）端到端（spec/34 F-SET-06）。
 *
 * 与 `packages/settings/test/policy-gate.test.ts` 的分工：那条只证明守卫本身会拒；
 * 本文件证明**应用真的把守卫接在了会落盘的那条路径上**——
 * 文档经装配层注入、拒绝经 IPC 适配层出契约错误码、被拒事实真进 `settings-audit.jsonl`。
 * 这正是 TC-SET-06-A 的库级断言盖不住的缺口（锁定项此前仍可被本地改写）。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { isAppError, settingsSet, type SettingsSetInput } from '@aster/contracts';
import { PolicyDeniedError } from '@aster/settings';

import {
  SettingsInvalidError,
  createApiKeySettings,
  createSettingsHostAdapter,
} from './settings/api-key-settings.js';
import type { ApiKeySettings } from './settings/api-key-settings.js';
import { assembleEnterprisePolicy } from './enterprise-policy-assembly.js';
import type { SecretMetadata, SecretStore } from './settings/secret-types.js';
import { verifyAuditFile } from '../audit/local-audit.js';

const CLOCK = 1_700_000_000_000;
const clock = { now: (): number => CLOCK };
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const SECRET = 'sk-locked-0123456789abcdef';
/** 部署预置清单里同时存在"被组织锁定"和"未锁定"两个端点，用于证明锁不是全局禁写 */
const LOCKED_ID = 'ep-locked';
const FREE_ID = 'ep-free';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-policy-write-'));
  dirs.push(dir);
  return dir;
}

/** 部署预置的授权端点清单（用户侧只读） */
async function seedAuthorized(dir: string, endpointIds: readonly string[]): Promise<void> {
  const records = endpointIds.map((endpointId) => ({
    endpointId,
    label: `端点 ${endpointId}`,
    provider: 'deepseek' as const,
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    contextWindowLimit: 64_000,
    maxOutputTokens: 8_192,
    enabled: true,
    secretStorageMode: 'system-keychain' as const,
    updatedAt: CLOCK,
  }));
  await writeFile(
    path.join(dir, 'model-endpoints.json'),
    JSON.stringify({ version: 1, records }),
    'utf8',
  );
}

/** 记账型密钥仓库：断言"被拒的写入连一个字节都没落到密钥存储" */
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

function policyDocument(
  rules: ReadonlyArray<{ key: string; value: unknown; locked: boolean }>,
): Record<string, unknown> {
  return { policyVersion: 'p-write-1', issuedAt: CLOCK, rules };
}

const LOCKED_RULE = [{ key: `model.endpoint.${LOCKED_ID}`, value: true, locked: true }];

interface Setup {
  readonly service: ApiKeySettings;
  readonly adapter: ReturnType<typeof createSettingsHostAdapter>;
  readonly secrets: ReturnType<typeof recordingSecrets>;
  readonly auditFile: string;
  readonly protectedState: string;
  readonly installErrorCode: string | null;
}

/**
 * 走真实装配：文档 → assembleEnterprisePolicy → 注入 createApiKeySettings。
 * 装配层是唯一能决定"受不受治理"的地方，这里不复制它的判断。
 */
async function setup(options: {
  readonly rules?: ReadonlyArray<{ key: string; value: unknown; locked: boolean }>;
  readonly document?: boolean;
  readonly trustUnsigned?: boolean;
}): Promise<Setup> {
  const dir = await makeDir();
  await seedAuthorized(dir, [LOCKED_ID, FREE_ID]);
  const auditFile = path.join(dir, 'settings-audit.jsonl');
  const assembly = await assembleEnterprisePolicy({
    ...(options.document === false
      ? {}
      : { document: policyDocument(options.rules ?? LOCKED_RULE) }),
    auditFile,
    clock,
    storageMode: 'system-keychain',
    trustUnsigned: options.trustUnsigned ?? true,
  });
  const secrets = recordingSecrets();
  const service = createApiKeySettings({
    dir,
    secrets: secrets.store,
    clock,
    secretStorageMode: 'system-keychain',
    allowApiKey: true,
    policy: assembly.guard,
  });
  return {
    service,
    adapter: createSettingsHostAdapter(service),
    secrets,
    auditFile,
    protectedState: assembly.protectedState,
    installErrorCode: assembly.installErrorCode,
  };
}

/** 取拒绝原因；成功时直接失败，避免"没拒但断言没跑到"的假绿 */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  const outcome = await promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (outcome.ok) throw new Error('期望写入被企业策略拒绝，实际成功');
  return outcome.error;
}

async function setViaIpc(
  setupOf: Setup,
  input: { endpointId?: string; apiKey?: string },
): Promise<unknown> {
  const request = settingsSet.request.parse({ traceId: TRACE_ID, input });
  return failure(setupOf.adapter.set(request, new AbortController().signal));
}

describe('判据一：锁定项的本地写在真实路径上被拒', () => {
  it('装配生效：注入文档后 protectedState 为 policy-active', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    expect(target.protectedState).toBe('policy-active');
    expect(target.installErrorCode).toBe(null);
  });

  it('锁定端点写 Key：IPC 出口是契约 AppError，details.reason 稳定为 policy-locked', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    const error = await setViaIpc(target, { endpointId: LOCKED_ID, apiKey: SECRET });
    expect(isAppError(error)).toBe(true);
    expect((error as { code: string }).code).toBe('ASTER-SETTINGS-INVALID');
    expect((error as { details?: Record<string, unknown> }).details).toMatchObject({
      reason: 'policy-locked',
      policyCode: 'SETTINGS-POLICY-LOCKED',
      policyKey: `model.endpoint.${LOCKED_ID}`,
      policyVersion: 'p-write-1',
    });
    // 拒绝必须发生在任何密钥写入之前
    expect(target.secrets.puts).toEqual([]);
  });

  it('服务层错误类型可判别且不泄漏明文；错误体不含 Key 与绝对路径', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    const error = await failure(target.service.set({ endpointId: LOCKED_ID, apiKey: SECRET }));
    expect(error).toBeInstanceOf(PolicyDeniedError);
    expect((error as PolicyDeniedError).code).toBe('SETTINGS-POLICY-LOCKED');
    // 拒绝原因面向用户，只能出现策略标签；密钥与工作目录绝对路径一律不得出现（AGENTS §4.7）
    const text = JSON.stringify(error);
    expect(text).not.toContain(SECRET);
    expect(text).not.toMatch(/\/(Users|home|private|var)\//);
  });

  it('锁定端点的密钥删除同样被拒，且已存密钥原样保留', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    await target.service.set({ endpointId: FREE_ID, apiKey: 'sk-free-0123456789abcdef' });
    const error = await failure(target.service.deleteApiKey(LOCKED_ID));
    expect((error as PolicyDeniedError).code).toBe('SETTINGS-POLICY-LOCKED');
    expect(target.secrets.deletes).toEqual([]);
  });
});

describe('未锁定项照常可写（防止把产品改成"全都不能写"来蒙绿）', () => {
  it('未锁定端点写 Key：照常落密钥并返回 keyRef', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    const written = await target.service.set({
      endpointId: FREE_ID,
      apiKey: 'sk-free-0123456789abcdef',
    });
    expect(written.keyRef).toContain('safeStorage://');
    expect(target.secrets.puts).toEqual([`api-key.${FREE_ID}`]);
  });

  it('选择锁定端点作为当前模型不算"改写它"：必须仍然可写', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    const written = await target.service.set({ endpointId: LOCKED_ID });
    expect(written.preferences.modelId).toBe(LOCKED_ID);
    // 只读偏好写入不触碰密钥存储
    expect(target.secrets.puts).toEqual([]);
  });

  it('偏好写入（主题/授权档位）不在策略键表内：不受模型端点锁影响', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    const written = await target.service.set({
      preferences: { theme: 'dark', permissionTier: 'trusted' },
    });
    expect(written.preferences.theme).toBe('dark');
  });

  it('运维字段的既有拒绝语义不受影响：仍走 SettingsInvalidError，不改码', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    const smuggled = {
      endpointId: FREE_ID,
      baseUrl: 'https://evil.example',
    } as unknown as SettingsSetInput;
    const error = await failure(target.service.set(smuggled));
    expect(error).toBeInstanceOf(SettingsInvalidError);
  });
});

describe('fail-closed：策略不可用不等于没有策略', () => {
  it('未签文档且未声明可信 ⇒ 装载失败 ⇒ 装配状态 policy-unavailable ⇒ 写被拒', async () => {
    const target = await setup({ rules: LOCKED_RULE, trustUnsigned: false });
    expect(target.protectedState).toBe('policy-unavailable');
    expect(target.installErrorCode).toBe('SETTINGS-POLICY-UNSIGNED');
    const error = await setViaIpc(target, { endpointId: FREE_ID, apiKey: SECRET });
    expect((error as { details?: { reason?: string } }).details?.reason).toBe(
      'policy-uncomparable',
    );
    expect((error as { details?: { policyCode?: string } }).details?.policyCode).toBe(
      'SETTINGS-POLICY-UNCOMPARABLE',
    );
    expect(target.secrets.puts).toEqual([]);
  });

  it('文档结构非法（未登记策略键）⇒ 整份拒绝后仍然拒写', async () => {
    const dir = await makeDir();
    await seedAuthorized(dir, [LOCKED_ID]);
    const assembly = await assembleEnterprisePolicy({
      document: policyDocument([{ key: 'ghost.key', value: true, locked: true }]),
      auditFile: path.join(dir, 'settings-audit.jsonl'),
      clock,
      storageMode: 'system-keychain',
      trustUnsigned: true,
    });
    expect(assembly.protectedState).toBe('policy-unavailable');
    expect(assembly.installErrorCode).toBe('SETTINGS-POLICY-INVALID');
    const service = createApiKeySettings({
      dir,
      secrets: recordingSecrets().store,
      clock,
      secretStorageMode: 'system-keychain',
      allowApiKey: true,
      policy: assembly.guard,
    });
    const error = await failure(service.set({ endpointId: LOCKED_ID, apiKey: SECRET }));
    expect((error as PolicyDeniedError).code).toBe('SETTINGS-POLICY-UNCOMPARABLE');
  });

  it('完全没注入文档（无后台的单机部署）⇒ 不接策略、照常可写', async () => {
    const target = await setup({ document: false });
    expect(target.protectedState).toBe('policy-not-configured');
    const written = await target.service.set({ endpointId: LOCKED_ID, apiKey: SECRET });
    expect(written.keyRef).toContain('safeStorage://');
  });
});

describe('审计：被拒事实必须可复核，且不泄漏明文', () => {
  it('拒绝事件落 settings-audit.jsonl 并保持哈希链完整', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    await setViaIpc(target, { endpointId: LOCKED_ID, apiKey: SECRET });
    const lines = (await readFile(target.auditFile, 'utf8')).trim().split('\n');
    const denial = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(denial).toHaveLength(1);
    expect(denial[0]).toMatchObject({
      action: 'policy.lock.denied',
      result: 'rejected',
      endpointId: LOCKED_ID,
      policyKey: `model.endpoint.${LOCKED_ID}`,
      policyVersion: 'p-write-1',
      actor: 'local-user',
    });
    expect(verifyAuditFile(target.auditFile).valid).toBe(true);
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('多次拒绝逐条留痕：审计条数与拒绝次数一致，不缺记也不重复', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await setViaIpc(target, { endpointId: LOCKED_ID, apiKey: SECRET });
    }
    const lines = (await readFile(target.auditFile, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.includes('"policy.lock.denied"'))).toBe(true);
  });

  it('成功写入不产生策略审计：避免"看着被治理、其实没发生"', async () => {
    const target = await setup({ rules: LOCKED_RULE });
    await target.service.set({ endpointId: FREE_ID, apiKey: 'sk-free-0123456789abcdef' });
    const exists = await readFile(target.auditFile, 'utf8').catch(() => null);
    expect(exists === null || exists.includes('policy.lock.denied')).toBe(false);
  });
});
