#!/usr/bin/env node
/**
 * esbuild 插件：打包构建时把「仿真接缝」替换成 fail-closed 替身（AGENTS.md §13.3）。
 *
 * 为什么替换实现而不是删分支：mode 解析、守卫与错误码是同一份代码，删分支等于在发布态
 * 维护第二套逻辑；替换模块本体后，仿真实现及其合成数据根本不进依赖图，业务代码零改动。
 *
 * 触发条件（刻意与 ASTER_BUILD_PROFILE 分开）：只有出包脚本 `pack` / `dist:mac` / `dist:win`
 * 设置 `ASTER_EXCLUDE_SIMULATION=1`。`build:desktop` 与本地取证跑的是开发态 bundle，
 * 仍需能解析出 mock 模式；安装包才是发布产物，只有它必须"包里不含仿真"。
 * 判定与规则内核在 scripts/gates/simulation-exclusion-guard.mjs，本文件只负责构建期落点。
 *
 * 作者：Sam（@sam）
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

export const EXCLUSION_ENV = 'ASTER_EXCLUDE_SIMULATION';
export const SEAM_REL = 'src/main/services/auth/simulation-provider.ts';
export const STUB_REL = 'src/main/services/auth/simulation-provider.release-stub.ts';

/** 只有显式 `=1` 才剥离；拼错取值不得静默生效，也不得静默放行 */
export function isExclusionRequested(env = process.env) {
  const value = env[EXCLUSION_ENV];
  if (value === undefined || value === '') return false;
  if (value !== '1') {
    throw new Error(
      `${EXCLUSION_ENV} 只接受 "1"（收到 ${JSON.stringify(value)}）：不猜取值，fail-closed`,
    );
  }
  return true;
}

/**
 * @param {string} appRoot apps/desktop 绝对路径
 * @param {{seam?: string, stub?: string}} [overrides] 仅供自测构造反例
 */
export function simulationExclusionPlugin(appRoot, overrides = {}) {
  const seam = path.resolve(appRoot, overrides.seam ?? SEAM_REL);
  const stub = path.resolve(appRoot, overrides.stub ?? STUB_REL);
  // 构建期硬依赖：接缝或替身缺失即中止，绝不静默出一个"看起来构建成功了"的含仿真包
  if (!existsSync(seam)) throw new Error(`仿真接缝模块缺失：${seam}（§13.3 剥离无法执行）`);
  if (!existsSync(stub)) throw new Error(`仿真替身缺失：${stub}（§13.3 剥离无法执行）`);
  return {
    name: 'simulation-exclusion',
    setup(build) {
      // 业务侧 intra-package import 一律写成 './simulation-provider.js'（TS ESM 约定）；
      // 该正则不会命中 simulation-provider.release-stub.ts，替身自身无递归替换风险
      build.onResolve({ filter: /simulation-provider\.js$/ }, () => ({ path: stub }));
    },
  };
}
