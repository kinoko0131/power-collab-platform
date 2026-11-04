/**
 * 自定义模型写入面（`model.save` / `model.remove`）行为测试。
 *
 * 覆盖顺序：许可 → ID/冲突 → 白名单 → 上限 → verify → 密钥 → 落盘 → 审计；
 * 以及删除时的密钥优先、三种回落与"添加后真的走自定义端点"的端到端判据。
 * mock 模型服务通过 Transport 注入点模拟（与 `@aster/model-provider` 的唯一可替换边界一致）。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isAppError,
  type AccountLicense,
  type ModelSaveInput,
  type ModelSaveResult,
} from '@aster/contracts';
import type { ProviderRequest, Transport, TransportResponse } from '@aster/model-provider';

import { createModelHost } from './model-host.js';
import {
  createModelSettingsHost,
  createUserEndpointStore,
  type ModelSettingsHost,
  type UserEndpointStore,
  type VerifyDraft,
} from './model-settings-host.js';
import type { SecretMetadata, SecretStore } from '../services/settings/secret-types.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-user-0123456789';
const PRESET_KEY = 'sk-preset-0123456789';
const PRESET_ID = 'preset-1';
const USER_ID = 'user-0123abcd';
const CLOCK_START = 1_700_000_000_000;

const ALLOW: readonly AccountLicense[] = [
  {
    resourceType: 'model.custom',
    resourceId: 'byo',
    label: '自定义模型（BYO）',
    effect: 'allow',
    reason: null,
  },
];

const USER_INPUT: ModelSaveInput = {
  mode: 'create',
  label: '内网模型',
  provider: 'openai-compatible',
  baseUrl: 'https://llm.corp.example/v1',
  model: 'corp-chat',
  apiKey: KEY,
  contextWindowLimit: 32_768,
  maxOutputTokens: 2_048,
};

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** 内存密钥仓库：可注入删除/写入失败，用于验证"失败即中止" */
function secretStore(options: { failDelete?: boolean; failPut?: boolean } = {}): {
  readonly store: SecretStore;
  readonly entries: Map<string, string>;
} {
  const entries = new Map<string, string>();
  const meta = (id: string, plaintext: string): SecretMetadata => ({
    id,
    keyRef: `safeStorage://key/${id}`,
    algorithm: 'aes-256-gcm-safeStorage',
    backend: 'test',
    fingerprint: 'f',
    updatedAt: 1,
    bytes: plaintext.length,
  });
  const store: SecretStore = {
    async put(id, plaintext) {
      if (options.failPut === true) {
        return { ok: false, code: 'ASTER-SECRET-UNAVAILABLE', message: '不可写', retryable: false };
      }
      entries.set(id, plaintext);
      return { ok: true, value: meta(id, plaintext) };
    },
    async get(id) {
      return { ok: true, value: entries.get(id) ?? null };
    },
    async rotate(id, plaintext) {
      entries.set(id, plaintext);
      return { ok: true, value: { metadata: meta(id, plaintext), rotated: true } };
    },
    async delete(id) {
      if (options.failDelete === true) {
        return { ok: false, code: 'ASTER-SECRET-DECRYPT', message: '不可删', retryable: false };
      }
      return { ok: true, value: { deleted: entries.delete(id) } };
    },
    async list() {
      return {
        ok: true,
        value: [...entries.entries()].map(([id, plaintext]) => meta(id, plaintext)),
      };
    },
  };
  return { store, entries };
}

interface Harness {
  readonly host: ModelSettingsHost;
  readonly store: UserEndpointStore;
  readonly entries: Map<string, string>;
  readonly selects: (string | null)[];
  readonly verifyCalls: VerifyDraft[];
  readonly dir: string;
  current(): string | null;
}

