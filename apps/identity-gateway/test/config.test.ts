/**
 * 启动配置 fail-closed 测试。
 * 作者：Sam（@sam）
 */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIMITS, loadConfig } from '../src/config.js';
import { ConfigError } from '../src/errors.js';
import { TEST_DATABASE_URL } from './helpers.js';

const OK_ENV: NodeJS.ProcessEnv = {
  ASTER_ENV: 'development',
  IDP_DATABASE_URL: TEST_DATABASE_URL,
  IDP_TOKEN_SIGNING_KEY: 'test-signing-key-with-32-characters!!',
  IDP_PUBLIC_BASE_URL: 'http://127.0.0.1:8790',
  ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
  IDP_DINGTALK_AUTH_BASE_URL: 'http://127.0.0.1:4319',
  IDP_DINGTALK_API_BASE_URL: 'http://127.0.0.1:4319',
  IDP_DINGTALK_CORP_BASE_URL: 'http://127.0.0.1:4319',
};

function expectConfigError(env: NodeJS.ProcessEnv, code: string): void {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).code).toBe(code);
    return;
  }
  throw new Error(`期望抛出 ${code}，实际成功`);
}

describe('loadConfig', () => {
  it('开发态可解析 mock 模式，access token TTL 固定 15 分钟', () => {
    const config = loadConfig(OK_ENV);
    expect(config.dingtalk.mode).toBe('mock');
    expect(config.environment).toBe('development');
    expect(LIMITS.accessTokenTtlSec).toBe(900);
    expect(LIMITS.refreshTokenTtlSec).toBe(7 * 24 * 3600);
  });

  it('缺少数据库连接直接失败，不回落内存库', () => {
    expectConfigError({ ...OK_ENV, IDP_DATABASE_URL: undefined }, 'ASTER-DEP-CREDENTIAL-MISSING');
  });

  it('缺少签名密钥直接失败', () => {
    expectConfigError(
      { ...OK_ENV, IDP_TOKEN_SIGNING_KEY: undefined },
      'ASTER-DEP-CREDENTIAL-MISSING',
    );
  });

  it('签名密钥过短直接失败', () => {
    expectConfigError(
      { ...OK_ENV, IDP_TOKEN_SIGNING_KEY: 'short-key' },
      'ASTER-DEP-CREDENTIAL-MISSING',
    );
  });

  it('生产环境解析出 mock 触发 ASTER-DEP-MODE-ILLEGAL', () => {
    expectConfigError(
      {
        ...OK_ENV,
        ASTER_ENV: 'production',
        ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
        // 单独隔离模式校验：回调地址本身合法
        IDP_PUBLIC_BASE_URL: 'https://idp.example.com',
        IDP_ORG_ALLOWLIST: 'ding-demo-corp',
      },
      'ASTER-DEP-MODE-ILLEGAL',
    );
  });

  it('real 模式缺钉钉凭证触发 ASTER-DEP-CREDENTIAL-MISSING', () => {
    expectConfigError(
      {
        ...OK_ENV,
        ASTER_ENV: 'production',
        ASTER_DEP_IDP_DINGTALK_MODE: 'real',
        IDP_PUBLIC_BASE_URL: 'https://idp.example.com',
        IDP_ORG_ALLOWLIST: 'ding-demo-corp',
      },
      'ASTER-DEP-CREDENTIAL-MISSING',
    );
  });

  it('生产环境禁止回环回调地址', () => {
    expectConfigError(
      {
        ...OK_ENV,
        ASTER_ENV: 'production',
        ASTER_DEP_IDP_DINGTALK_MODE: 'real',
        ASTER_DEP_IDP_DINGTALK_APP_ID: 'app-key',
        ASTER_DEP_IDP_DINGTALK_APP_SECRET: 'app-secret',
        IDP_PUBLIC_BASE_URL: 'https://127.0.0.1:8790',
        IDP_ORG_ALLOWLIST: 'ding-demo-corp',
      },
      'AUTH-2013',
    );
  });

  it('生产环境回调必须 https', () => {
    expectConfigError(
      {
        ...OK_ENV,
        ASTER_ENV: 'production',
        ASTER_DEP_IDP_DINGTALK_MODE: 'real',
        ASTER_DEP_IDP_DINGTALK_APP_ID: 'app-key',
        ASTER_DEP_IDP_DINGTALK_APP_SECRET: 'app-secret',
        IDP_PUBLIC_BASE_URL: 'http://idp.example.com',
        IDP_ORG_ALLOWLIST: 'ding-demo-corp',
      },
      'AUTH-2013',
    );
  });

  it('mock 模式必须显式给出假钉钉地址，禁止隐式回落', () => {
    expectConfigError(
      {
        ...OK_ENV,
        IDP_DINGTALK_AUTH_BASE_URL: undefined,
        IDP_DINGTALK_API_BASE_URL: undefined,
        IDP_DINGTALK_CORP_BASE_URL: undefined,
      },
      'ASTER-DEP-CONTRACT-MISMATCH',
    );
  });

  it('清单 modes.production=mock 直接判定非法', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idp-manifest-'));
    const manifestPath = join(dir, 'external-deps.manifest.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        deps: [{ depId: 'idp.dingtalk', modes: { production: 'mock', default: 'mock' } }],
      }),
    );
    try {
      expectConfigError(
        { ...OK_ENV, IDP_DEP_MANIFEST_PATH: manifestPath },
        'ASTER-DEP-MODE-ILLEGAL',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('生产 real 模式在凭证、https、组织白名单齐备时可启动', () => {
    const config = loadConfig({
      ...OK_ENV,
      ASTER_ENV: 'production',
      ASTER_DEP_IDP_DINGTALK_MODE: 'real',
      ASTER_DEP_IDP_DINGTALK_APP_ID: 'app-key',
      ASTER_DEP_IDP_DINGTALK_APP_SECRET: 'app-secret',
      IDP_PUBLIC_BASE_URL: 'https://idp.example.com',
      IDP_ORG_ALLOWLIST: 'ding-demo-corp',
    });
    expect(config.dingtalk.mode).toBe('real');
    expect(config.dingtalk.authBaseUrl).toBe('https://login.dingtalk.com');
  });
});
