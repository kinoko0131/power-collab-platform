/* eslint-disable no-restricted-imports, no-console -- 验收证据脚本，允许跨仓相对路径与 stdout 输出 */
/**
 * 模型链路证据（合体验收用，不是产品代码）
 *
 * 跑法：npx vitest run --config reports/merge/evidence/vitest.evidence.config.ts
 * 覆盖：
 * 1. 不填 Key → ASTER-SECRET-UNAVAILABLE；
 * 2. 写 Key → 密文落盘 → 重启读回 keyRef 与解密值；
 * 3. 真发请求 → 本机假 OpenAI 兼容 SSE 端点（记录 path/model/stream/Authorization 存在性/首字节）；
 * 4. HTTP 状态与流计时映射（401/403/429/500/首字节超时/流空闲中断 partial）。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'vitest';
import { createModelHost } from '../../../apps/desktop/src/main/host/model-host.ts';
import { createSettingsBridge } from '../../../apps/desktop/src/main/host/settings-bridge.ts';
import { createApiKeySettings } from '../../../apps/desktop/src/main/services/settings/api-key-settings.ts';
import { createSecretStore } from '../../../apps/desktop/src/main/services/settings/secret-store.ts';
import type { EncryptionBackend } from '../../../apps/desktop/src/main/services/settings/secret-types.ts';

/** 仅证据用：固定派生密钥的 AES-256-GCM，模拟 safeStorage 后端 */
const KEY = createHash('sha256').update('evidence-only-key').digest();
const backend: EncryptionBackend = {
  name: 'aes-256-gcm-evidence',
  isAvailable: () => true,
  encrypt(plaintext) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', KEY, iv);
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  },
  decrypt(payload) {
    const iv = payload.subarray(0, 12);
    const tag = payload.subarray(12, 28);
    const body = payload.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  },
};

const CLOCK = { now: () => Date.now() };
const SYNTHETIC_KEY = 'sk-evidence-synthetic-0000000000000000';
const nowMs = (): number => Number(process.hrtime.bigint() / 1_000_000n);

/** 契约要求 content 是分段数组，字符串会被适配器拒绝 */
const USER_MESSAGE = [{ role: 'user' as const, content: [{ type: 'text' as const, text: '请用一句话自我介绍' }] }];

/** 每次调用都新实例化，等价于进程重启后重新打开磁盘文件 */
function openStack(dir: string) {
  const service = createApiKeySettings({
    dir,
    secrets: createSecretStore({ dir, backend, clock: CLOCK }),
    clock: CLOCK,
    secretStorageMode: 'encrypted-file',
  });
  return { service, bridge: createSettingsBridge(service) };
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

function codeOf(error: unknown): string {
  return (error as { code?: string }).code ?? 'NON_ASTER_ERROR';
}

function detailsOf(error: unknown): Record<string, unknown> {
  return (error as { details?: Record<string, unknown> }).details ?? {};
}

describe('模型链路证据', () => {
  it('输出三条链路与错误映射的原始结果', { timeout: 90_000 }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-evidence-'));
    const result: Record<string, unknown> = { evidenceDir: dir };
    try {
      await runEvidence(result, dir);
    } catch (error) {
      console.log(JSON.stringify({ ...result, aborted: String(error) }, null, 2));
      throw error;
    }
    console.log(JSON.stringify(result, null, 2));
  });
});