async function harness(
  over: {
    readonly licenses?: () => Promise<readonly AccountLicense[]>;
    readonly presets?: readonly string[];
    readonly current?: string | null;
    readonly secrets?: ReturnType<typeof secretStore>;
    readonly verify?: (draft: VerifyDraft, traceId: string, signal: AbortSignal) => Promise<void>;
    readonly newId?: () => string;
    readonly profile?: 'dev' | 'production';
    readonly allowlist?: readonly string[];
    readonly clock?: { now(): number };
  } = {},
): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-model-settings-'));
  dirs.push(dir);
  const clock = over.clock ?? { now: () => CLOCK_START };
  const store = createUserEndpointStore({ dir, clock });
  await store.prime();
  const secrets = over.secrets ?? secretStore();
  let current: string | null = over.current ?? null;
  const selects: (string | null)[] = [];
  const verifyCalls: VerifyDraft[] = [];
  const verify =
    over.verify ??
    (async (draft: VerifyDraft): Promise<void> => {
      verifyCalls.push(draft);
    });
  const host = createModelSettingsHost({
    store,
    secrets: secrets.store,
    clock,
    auditFile: path.join(dir, 'settings-audit.jsonl'),
    profile: over.profile ?? 'dev',
    allowlist: new Set(over.allowlist ?? []),
    presetIds: async () => over.presets ?? [PRESET_ID],
    currentSelection: async () => current,
    selectModel: async (endpointId) => {
      selects.push(endpointId);
      current = endpointId;
    },
    licenses: over.licenses ?? (async () => ALLOW),
    verify,
    ...(over.newId === undefined ? {} : { newId: over.newId }),
  });
  return {
    host,
    store,
    entries: secrets.entries,
    selects,
    verifyCalls,
    dir,
    current: () => current,
  };
}

/** 取拒绝原因；成功时返回 null 并由调用方断言 */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  const outcome = await promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (outcome.ok) throw new Error('期望调用被拒绝，实际成功');
  return outcome.error;
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: string,
  reason?: string,
): Promise<void> {
  const error = await failure(promise);
  expect(isAppError(error)).toBe(true);
  expect((error as { code: string }).code).toBe(code);
  if (reason !== undefined) {
    expect((error as { details?: { reason?: string } }).details?.reason).toBe(reason);
  }
}

function save(h: Harness, input: ModelSaveInput): Promise<ModelSaveResult> {
  return h.host.save({ traceId: TRACE_ID, input }, new AbortController().signal);
}

describe('model.save：create / update', () => {
  it('create 落盘、写密钥、写审计，并返回用户侧摘要', async () => {
    const h = await harness();
    const result = await save(h, USER_INPUT);

    expect(result.model).toMatchObject({
      id: expect.stringMatching(/^user-[0-9a-f]{8}$/u),
      displayName: '内网模型',
      provider: 'openai-compatible',
      model: 'corp-chat',
      source: 'user',
      keyState: 'set',
    });
    expect(result.verified).toBe(false);
    expect(h.store.list()).toHaveLength(1);
    expect(h.entries.get(`api-key.${result.model.id}`)).toBe(KEY);

    const file = await stat(path.join(h.dir, 'user-endpoints.json'));
    expect(file.mode & 0o777).toBe(0o600);
    const audit = await readFile(path.join(h.dir, 'settings-audit.jsonl'), 'utf8');
    expect(audit.trim().split('\n')).toHaveLength(1);
  });

  it('update 修改字段、保留密钥与 createdAt', async () => {
    let tick = CLOCK_START;
    const h = await harness({ newId: () => USER_ID, clock: { now: () => (tick += 1_000) } });
    const created = await save(h, USER_INPUT);
    expect(created.model.id).toBe(USER_ID);
    const createdAt = h.store.list().find((record) => record.endpointId === USER_ID)?.createdAt;

    const updated = await save(h, {
      ...USER_INPUT,
      mode: 'update',
      endpointId: USER_ID,
      label: '改名后',
      model: 'corp-chat-v2',
    });

    expect(updated.model.displayName).toBe('改名后');
    expect(updated.model.model).toBe('corp-chat-v2');
    expect(updated.model.keyState).toBe('set');
    expect(h.store.list().find((record) => record.endpointId === USER_ID)?.createdAt).toBe(
      createdAt,
    );
    expect(h.entries.get(`api-key.${USER_ID}`)).toBe(KEY);
  });

  it('update 非 user- 前缀 → ENDPOINT-NOT-USER', async () => {
    const h = await harness();
    await rejectsWith(
      save(h, { ...USER_INPUT, mode: 'update', endpointId: PRESET_ID }),
      'ASTER-SETTINGS-ENDPOINT-NOT-USER',
    );
  });

  it('update 不存在的用户端点 → INVALID(endpoint-not-found)', async () => {
    const h = await harness();
    await rejectsWith(
      save(h, { ...USER_INPUT, mode: 'update', endpointId: USER_ID }),
      'ASTER-SETTINGS-INVALID',
      'endpoint-not-found',
    );
  });

  it('密钥写入失败即中止，记录不落盘', async () => {
    const h = await harness({ secrets: secretStore({ failPut: true }) });
    await rejectsWith(save(h, USER_INPUT), 'ASTER-SECRET-UNAVAILABLE');
    expect(h.store.list()).toEqual([]);
  });
});

