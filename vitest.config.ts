import path from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * 单元/契约/安全共用一套 Node 环境配置。
 *
 * 覆盖率口径（B-02）：
 * - 全项目真实执行 thresholds：行 ≥90、分支 ≥75，不足即让 `test:coverage` 失败；
 * - 安全核心 5 个文件（guard/router/window/security/handlers）纳入统计，其单文件
 *   行 ≥90 / 分支 ≥80 的门槛由 `scripts/gates/coverage-core.mjs` 依据
 *   `coverage/coverage-summary.json` 逐文件判定（v8 thresholds 不支持按 glob 分级）。
 *
 * 别名与 tsconfig.base.json 的 paths 对齐，测试不得使用跨包相对路径。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@aster/contracts': path.resolve('packages/contracts/src/index.ts'),
      '@aster/agent-runtime': path.resolve('packages/agent-runtime/src/index.ts'),
      '@aster/extension-host': path.resolve('packages/extension-host/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'test/unit/**/*.test.ts',
      'test/contract/**/*.test.ts',
      'test/security/**/*.test.ts',
      'packages/**/*.test.ts',
      'apps/desktop/src/**/*.test.ts',
      // 服务端包（M3 identity 等）已删除独立配置、统一走根配置（spec/35 SC-4）
      'services/**/*.test.ts',
      // 管理后台：DOM 用例在文件头声明 @vitest-environment jsdom
      'apps/admin-console/src/**/*.test.{ts,tsx}',
      // 管理后台服务端：授权拒绝路径必须进 g1（不能只有 happy path）
      'apps/admin-server/{src,test}/**/*.test.ts',
    ],
    // 显式排除 node_modules：自定义 exclude 会覆盖 Vitest 默认排除项，
    // 否则依赖包（如 zod）自带的测试文件会被误收集。
    exclude: ['**/node_modules/**', 'apps/desktop/src/e2e/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'packages/contracts/src/**/*.ts',
        'packages/agent-runtime/src/**/*.ts',
        /*
         * M2 的三个子模块（tool-bus / checkpoint / context）暂未拆包，但已在上一条
         * agent-runtime 的 glob 匹配面内，合入后自动计入分母，不因「未拆包」漏算、
         * 也不得用 exclude 绕过。实测（INT + M2 干净合并树）：checkpoint/store.ts 行 74.06 /
         * 分支 75.43，全局行 93.27 / 分支 84.55，未触发 90/75 阈值；缺口由 M2 补测而非调阈值。
         */
        'apps/desktop/src/main/lifecycle/logger.ts',
        'apps/desktop/src/main/lifecycle/agent-supervisor.ts',
        'apps/desktop/src/preload/api.ts',
        'apps/desktop/src/main/ipc/guard.ts',
        // 安全核心：来源校验/超时/沙箱/权限全部纳入分母，避免"未统计=视为达标"
        'apps/desktop/src/main/ipc/router.ts',
        'apps/desktop/src/main/ipc/handlers.ts',
        'apps/desktop/src/main/window.ts',
        'apps/desktop/src/main/security.ts',
        // M1/M3 模块包与主进程服务：合入 main 后自动进入覆盖率分母，
        // 任何新包都不得通过 exclude 排除（当前分支尚未合入，匹配 0 文件属预期）
        'packages/workspace-fs/src/**/*.ts',
        'packages/editor-host/src/**/*.ts',
        'packages/model-provider/src/**/*.ts',
        'packages/settings/src/**/*.ts',
        'packages/identity-client/src/**/*.ts',
        'apps/desktop/src/main/services/**/*.ts',
        // 服务端包（M3 identity 等）源码同样不得漏出分母
        'services/**/src/**/*.ts',
        // 管理后台源码：含 .tsx，测试代码必须由 exclude 剔除，避免虚高
        'apps/admin-console/src/**/*.{ts,tsx}',
      ],
      exclude: ['**/*.test.ts', '**/*.test.tsx', '**/index.ts', '**/public-api.ts'],
      // 真实生效的全局阈值：任一项不足，进程以非 0 退出
      thresholds: {
        lines: 90,
        branches: 75,
      },
    },
  },
});
