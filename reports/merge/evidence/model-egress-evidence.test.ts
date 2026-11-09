/* eslint-disable no-restricted-imports, no-console -- 验收证据脚本，允许跨仓相对路径与 stdout 输出 */
/**
 * 模型出网策略证据（M1，fail-closed）
 *
 * 跑法：npx vitest run --config reports/merge/evidence/vitest.evidence.config.ts model-egress-evidence
 *
 * 覆盖：生产拒绝公网主机（且不发起任何网络请求）、生产放行内网端点、生产缺私有端点即拒绝、
 *       dev 放行官方云端（只做校验，不真正连 api.deepseek.com）。
 *
 * 作者：Sam（@sam）
 */
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'vitest';
import { createModelHost } from '../../../apps/desktop/src/main/host/model-host.ts';
import { createSettingsBridge } from '../../../apps/desktop/src/main/host/settings-bridge.ts';
import { isHostAllowed, isPrivateHost } from '../../../apps/desktop/src/main/host/model-egress.ts';
import { createApiKeySettings } from '../../../apps/desktop/src/main/services/settings/api-key-settings.ts';
import { createSecretStore } from '../../../apps/desktop/src/main/services/settings/secret-store.ts';
import type { EncryptionBackend } from '../../../apps/desktop/src/main/services/settings/secret-types.ts';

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
    const decipher = createDecipheriv('aes-256-gcm', KEY, payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
  },
};
const CLOCK = { now: () => Date.now() };
const SYNTHETIC_KEY = 'sk-evidence-synthetic-0000000000000000';
const MESSAGE = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }];

function openStack(dir: string) {
  const service = createApiKeySettings({
    dir,
    secrets: createSecretStore({ dir, backend, clock: CLOCK }),
    clock: CLOCK,
    secretStorageMode: 'encrypted-file',
  });
  return { service, bridge: createSettingsBridge(service) };
}

const codeOf = (error: unknown): string => (error as { code?: string }).code ?? 'NON_ASTER_ERROR';

describe('模型出网策略证据', () => {
  it('输出生产/开发 profile 下的放行与拒绝结果', { timeout: 60_000 }, async () => {
    const report: Record<string, unknown> = {};

    // ① 纯函数口径
    report['hostPolicy'] = {
      production_cloud: isHostAllowed('production', 'api.deepseek.com'),
      production_cloudSubdomain: isHostAllowed('production', 'api.deepseek.com.evil.example'),
      production_publicIPv4: isHostAllowed('production', '203.0.113.10'),
      production_loopback: isHostAllowed('production', '127.0.0.1'),
      production_lan192: isHostAllowed('production', '192.168.1.10'),
      production_lan10: isHostAllowed('production', '10.20.30.40'),
      production_lan172: isHostAllowed('production', '172.20.0.8'),
      production_allowlistedDomain: isHostAllowed('production', 'llm.corp.internal', new Set(['llm.corp.internal'])),
      dev_cloud: isHostAllowed('dev', 'api.deepseek.com'),
      private_localhost: isPrivateHost('localhost'),
      private_publicIp: isPrivateHost('8.8.8.8'),
    };

    // ② 生产 + 公网端点（api.deepseek.com）：必须 EGRESS-DENIED 且一次网络都不发
    {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-egress-cloud-'));
      const { service, bridge } = openStack(dir);
      await service.set({
        endpointId: 'cloud',
        label: 'cloud',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        apiKey: SYNTHETIC_KEY,
        contextWindowLimit: 65536,
        enabled: true,
      });
      await bridge.prime();
      let transportCalls = 0;
      const spyTransport = {
        open: () => {
          transportCalls += 1;
          throw new Error('生产 profile 不得出网');
        },
      };
      const host = createModelHost({
        settings: bridge.model,
        profile: 'production',
        transport: spyTransport as never,
      });
      report['productionCloudList'] = await host.list();
      try {
        await host.chat({ traceId: 'trace-egress-cloud', modelId: 'cloud', messages: MESSAGE }, new AbortController().signal);
        report['productionCloud'] = { unexpected: 'allowed' };
      } catch (error) {
        report['productionCloud'] = { code: codeOf(error), transportCalls, details: (error as { details?: unknown }).details ?? null };
      }
    }

    // ③ 生产 + 无任何配置：必须 PRIVATE-ENDPOINT-REQUIRED（不回落云端）
    {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-egress-empty-'));
      const { bridge } = openStack(dir);
      await bridge.prime();
      const host = createModelHost({ settings: bridge.model, profile: 'production' });
      report['productionEmptyList'] = await host.list();
      try {
        await host.chat({ traceId: 'trace-egress-empty', messages: MESSAGE }, new AbortController().signal);
        report['productionEmpty'] = { unexpected: 'allowed' };
      } catch (error) {
        report['productionEmpty'] = { code: codeOf(error) };
      }
    }

    // ④ 生产 + 内网端点：通过（真实假 SSE 端点）
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-egress-lan-'));
      const { service, bridge } = openStack(dir);
      await service.set({
        endpointId: 'private',
        label: 'private',
        provider: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${String(port)}/v1`,
        model: 'private-model',
        apiKey: SYNTHETIC_KEY,
        contextWindowLimit: 4096,
        enabled: true,
      });
      await bridge.prime();
      const host = createModelHost({ settings: bridge.model, profile: 'production' });
      report['productionPrivateList'] = await host.list();
      try {
        const result = await host.chat({ traceId: 'trace-egress-private', messages: MESSAGE }, new AbortController().signal);
        report['productionPrivate'] = { ok: true, text: result.text, modelId: result.modelId };
      } catch (error) {
        report['productionPrivate'] = { code: codeOf(error) };
      }
    } finally {
      server.close();
    }

    // ⑤ dev 允许官方云端（只做校验与列表，不真正连 api.deepseek.com）
    {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-egress-dev-'));
      const { bridge } = openStack(dir);
      await bridge.prime();
      const host = createModelHost({ settings: bridge.model, profile: 'dev' });
      report['devList'] = await host.list();
      report['devCloudValidation'] = { allowed: isHostAllowed('dev', 'api.deepseek.com') };
    }

    console.log(JSON.stringify(report, null, 2));
  });
});