describe('model.save：verify 真实请求前置', () => {
  it('verify:true 发一次请求，成功后 verified=true', async () => {
    const h = await harness();
    const result = await save(h, { ...USER_INPUT, verify: true });
    expect(h.verifyCalls).toHaveLength(1);
    expect(h.verifyCalls[0]).toMatchObject({ baseUrl: USER_INPUT.baseUrl, model: 'corp-chat' });
    expect(result.verified).toBe(true);
  });

  it('verify 失败：不落盘、不写密钥、不写审计', async () => {
    const h = await harness({
      verify: async () => {
        throw Object.assign(new Error('boom'), { code: 'ASTER-MODEL-AUTH' });
      },
    });
    await failure(save(h, { ...USER_INPUT, verify: true }));
    expect(h.store.list()).toEqual([]);
    expect(h.entries.size).toBe(0);
    await expect(stat(path.join(h.dir, 'settings-audit.jsonl'))).rejects.toBeDefined();
  });

  it('verify:true 但无密钥 → SECRET-UNAVAILABLE', async () => {
    const h = await harness();
    const input = { ...USER_INPUT, verify: true };
    delete (input as { apiKey?: string }).apiKey;
    await rejectsWith(save(h, input), 'ASTER-SECRET-UNAVAILABLE');
  });

  it('未注入 verify 端口 → MODEL-UNAVAILABLE', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-model-settings-'));
    dirs.push(dir);
    const secrets = secretStore();
    const host = createModelSettingsHost({
      store: createUserEndpointStore({ dir, clock: { now: () => CLOCK_START } }),
      secrets: secrets.store,
      clock: { now: () => CLOCK_START },
      auditFile: path.join(dir, 'settings-audit.jsonl'),
      profile: 'dev',
      allowlist: new Set(),
      presetIds: async () => [],
      currentSelection: async () => null,
      selectModel: async () => undefined,
      licenses: async () => ALLOW,
    });
    await rejectsWith(
      host.save(
        { traceId: TRACE_ID, input: { ...USER_INPUT, verify: true } },
        new AbortController().signal,
      ),
      'ASTER-MODEL-UNAVAILABLE',
    );
  });
});

