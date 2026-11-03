/* eslint-disable no-restricted-imports, no-console -- 验收证据脚本，允许跨仓相对路径与 stdout 输出 */
/**
 * 钉钉回调端点证据（合体验收用，不是产品代码）
 *
 * 跑法：npx vitest run --config reports/merge/evidence/vitest.evidence.config.ts auth-callback-evidence
 *
 * 覆盖：默认固定端口、ASTER_IDP_DINGTALK_REDIRECT_URI 整串覆盖、非法配置启动期 AUTH-2013、
 *       以及启动日志 `auth.callback.endpoint` 的实际字段。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { createAuthRuntime } from '../../../apps/desktop/src/main/ipc/auth-host.ts';
import { createLogger } from '../../../apps/desktop/src/main/lifecycle/logger.ts';
import { resolveIdentityDependency, systemClock } from '../../../apps/desktop/src/main/services/auth/index.ts';
import {
  CALLBACK_REDIRECT_URI_ENV,
  resolveCallbackEndpoint,
} from '../../../apps/desktop/src/main/services/auth/callback-endpoint.ts';
import type { EncryptionBackend } from '../../../apps/desktop/src/main/services/settings/secret-types.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const fixturesRoot = path.join(REPO_ROOT, 'fixtures', 'mock', 'dingtalk-oidc');

/** 同步明文替身，避免证据跑依赖 Keychain */
const backend: EncryptionBackend = {
  name: 'evidence-plain',
  isAvailable: () => true,
  encrypt: (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: (payload) => payload.toString('utf8'),
};

function codeOf(error: unknown): string {
  return (error as { code?: string }).code ?? 'NON_DOMAIN_ERROR';
}

describe('钉钉回调端点证据', () => {
  it('输出固定端口、整串覆盖与非法配置的实际结果', { timeout: 30_000 }, async () => {
    const report: Record<string, unknown> = {};
    const redirectPath = '/auth/callback';

    report['defaultResolution'] = resolveCallbackEndpoint(redirectPath, {});
    report['overrideResolution'] = resolveCallbackEndpoint(redirectPath, {
      [CALLBACK_REDIRECT_URI_ENV]: 'https://login.example.com/auth/callback',
    });
    for (const [label, env] of [
      ['portOccupiedStyleInvalidPort', { ASTER_IDP_DINGTALK_CALLBACK_PORT: '0' }],
      ['redirectUriWrongPath', { [CALLBACK_REDIRECT_URI_ENV]: 'http://127.0.0.1:53682/other' }],
      ['redirectUriNotAbsolute', { [CALLBACK_REDIRECT_URI_ENV]: '127.0.0.1:53682/auth/callback' }],
    ] as const) {
      try {
        resolveCallbackEndpoint(redirectPath, env);
        report[label] = { unexpected: 'resolved' };
      } catch (error) {
        report[label] = {
          code: codeOf(error),
          httpStatus: (error as { httpStatus?: number }).httpStatus ?? null,
          retryable: (error as { retryable?: boolean }).retryable ?? null,
          recoverActions: (error as { recoverActions?: string[] }).recoverActions ?? null,
        };
      }
    }

    // 真实装配：捕获启动日志里的 auth.callback.endpoint
    const logs: string[] = [];
    const logger = createLogger({ module: 'evidence-auth', level: 'debug', sink: (line) => logs.push(line) });
    const dependency = await resolveIdentityDependency({ isPackaged: false, env: {}, fixturesRoot, clock: systemClock });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-evidence-'));
    createAuthRuntime({
      dependency,
      dir,
      deviceId: 'evidence-device',
      logger,
      openExternal: async () => undefined,
      secretsBackend: backend,
      clock: systemClock,
      env: {},
    });
    report['startupLogs'] = logs;
    report['startupLogLine'] = logs.find((line) => line.includes('auth.callback.endpoint')) ?? null;
    report['manifestRequiredEnv'] = (JSON.parse(
      await (await import('node:fs/promises')).readFile(path.join(REPO_ROOT, 'config', 'external-deps.manifest.json'), 'utf8'),
    ) as { deps: Array<{ depId: string; requiredEnv?: string[] }> }).deps.find((dep) => dep.depId === 'idp.dingtalk')
      ?.requiredEnv ?? null;

    console.log(JSON.stringify(report, null, 2));
  });
});
