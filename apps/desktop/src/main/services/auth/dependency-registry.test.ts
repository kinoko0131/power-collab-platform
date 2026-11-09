/**
 * 依赖注册表：mode 优先级、非法形态、生产禁 mock、真实凭证校验。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { DependencyRegistry, resolveIdentityDependency } from './dependency-registry.js';
import type { DepEnvWarnEvent } from './dependency-registry.js';
import type { Clock } from './types.js';

const clock: Clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => Promise.resolve(),
};

const DEV = { ASTER_ENV: 'development' } as const;
const REAL_CREDS = { appKey: 'real-app-key', appSecret: 'real-app-secret' } as const;
/** 生产唯一入口：身份网关基址（生产解析必须命中它，桌面端不直连钉钉） */
const GATEWAY = { gatewayBaseUrl: 'https://gw.example.com' } as const;
const MODE_ENV = 'ASTER_DEP_IDP_DINGTALK_MODE';

async function configManifest(mode: unknown): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-deps-'));
  const file = path.join(dir, 'external-deps.manifest.json');
  // 唯一结构：顶层 deps[]，按 depId 索引
  await writeFile(
    file,
    JSON.stringify({ schemaVersion: 1, deps: [{ depId: 'idp.dingtalk', mode }] }),
    'utf8',
  );
  return file;
}