describe('model.save：许可与白名单前置', () => {
  it('许可缺失 → CUSTOM-DISABLED(not-granted)', async () => {
    const h = await harness({ licenses: async () => [] });
    await rejectsWith(save(h, USER_INPUT), 'ASTER-SETTINGS-CUSTOM-DISABLED', 'not-granted');
  });

  it('deny 优先且 reason 原样透出', async () => {
    const h = await harness({
      licenses: async () => [
        ...ALLOW,
        {
          resourceType: 'model.custom',
          resourceId: 'byo',
          label: '自定义模型（BYO）',
          effect: 'deny',
          reason: '部门未采购',
        },
      ],
    });
    await rejectsWith(save(h, USER_INPUT), 'ASTER-SETTINGS-CUSTOM-DISABLED', '部门未采购');
  });

  it('许可读取失败 → fail-closed（CUSTOM-DISABLED）', async () => {
    const h = await harness({
      licenses: async () => {
        throw new Error('account unavailable');
      },
    });
    await rejectsWith(save(h, USER_INPUT), 'ASTER-SETTINGS-CUSTOM-DISABLED');
  });

  it('生产：云端硬拒优先于白名单', async () => {
    const h = await harness({ profile: 'production', allowlist: ['api.deepseek.com'] });
    await rejectsWith(
      save(h, { ...USER_INPUT, baseUrl: 'https://api.deepseek.com/v1' }),
      'ASTER-SETTINGS-HOST-NOT-ALLOWED',
    );
  });

  it('生产：内网地址无需白名单即放行', async () => {
    const h = await harness({ profile: 'production' });
    const result = await save(h, { ...USER_INPUT, baseUrl: 'https://10.1.2.3/v1' });
    expect(result.model.id).toMatch(/^user-/u);
    expect(h.store.list()).toHaveLength(1);
  });

  it('生产：非内网非云端主机必须命中白名单', async () => {
    const denied = await harness({ profile: 'production' });
    await rejectsWith(save(denied, USER_INPUT), 'ASTER-SETTINGS-HOST-NOT-ALLOWED');

    const allowed = await harness({ profile: 'production', allowlist: ['llm.corp.example'] });
    const result = await save(allowed, USER_INPUT);
    expect(result.model.displayName).toBe('内网模型');
  });

  it('非法地址（查询串/明文 HTTP）→ INVALID', async () => {
    const h = await harness();
    await rejectsWith(
      save(h, { ...USER_INPUT, baseUrl: 'https://llm.corp.example/v1?token=x' }),
      'ASTER-SETTINGS-INVALID',
    );
  });
});

describe('model.save：上限与 ID 冲突', () => {
  it('超过 20 条 → CUSTOM-LIMIT', async () => {
    let seq = 0;
    const h = await harness({ newId: () => `user-${(seq += 1).toString(16).padStart(8, '0')}` });
    for (let index = 0; index < 20; index += 1) {
      await save(h, {
        ...USER_INPUT,
        label: `模型${index}`,
        baseUrl: `https://10.1.2.${index}/v1`,
      });
    }
    expect(h.store.list()).toHaveLength(20);
    await rejectsWith(save(h, USER_INPUT), 'ASTER-SETTINGS-CUSTOM-LIMIT');
  });

  it('生成的 ID 与预置冲突 → INVALID(endpoint-id-conflict)', async () => {
    const h = await harness({ presets: [USER_ID], newId: () => USER_ID });
    await rejectsWith(save(h, USER_INPUT), 'ASTER-SETTINGS-INVALID', 'endpoint-id-conflict');
    expect(h.store.list()).toEqual([]);
  });
});

