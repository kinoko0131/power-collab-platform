/**
 * 发布态替身：与 simulation-provider.ts 同导出、同签名，但每个入口一律 fail-closed 抛错。
 *
 * 由 `apps/desktop/scripts/esbuild-simulation-exclusion.mjs` 在打包构建时替换接缝模块。
 * 本文件不得 import 任何仿真实现（fixture-profile / mock-transport），否则被"替换"的
 * 只是调用点，仿真代码仍会随依赖图进入安装包（AGENTS.md §13.3）。
 * `simulation-excluded-from-release` 是产物门禁正向核验的标记：包内必须有它，
 * 才能区分"剥离生效"与"代码恰好不在"。
 * 导出集合必须与接缝逐字相等——接缝一旦新增仿真入口而替身没跟上，发布态该入口就会失去
 * fail-closed 落点；这条不变量由 scripts/gates/simulation-exclusion-guard.mjs 判定，不靠人记。
 *
 * 作者：Sam（@sam）
 */
import { DependencyError } from './dependency-errors.js';
import type { IdentityProfile } from './fixture-profile.js';
import type { MockTransportOptions } from './mock-transport.js';
import type { IdentityCredentials } from './dependency-registry.js';
import type { HttpTransport } from './types.js';

/**
 * 发布态统一阻断：只报入口与标识，不报完整路径、不报内容、不报凭证。
 * 打包态 mode 只会解析出 real；能走到这里说明模式解析已被绕过，必须阻断而非降级。
 */
function blocked(entry: string): never {
  throw new DependencyError(
    'ASTER-DEP-MODE-ILLEGAL',
    `simulation-excluded-from-release（AGENTS.md §13.3）：${entry}`,
  );
}

/** 只保留最后一段，避免把开发者机器的绝对路径带进错误详情（§7.7） */
function tailSegment(p: string): string {
  return p.split('/').pop() ?? '';
}

export function defaultFixturesRoot(): string {
  return blocked('defaultFixturesRoot');
}

export function mockCredentials(profileId: string): IdentityCredentials {
  return blocked(`mockCredentials(profileId=${profileId})`);
}

export function loadSimulationProfile(profileDir: string): Promise<IdentityProfile> {
  return blocked(`loadSimulationProfile(profile=${tailSegment(profileDir)})`);
}

export function createSimulationTransport(
  profile: IdentityProfile,
  options: MockTransportOptions,
): HttpTransport {
  return blocked(
    `createSimulationTransport(profile=${profile.manifest.profileId},faults=${options.faultIds?.length ?? 0})`,
  );
}

export function createMockBrowserOpener(): (authorizeUrl: string) => Promise<void> {
  return blocked('createMockBrowserOpener');
}
