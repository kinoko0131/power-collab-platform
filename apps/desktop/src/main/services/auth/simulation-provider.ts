/**
 * 仿真实现的唯一接缝（AGENTS.md §13.3：仿真只允许替换传输层，且必须从发布产物排除）。
 *
 * 业务代码（依赖注册表、auth 组合根）只依赖本模块的签名，不直接 import 仿真实现。
 * 发布打包（`pack` / `dist:mac` / `dist:win`）时，`scripts/esbuild-simulation-exclusion.mjs`
 * 把本模块整体替换成同签名的 `simulation-provider.release-stub.ts`，仿真实现及其合成数据
 * 因此不会被拉进 bundle——被替换的是"实现"，不是"分支判断"，mode 解析与守卫保持一份。
 *
 * 判定与规则只有一份：见 scripts/gates/simulation-exclusion-guard.mjs。
 *
 * 作者：Sam（@sam）
 */
import http from 'node:http';
import path from 'node:path';

import { loadIdentityProfile } from './fixture-profile.js';
import { createMockTransport } from './mock-transport.js';
import type { IdentityProfile } from './fixture-profile.js';
import type { MockTransportOptions } from './mock-transport.js';
import type { IdentityCredentials } from './dependency-registry.js';
import type { HttpTransport } from './types.js';

/** 开发态 cassette 资产的默认根目录（相对进程 cwd，绝不进发布产物） */
export function defaultFixturesRoot(): string {
  return path.resolve(process.cwd(), 'fixtures/mock/dingtalk-oidc');
}

/**
 * 合成凭证：只用于回放，不来自真实环境，也不写日志。
 * 形态上刻意与真实凭证可区分（`synthetic-` 前缀），便于产物门禁反查。
 */
export function mockCredentials(profileId: string): IdentityCredentials {
  return {
    appKey: `synthetic-${profileId}-app-key`,
    appSecret: `synthetic-${profileId}-client-secret`,
  };
}

export function loadSimulationProfile(profileDir: string): Promise<IdentityProfile> {
  return loadIdentityProfile(profileDir);
}

export function createSimulationTransport(
  profile: IdentityProfile,
  options: MockTransportOptions,
): HttpTransport {
  return createMockTransport(profile, options);
}

/** 触发本地回环回调；非 200 视为模拟失败，交由 AuthService 映射 AUTH-2001 */
function requestCallback(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      response.resume();
      response.once('end', () => {
        if (response.statusCode === 200) resolve();
        else reject(new Error(`mock 回调失败: HTTP ${response.statusCode ?? 'unknown'}`));
      });
    });
    request.once('error', reject);
    request.setTimeout(5000, () => request.destroy(new Error('mock 回调超时')));
  });
}

/**
 * 开发态 mock 身份源的「自模拟浏览器」。
 *
 * 外部卡点（无钉钉凭证 / 无真实浏览器交互）时必须能本地跑通全链路：
 * 从授权地址取出 `redirect_uri` 与 `state`，向本地回环回调补上合成 code，
 * 等价于用户完成一次授权。真实模式绝不走此路径，发布产物不含此实现。
 */
export function createMockBrowserOpener(): (authorizeUrl: string) => Promise<void> {
  return async (authorizeUrl) => {
    const authorize = new URL(authorizeUrl);
    const redirectUri = authorize.searchParams.get('redirect_uri');
    const state = authorize.searchParams.get('state');
    if (redirectUri === null || state === null) {
      throw new Error('授权地址缺少 redirect_uri/state');
    }
    const callback = new URL(redirectUri);
    // cassette 仅按 grantType 匹配，code 只需非空；不得写入日志
    callback.searchParams.set('code', 'mock-auth-code');
    callback.searchParams.set('state', state);
    await requestCallback(callback.toString());
  };
}