describe('model.remove：密钥优先 + 三种回落', () => {
  it('密钥删除失败即中止，记录与密钥都保留', async () => {
    const h = await harness({ secrets: secretStore({ failDelete: true }), newId: () => USER_ID });
    await save(h, USER_INPUT);

    await rejectsWith(
      h.host.remove(
        { traceId: TRACE_ID, input: { endpointId: USER_ID } },
        new AbortController().signal,
      ),
      'ASTER-SECRET-DECRYPT',
    );
    expect(h.store.list()).toHaveLength(1);
    expect(h.entries.has(`api-key.${USER_ID}`)).toBe(true);
  });

  it('删除当前选中项且存在预置 → fallback-preset', async () => {
    const h = await harness({ newId: () => USER_ID, current: USER_ID });
    await save(h, USER_INPUT);

    const result = await h.host.remove(
      { traceId: TRACE_ID, input: { endpointId: USER_ID } },
      new AbortController().signal,
    );
    expect(result.secretDeleted).toBe(true);
    expect(result.selected).toEqual({
      endpointId: PRESET_ID,
      changed: true,
      reason: 'fallback-preset',
    });
    expect(h.selects).toEqual([PRESET_ID]);
    expect(h.store.list()).toEqual([]);
    expect(h.entries.size).toBe(0);
  });

  it('删除当前项且无预置但仍有其他用户端点 → fallback-user', async () => {
    const first = 'user-aaaaaaa1';
    const second = 'user-bbbbbbb2';
    const ids = [first, second];
    let index = 0;
    const h = await harness({
      presets: [],
      newId: () => ids[index++] ?? 'user-ccccccc3',
      current: second,
    });
    for (const label of ['先建', '后建']) {
      await save(h, { ...USER_INPUT, label });
    }
    expect(h.store.list()).toHaveLength(2);

    const result = await h.host.remove(
      { traceId: TRACE_ID, input: { endpointId: second } },
      new AbortController().signal,
    );
    expect(result.selected).toEqual({ endpointId: first, changed: true, reason: 'fallback-user' });
    expect(h.selects).toEqual([first]);
  });

  it('删除最后一条且无任何端点 → none-left', async () => {
    const h = await harness({ presets: [], newId: () => USER_ID, current: USER_ID });
    await save(h, USER_INPUT);
    const result = await h.host.remove(
      { traceId: TRACE_ID, input: { endpointId: USER_ID } },
      new AbortController().signal,
    );
    expect(result.selected).toEqual({ endpointId: null, changed: true, reason: 'none-left' });
    expect(h.selects).toEqual([null]);
  });

  it('删除非当前选中项 → was-not-selected 且不改偏好', async () => {
    const h = await harness({ newId: () => USER_ID, current: PRESET_ID });
    await save(h, USER_INPUT);
    const result = await h.host.remove(
      { traceId: TRACE_ID, input: { endpointId: USER_ID } },
      new AbortController().signal,
    );
    expect(result.selected).toEqual({
      endpointId: PRESET_ID,
      changed: false,
      reason: 'was-not-selected',
    });
    expect(h.selects).toEqual([]);
  });

  it('删除预置端点 → ENDPOINT-NOT-USER', async () => {
    const h = await harness();
    await rejectsWith(
      h.host.remove(
        { traceId: TRACE_ID, input: { endpointId: PRESET_ID } },
        new AbortController().signal,
      ),
      'ASTER-SETTINGS-ENDPOINT-NOT-USER',
    );
  });
});

/* ------------------------------ 端到端判据 ------------------------------ */

function sseChunk(content: string): Uint8Array {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
  );
}

const SSE_END = new TextEncoder().encode(
  `data: ${JSON.stringify({
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 1 },
  })}\n\ndata: [DONE]\n\n`,
);

/** mock 模型服务：记录每次请求，按 stream 字段返回 SSE 或普通 JSON */
function mockService(): Transport & { readonly calls: ProviderRequest[] } {
  const calls: ProviderRequest[] = [];
  return {
    calls,
    async open(request: ProviderRequest): Promise<TransportResponse> {
      calls.push(request);
      if (request.body['stream'] === false) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: null,
          text: async () => JSON.stringify({ ok: true }),
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* (): AsyncGenerator<Uint8Array> {
          yield sseChunk('你好');
          yield SSE_END;
        })(),
        text: async () => '',
      };
    },
  };
}

