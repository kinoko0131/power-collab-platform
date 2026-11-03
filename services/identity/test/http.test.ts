/**
 * 独立 HTTP 服务形态冒烟（spec/30 §3.1）：只在 127.0.0.1 临时端口监听，不联网。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { startMockIdentityServer } from '../src/http.js';
import { MockIdentityService } from '../src/mock-service.js';
import { loadProfile } from '../src/profile.js';
import type { RunningMockServer } from '../src/http.js';

const PROFILE = loadProfile();
const VERIFIER = 'http-verifier-0123456789abcdefghijklmnopqrstuvwxyz';
let running: RunningMockServer | null = null;

afterEach(async () => {
  if (running !== null) await running.close();
  running = null;
});

describe('mock 身份网关 HTTP 形态', () => {
  it('健康检查与扫码轮询走真实网络栈', async () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: PROFILE,
    });
    running = await startMockIdentityServer(service);
    const base = `http://127.0.0.1:${running.port}`;

    const health = await fetch(`${base}/__mock/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      depId: 'idp.dingtalk',
      contractVersion: PROFILE.contractVersion,
    });

    const created = await fetch(`${base}/auth/dingtalk/qrcode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'device-http',
        state: 'state-http',
        redirectUri: 'http://127.0.0.1:4318/callback',
        codeChallenge: createHash('sha256').update(VERIFIER).digest('base64url'),
      }),
    });
    expect(created.status).toBe(200);
    const ticket = (await created.json()) as { qrId: string; expiresIn: number };
    expect(ticket.expiresIn).toBe(PROFILE.qrTtlSec);

    service.confirm(ticket.qrId);
    const polled = await fetch(`${base}/auth/dingtalk/qrcode/${ticket.qrId}`);
    const body = (await polled.json()) as { status: string; authCode?: string };
    expect(body.status).toBe('confirmed');
    expect(body.authCode).toBeDefined();
  });

  it('未知路由返回统一错误体（EQ-02）', async () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: PROFILE,
    });
    running = await startMockIdentityServer(service);
    const response = await fetch(`http://127.0.0.1:${running.port}/nope`);
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: Record<string, unknown> };
    expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'param', 'type']);
  });
});