describe('mode 解析优先级', () => {
  it('显式 mode > 环境变量 > 策略 > 设置 > 配置清单 > 清单默认 > 兜底', async () => {
    const explicit = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'real',
      env: { ...DEV, [MODE_ENV]: 'mock' },
      ...REAL_CREDS,
      clock,
    });
    expect(explicit.mode).toBe('real');

    const envWins = await resolveIdentityDependency({
      isPackaged: false,
      env: { ...DEV, [MODE_ENV]: 'mock' },
      policyMode: 'real',
      ...REAL_CREDS,
      clock,
    });
    expect(envWins.mode).toBe('mock');

    const policyWins = await resolveIdentityDependency({
      isPackaged: false,
      env: DEV,
      policyMode: 'real',
      settingsMode: 'mock',
      ...REAL_CREDS,
      clock,
    });
    expect(policyWins.mode).toBe('real');

    const settingsWins = await resolveIdentityDependency({
      isPackaged: false,
      env: DEV,
      settingsMode: 'mock',
      configManifestPath: await configManifest('real'),
      ...REAL_CREDS,
      clock,
    });
    expect(settingsWins.mode).toBe('mock');

    const configWins = await resolveIdentityDependency({
      isPackaged: false,
      env: DEV,
      configManifestPath: await configManifest('real'),
      manifestMode: 'mock',
      ...REAL_CREDS,
      clock,
    });
    expect(configWins.mode).toBe('real');

    const manifestWins = await resolveIdentityDependency({
      isPackaged: false,
      env: DEV,
      manifestMode: 'mock',
      defaultMode: 'real',
      ...REAL_CREDS,
      clock,
    });
    expect(manifestWins.mode).toBe('mock');

    // 未注入运行形态 → 不可判定 → production → 兜底 real（fail-closed，不默认 mock）
    // 生产必须命中网关：解析结果为设备码流程，且不带钉钉凭证
    const fallback = await resolveIdentityDependency({ env: DEV, ...GATEWAY, clock });
    expect(fallback.mode).toBe('real');
    expect(fallback.flow).toBe('device-code');
    expect(fallback.credentials).toEqual({ appKey: '', appSecret: '' });

    // 显式 mock 时走仿真 profile
    const mocked = await resolveIdentityDependency({
      mode: 'mock',
      isPackaged: false,
      env: DEV,
      clock,
    });
    expect(mocked.mode).toBe('mock');
    expect(mocked.credentials.appKey).toBe('synthetic-dingtalk-v1-app-key');
    expect(mocked.profileId).toBe('dingtalk-v1');
    expect(mocked.org.orgName).toBe('合成测试组织');
    expect(mocked.credentialFingerprint).toHaveLength(12);
  });

  it('生产环境兜底 real；显式 mock 被拒绝', async () => {
    const prod = await resolveIdentityDependency({
      isPackaged: false,
      env: { ASTER_ENV: 'production' },
      ...GATEWAY,
      clock,
    });
    expect(prod.mode).toBe('real');
    expect(prod.profileId).toBeNull();
    expect(prod.org.orgId).toBeNull();
    expect(prod.flow).toBe('device-code');
    expect(prod.credentials).toEqual({ appKey: '', appSecret: '' });

    await expect(
      resolveIdentityDependency({ mode: 'mock', env: { ASTER_ENV: 'production' }, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
  });

  it('deferred 与非法 mode → ASTER-DEP-MODE-ILLEGAL / CONTRACT-MISMATCH', async () => {
    await expect(
      resolveIdentityDependency({ mode: 'deferred', env: DEV, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });

    await expect(
      resolveIdentityDependency({ env: { ...DEV, [MODE_ENV]: 'fake' }, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-CONTRACT-MISMATCH' });

    const invalidConfig = await configManifest('fake');
    await expect(
      resolveIdentityDependency({ env: DEV, configManifestPath: invalidConfig, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-CONTRACT-MISMATCH' });
  });
});

describe('真实凭证', () => {
  it('开发态缺 appId/appSecret → ASTER-DEP-CREDENTIAL-MISSING', async () => {
    await expect(
      resolveIdentityDependency({ isPackaged: false, mode: 'real', env: DEV, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-CREDENTIAL-MISSING' });
  });

  it('生产缺网关 → ASTER-DEP-CONTRACT-MISMATCH（不回落 loopback 直连）', async () => {
    await expect(
      resolveIdentityDependency({
        isPackaged: true,
        env: { ASTER_ENV: 'production' },
        ...REAL_CREDS,
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-CONTRACT-MISMATCH' });
  });

  it('显式凭证优先于环境变量，并影响指纹', async () => {
    const envCreds = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'real',
      env: {
        ...DEV,
        ASTER_DEP_IDP_DINGTALK_APP_ID: 'env-app',
        ASTER_DEP_IDP_DINGTALK_APP_SECRET: 'env-secret',
      },
      clock,
    });
    expect(envCreds.credentials).toEqual({ appKey: 'env-app', appSecret: 'env-secret' });

    const optionCreds = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'real',
      env: {
        ...DEV,
        ASTER_DEP_IDP_DINGTALK_APP_ID: 'env-app',
        ASTER_DEP_IDP_DINGTALK_APP_SECRET: 'env-secret',
      },
      appKey: 'option-app',
      appSecret: 'option-secret',
      clock,
    });
    expect(optionCreds.credentials.appKey).toBe('option-app');
    expect(optionCreds.credentialFingerprint).not.toBe(envCreds.credentialFingerprint);
  });
});

describe('profile 解析', () => {
  it('profileId 环境变量生效；缺失 profile → PROFILE-NOT-FOUND', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-fixtures-'));
    await expect(
      resolveIdentityDependency({
        isPackaged: false,
        mode: 'mock',
        env: { ...DEV, ASTER_DEP_IDP_DINGTALK_PROFILE: 'missing-profile' },
        fixturesRoot: dir,
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-PROFILE-NOT-FOUND' });
  });
});

describe('config manifest modes 映射', () => {
  // 唯一结构：顶层 deps[]（spec/30 §2.2）；写成旧 dependencies 结构会读不到而静默兜底
  const fragment = {
    schemaVersion: 1,
    deps: [
      {
        depId: 'idp.dingtalk',
        modes: { development: 'mock', test: 'mock', production: 'real', default: 'real' },
        profile: 'dingtalk-v1',
        contractVersion: '2026-11-03.1',
        requiredEnv: ['ASTER_DEP_IDP_DINGTALK_APP_ID', 'ASTER_DEP_IDP_DINGTALK_APP_SECRET'],
      },
    ],
  };

  async function writeFragment(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-modes-'));
    const file = path.join(dir, 'external-deps.manifest.json');
    await writeFile(file, JSON.stringify(fragment), 'utf8');
    return file;
  }

  it('production 解析为 real，development 解析为 mock', async () => {
    const file = await writeFragment();
    const dev = await resolveIdentityDependency({
      isPackaged: false,
      env: { ASTER_ENV: 'development' },
      configManifestPath: file,
      clock,
    });
    expect(dev.mode).toBe('mock');

    const prod = await resolveIdentityDependency({
      isPackaged: false,
      env: { ASTER_ENV: 'production' },
      configManifestPath: file,
      ...GATEWAY,
      clock,
    });
    expect(prod.mode).toBe('real');
    expect(prod.profileId).toBeNull();
  });

  it('production 下被强制 mock 必须抛 ASTER-DEP-MODE-ILLEGAL', async () => {
    const file = await writeFragment();
    await expect(
      resolveIdentityDependency({
        isPackaged: false,
        env: { ASTER_ENV: 'production', [MODE_ENV]: 'mock' },
        configManifestPath: file,
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
  });
});

/** spec/30 规则 5：production/default 为 mock 一律启动期静态拒绝，与 envName、是否打包无关 */
describe('spec/30 规则 5：production/default 为 mock 静态拒绝', () => {
  async function writeModes(modes: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-rule5-'));
    const file = path.join(dir, 'external-deps.manifest.json');
    await writeFile(
      file,
      JSON.stringify({ schemaVersion: 1, deps: [{ depId: 'idp.dingtalk', modes }] }),
      'utf8',
    );
    return file;
  }

  it('default=mock + production=real → MODE-ILLEGAL（dev/packaged 均拒绝）', async () => {
    const file = await writeModes({
      development: 'mock',
      test: 'mock',
      production: 'real',
      default: 'mock',
    });
    await expect(
      resolveIdentityDependency({ isPackaged: false, env: {}, configManifestPath: file, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
    await expect(
      resolveIdentityDependency({
        isPackaged: true,
        env: {},
        configManifestPath: file,
        ...REAL_CREDS,
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
  });

  it('production=mock + default=real → MODE-ILLEGAL（未打包也拒绝）', async () => {
    const file = await writeModes({
      development: 'mock',
      test: 'mock',
      production: 'mock',
      default: 'real',
    });
    await expect(
      resolveIdentityDependency({ isPackaged: false, env: {}, configManifestPath: file, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
  });
});

describe('运行形态决定环境（fail-closed）', () => {
  const manifestWithDefault = {
    schemaVersion: 1,
    deps: [
      {
        depId: 'idp.dingtalk',
        modes: { development: 'mock', test: 'mock', production: 'real', default: 'real' },
        profile: 'dingtalk-v1',
        contractVersion: '2026-11-03.1',
        requiredEnv: ['ASTER_DEP_IDP_DINGTALK_APP_ID', 'ASTER_DEP_IDP_DINGTALK_APP_SECRET'],
      },
    ],
  };
  const manifestWithoutDefault = {
    schemaVersion: 1,
    deps: [
      {
        depId: 'idp.dingtalk',
        modes: { development: 'mock', production: 'real' },
        profile: 'dingtalk-v1',
        contractVersion: '2026-11-03.1',
        requiredEnv: ['ASTER_DEP_IDP_DINGTALK_APP_ID', 'ASTER_DEP_IDP_DINGTALK_APP_SECRET'],
      },
    ],
  };

  async function writeManifest(value: unknown): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-envname-'));
    const file = path.join(dir, 'external-deps.manifest.json');
    await writeFile(file, JSON.stringify(value), 'utf8');
    return file;
  }

  it('已打包 + 未设 ASTER_ENV → real（网关设备码）', async () => {
    const resolved = await resolveIdentityDependency({
      isPackaged: true,
      env: {},
      ...GATEWAY,
      clock,
    });
    expect(resolved.mode).toBe('real');
    expect(resolved.profileId).toBeNull();
    expect(resolved.flow).toBe('device-code');
  });

  it('已打包 + ASTER_ENV=development → 仍 real，并产生 warn 审计', async () => {
    const warns: DepEnvWarnEvent[] = [];
    const resolved = await resolveIdentityDependency({
      isPackaged: true,
      env: { ASTER_ENV: 'development' },
      configManifestPath: await writeManifest(manifestWithDefault),
      onWarn: (event) => warns.push(event),
      ...GATEWAY,
      clock,
    });
    expect(resolved.mode).toBe('real');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({
      code: 'ASTER-DEP-ENV-IGNORED',
      envName: 'production',
      explicitEnv: 'development',
    });
  });

  it('已打包 + manifest 删除 modes.default → 仍 real（?? real 兜底）', async () => {
    const resolved = await resolveIdentityDependency({
      isPackaged: true,
      env: {},
      configManifestPath: await writeManifest(manifestWithoutDefault),
      ...GATEWAY,
      clock,
    });
    expect(resolved.mode).toBe('real');
  });

  it('未打包 + 未设 ASTER_ENV → development，命中 modes.development=mock', async () => {
    const resolved = await resolveIdentityDependency({
      isPackaged: false,
      env: {},
      configManifestPath: await writeManifest(manifestWithDefault),
      clock,
    });
    expect(resolved.mode).toBe('mock');
    expect(resolved.profileId).toBe('dingtalk-v1');
  });

  it('isPackaged 未注入且 Electron 不可用 → production + ASTER-DEP-PACKAGED-UNKNOWN，production+mock 仍抛错', async () => {
    // 单测/脚本环境下 electron 的 app 对象不可用，触发「不可判定」分支
    const warns: DepEnvWarnEvent[] = [];
    const resolved = await resolveIdentityDependency({
      env: {},
      onWarn: (event) => warns.push(event),
      ...GATEWAY,
      clock,
    });
    expect(resolved.mode).toBe('real');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({
      code: 'ASTER-DEP-PACKAGED-UNKNOWN',
      envName: 'production',
    });

    await expect(resolveIdentityDependency({ mode: 'mock', env: {}, clock })).rejects.toMatchObject(
      { code: 'ASTER-DEP-MODE-ILLEGAL' },
    );
  });

  it('显式 isPackaged:false + 无 manifest + 无 ASTER_DEP_IDP_DINGTALK_MODE → development/mock（裸开发可跑通）', async () => {
    // 回归：末端兜底曾无条件 real，导致未落 manifest 的开发环境被堵成 production 并抛缺凭证
    const resolved = await resolveIdentityDependency({ isPackaged: false, env: {}, clock });
    expect(resolved.mode).toBe('mock');
    expect(resolved.profileId).toBe('dingtalk-v1');
    expect(resolved.credentials.appKey).toBe('synthetic-dingtalk-v1-app-key');
  });

  it('M2：模拟 app.getAppPath() 下存在 config/manifest → 打包态解析为 real', async () => {
    // 与 scripts/build.mjs 的落点一致：<app root>/config/external-deps.manifest.json
    const appRoot = await mkdtemp(path.join(os.tmpdir(), 'aster-app-'));
    await mkdir(path.join(appRoot, 'config'), { recursive: true });
    const manifestPath = path.join(appRoot, 'config', 'external-deps.manifest.json');
    await writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        deps: [
          {
            depId: 'idp.dingtalk',
            modes: { production: 'real', development: 'mock', default: 'real' },
          },
        ],
      }),
      'utf8',
    );
    const resolved = await resolveIdentityDependency({
      isPackaged: true,
      configManifestPath: manifestPath,
      env: {},
      ...GATEWAY,
      clock,
    });
    expect(resolved.mode).toBe('real');
  });

  it('M2：打包态清单缺失 → ASTER-DEP-CONTRACT-MISMATCH（不静默回落 real）', async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), 'aster-app-'));
    const manifestPath = path.join(appRoot, 'config', 'external-deps.manifest.json');
    const attempt = resolveIdentityDependency({
      isPackaged: true,
      configManifestPath: manifestPath,
      env: {},
      ...REAL_CREDS,
      clock,
    });
    await expect(attempt).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
      cause: expect.stringContaining('配置清单缺失'),
    });
  });

  it('M2：非打包态清单缺失不报错（开发态跳过解析，掩盖的正是打包分发路径）', async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), 'aster-app-'));
    const resolved = await resolveIdentityDependency({
      isPackaged: false,
      configManifestPath: path.join(appRoot, 'config', 'external-deps.manifest.json'),
      env: {},
      clock,
    });
    expect(resolved.mode).toBe('mock');
  });

  it('运行形态替身给出非布尔值（null / 字符串 / 数字）→ 仍 production + real + 恰好 1 条 warn', async () => {
    for (const value of [null, 'true', 1] as const) {
      vi.resetModules();
      vi.doMock('electron', () => ({ app: { isPackaged: value } }));
      const fresh = await import('./dependency-registry.js');
      const warns: DepEnvWarnEvent[] = [];
      const resolved = await fresh.resolveIdentityDependency({
        env: {},
        onWarn: (event) => warns.push(event),
        ...GATEWAY,
        clock,
      });
      expect(resolved.mode, String(value)).toBe('real');
      expect(warns, String(value)).toHaveLength(1);
      expect(warns[0]).toMatchObject({
        code: 'ASTER-DEP-PACKAGED-UNKNOWN',
        envName: 'production',
      });
    }

    // 恢复静态导入所用的模块实例，避免污染同文件后续用例
    vi.doUnmock('electron');
    vi.resetModules();
  });

  it('任何来源下 production + mock 均抛 ASTER-DEP-MODE-ILLEGAL', async () => {
    await expect(
      resolveIdentityDependency({ mode: 'mock', isPackaged: true, env: {}, clock }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });

    await expect(
      resolveIdentityDependency({
        isPackaged: false,
        env: { ASTER_ENV: 'production' },
        settingsMode: 'mock',
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });

    await expect(
      resolveIdentityDependency({
        isPackaged: false,
        env: { ASTER_ENV: 'production' },
        defaultMode: 'mock',
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
  });
});

describe('DependencyRegistry.resolve', () => {
  it('未知依赖 → CONTRACT-MISMATCH', () => {
    const registry = new DependencyRegistry({ env: DEV, clock });
    expect(() => registry.resolve('idp.other' as 'idp.dingtalk')).toThrowError(
      expect.objectContaining({ code: 'ASTER-DEP-CONTRACT-MISMATCH' }),
    );
  });

  it('已知依赖透传解析结果', async () => {
    const registry = new DependencyRegistry({
      mode: 'mock',
      isPackaged: false,
      env: DEV,
      clock,
    });
    const resolved = await registry.resolve('idp.dingtalk');
    expect(resolved.depId).toBe('idp.dingtalk');
    expect(resolved.mode).toBe('mock');
  });
});