describe('端到端：添加 → 列表出现 → 对话真的走它 → 删除后回落预置', () => {
  it('自定义端点的请求打到 mock 服务，删除后回落到预置仍能对话', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-model-e2e-'));
    dirs.push(dir);
    const clock = { now: () => CLOCK_START };
    const store = createUserEndpointStore({ dir, clock });
    await store.prime();
    const secrets = secretStore();
    let current: string | null = PRESET_ID;

    const transport = mockService();
    const presets = [
      {
        endpointId: PRESET_ID,
        label: '预置内网端点',
        provider: 'openai-compatible' as const,
        baseUrl: 'https://preset.internal/v1',
        model: 'preset-model',
        contextWindowLimit: 32_768,
        maxOutputTokens: 1_024,
        enabled: true,
        source: 'preset' as const,
      },
    ];
    const modelHost = createModelHost({
      transport,
      profile: 'dev',
      userEndpoints: () => store.list(),
      settings: {
        list: () => presets,
        resolveSecret: async (endpointId) => {
          if (endpointId === PRESET_ID) return PRESET_KEY;
          return secrets.entries.get(`api-key.${endpointId}`) ?? null;
        },
        getPreferences: async () => ({ modelId: current }),
      },
    });

    const modelSettings = createModelSettingsHost({
      store,
      secrets: secrets.store,
      clock,
      auditFile: path.join(dir, 'settings-audit.jsonl'),
      profile: 'dev',
      allowlist: new Set(),
      presetIds: async () => [PRESET_ID],
      currentSelection: async () => current,
      selectModel: async (endpointId) => {
        current = endpointId;
      },
      licenses: async () => ALLOW,
      verify: (draft, traceId, signal) => modelHost.verify(draft, traceId, signal),
      newId: () => USER_ID,
    });

    // 1. 添加：verify 真的先打一次请求
    const saved = await modelSettings.save(
      {
        traceId: TRACE_ID,
        input: { ...USER_INPUT, verify: true },
      },
      new AbortController().signal,
    );
    expect(saved.verified).toBe(true);
    expect(transport.calls[0]?.url).toBe('https://llm.corp.example/v1/chat/completions');
    expect(transport.calls[0]?.body['messages']).toEqual([{ role: 'user', content: 'ping' }]);

    // 2. 列表出现且标记为用户来源
    const listed = await modelHost.list();
    expect(listed.models.find((item) => item.id === USER_ID)).toMatchObject({
      source: 'user',
      keyState: 'set',
      baseUrl: 'https://llm.corp.example/v1',
    });
    // 用户在设置页"设为当前"（与 settings.set 同一处偏好）
    current = USER_ID;

    // 3. 对话真的走自定义端点
    const chat = await modelHost.chat(
      {
        traceId: TRACE_ID,
        modelId: USER_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      },
      new AbortController().signal,
    );
    expect(chat.text).toBe('你好');
    const chatCall = transport.calls.at(-1) as ProviderRequest;
    expect(chatCall.url).toBe('https://llm.corp.example/v1/chat/completions');
    expect(chatCall.body['model']).toBe('corp-chat');
    expect(chatCall.headers['authorization']).toBe(`Bearer ${KEY}`);

    // 4. 删除后回落预置，且对话继续成功
    const removed = await modelSettings.remove(
      { traceId: TRACE_ID, input: { endpointId: USER_ID } },
      new AbortController().signal,
    );
    expect(removed.selected).toEqual({
      endpointId: PRESET_ID,
      changed: true,
      reason: 'fallback-preset',
    });
    expect(current).toBe(PRESET_ID);

    const fallback = await modelHost.chat(
      {
        traceId: TRACE_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      },
      new AbortController().signal,
    );
    expect(fallback.text).toBe('你好');
    const fallbackCall = transport.calls.at(-1) as ProviderRequest;
    expect(fallbackCall.url).toBe('https://preset.internal/v1/chat/completions');
    expect(fallbackCall.headers['authorization']).toBe(`Bearer ${PRESET_KEY}`);
  });
});