async function runEvidence(result: Record<string, unknown>, dir: string): Promise<void> {
  // ① 不填 Key：必须是 ASTER-SECRET-UNAVAILABLE（不是 UNIMPLEMENTED / INTERNAL）
  {
    const { bridge } = openStack(dir);
    await bridge.prime();
    const models = await createModelHost({ settings: bridge.model }).list();
    result['modelListWithoutConfig'] = models;
    const started = nowMs();
    try {
      await createModelHost({ settings: bridge.model }).chat(
        { traceId: 'trace-evidence-nokey', messages: USER_MESSAGE },
        new AbortController().signal,
      );
      result['noKey'] = { unexpected: 'resolved without key' };
    } catch (error) {
      result['noKey'] = { code: codeOf(error), elapsedMs: nowMs() - started };
    }
  }

  // 假 OpenAI 兼容 SSE 端点：同时接受 /chat/completions 与 /v1/chat/completions
  const received: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url === null || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404).end();
      return;
    }
    const auth = req.headers.authorization;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = { unparsable: true };
      }
      received.push({
        method: req.method,
        path: req.url,
        authorizationPresent: typeof auth === 'string' && auth.startsWith('Bearer '),
        // 只报存在性与长度，绝不记录 Key 原文
        authorizationLength: typeof auth === 'string' ? auth.length : 0,
        model: body['model'] ?? null,
        stream: body['stream'] ?? null,
        maxTokens: body['max_tokens'] ?? null,
        messageCount: Array.isArray(body['messages']) ? body['messages'].length : null,
        firstByteAt: nowMs(),
      });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const frames = [
        { choices: [{ delta: { content: '你好' } }] },
        { choices: [{ delta: { content: '，这是假端点。' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 9 } },
      ];
      let i = 0;
      const timer = setInterval(() => {
        if (i >= frames.length) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(`data: ${JSON.stringify(frames[i])}\n\n`);
        i += 1;
      }, 10);
    });
  });
  const port = await listen(server);
  // baseUrl 带 /v1，适配器只拼 /chat/completions → 假端点收到 /v1/chat/completions
  const baseUrl = `http://127.0.0.1:${String(port)}/v1`;

  try {
    // ② 写 Key → 密文落盘 → 重启读回
    const { bridge: writer } = openStack(dir);
    await writer.prime();
    const writeStarted = nowMs();
    await writer.settings.set(
      {
        endpointId: 'deepseek',
        label: 'DeepSeek 官方',
        provider: 'deepseek',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: SYNTHETIC_KEY,
        contextWindowLimit: 65536,
        maxOutputTokens: 4096,
        enabled: true,
      },
      'trace-evidence-set',
      new AbortController().signal,
    );
    const writeMs = nowMs() - writeStarted;
    const secretFile = await readFile(path.join(dir, 'encrypted-secrets.json'), 'utf8');
    const endpointsFile = await readFile(path.join(dir, 'model-endpoints.json'), 'utf8');

    const { service: restarted, bridge: restartedBridge } = openStack(dir);
    await restartedBridge.prime();
    const snapshot = await restartedBridge.settings.get('trace-evidence-get-after', new AbortController().signal);
    const readBack = await restarted.readApiKey('deepseek');
    result['persisted'] = {
      writeMs,
      secretFileBytes: Buffer.byteLength(secretFile),
      secretFileHasPlaintext: secretFile.includes(SYNTHETIC_KEY),
      secretFileContent: secretFile,
      endpointRecord: (JSON.parse(endpointsFile) as { records: unknown[] }).records[0],
      keyRefAfterRestart: snapshot.records[0]?.keyRef ?? null,
      decryptAfterRestart: readBack.ok
        ? { ok: true, matchesOriginal: readBack.value === SYNTHETIC_KEY, length: readBack.value?.length ?? 0 }
        : readBack,
    };

    // ③ 真发请求：配置 → 解密 → 出网 → 消费流
    {
      const host = createModelHost({ settings: restartedBridge.model });
      const started = nowMs();
      const chat = await host.chat({ traceId: 'trace-evidence-chat', messages: USER_MESSAGE }, new AbortController().signal);
      const firstByte = received[0]?.['firstByteAt'] as number | undefined;
      result['chat'] = {
        elapsedMs: nowMs() - started,
        text: chat.text,
        finishReason: chat.finishReason,
        usage: chat.usage,
        modelId: chat.modelId,
        firstByteMs: firstByte === undefined ? null : firstByte - started,
        requests: received,
      };
    }

    // ④ HTTP 状态映射
    const mapping: Record<string, unknown> = {};
    for (const [label, status, body] of [
      ['401', 401, '{"error":{"message":"invalid api key"}}'],
      ['403', 403, '{"error":{"message":"permission denied"}}'],
      ['429', 429, '{"error":{"message":"rate limited"}}'],
      ['500', 500, '{"error":{"message":"server error"}}'],
    ] as const) {
      const endpoint = http.createServer((_req, res) => {
        res.writeHead(status, { 'content-type': 'application/json' }).end(body);
      });
      const endpointPort = await listen(endpoint);
      const { bridge, service } = openStack(dir);
      await service.set({
        endpointId: 'probe',
        label: 'probe',
        provider: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${String(endpointPort)}`,
        model: 'probe',
        apiKey: SYNTHETIC_KEY,
        contextWindowLimit: 4096,
        enabled: true,
      });
      await bridge.prime();
      const host = createModelHost({ settings: bridge.model });
      try {
        await host.chat(
          { traceId: `trace-evidence-${label}`, modelId: 'probe', messages: USER_MESSAGE },
          new AbortController().signal,
        );
        mapping[label] = { unexpected: 'resolved' };
      } catch (error) {
        mapping[label] = { code: codeOf(error) };
      }
      endpoint.close();
    }

    // 首字节超时：服务端永不响应
    {
      const silent = http.createServer(() => undefined);
      const silentPort = await listen(silent);
      const { bridge, service } = openStack(dir);
      await service.set({
        endpointId: 'silent',
        label: 'silent',
        provider: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${String(silentPort)}`,
        model: 'silent',
        apiKey: SYNTHETIC_KEY,
        contextWindowLimit: 4096,
        enabled: true,
      });
      await bridge.prime();
      const host = createModelHost({ settings: bridge.model, streamTimers: { firstByteMs: 200, idleMs: 200 } });
      try {
        await host.chat(
          { traceId: 'trace-evidence-timeout', modelId: 'silent', messages: USER_MESSAGE },
          new AbortController().signal,
        );
        mapping['firstByteTimeout'] = { unexpected: 'resolved' };
      } catch (error) {
        mapping['firstByteTimeout'] = { code: codeOf(error), partial: detailsOf(error)['partial'] ?? null };
      }
      silent.close();
    }

    // 流空闲中断：已收到一个 delta 后服务端不再发送，partial 必须为 true
    {
      const stalling = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"半"}}]}\n\n');
      });
      const stallingPort = await listen(stalling);
      const { bridge, service } = openStack(dir);
      await service.set({
        endpointId: 'stalling',
        label: 'stalling',
        provider: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${String(stallingPort)}`,
        model: 'stalling',
        apiKey: SYNTHETIC_KEY,
        contextWindowLimit: 4096,
        enabled: true,
      });
      await bridge.prime();
      const host = createModelHost({ settings: bridge.model, streamTimers: { firstByteMs: 500, idleMs: 150 } });
      try {
        await host.chat(
          { traceId: 'trace-evidence-stalled', modelId: 'stalling', messages: USER_MESSAGE },
          new AbortController().signal,
        );
        mapping['streamStalled'] = { unexpected: 'resolved' };
      } catch (error) {
        mapping['streamStalled'] = { code: codeOf(error), partial: detailsOf(error)['partial'] ?? null };
      }
      stalling.close();
    }

    result['errorMapping'] = mapping;
  } finally {
    server.close();
  }
}
