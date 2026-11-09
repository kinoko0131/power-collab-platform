import path from 'node:path';
import { defineConfig } from 'vitest/config';

// 验收用例专用配置（spec/51 §6.1「裁决 A：建仓内 runner」第一步）。
//
// 为什么必须独立成一份配置，而不是塞进 vitest.config.ts：
// 1) 收集面不同——本配置只收 docs/acceptance 下 cases 目录里的 .test.ts（spec/34 的 20 条强制用例转写），
//    与 g1 的单测/契约/安全集合互不重叠，避免验收断言混进覆盖率分母后稀释阈值口径；
// 2) 判定口径不同——验收套的「红」是允许的（登记欠账后仍 PASS，见 scripts/gates/acceptance-debt.mjs），
//    g1 的红是阻断；两者混在一份配置里会让门禁的判定对象无法分离；
// 3) 本配置不带 coverage.thresholds，防止有人通过改这份文件间接动到 g1 的阈值资产
//    （阈值只在 vitest.config.ts，且该文件已入 tests.lock）。
//
// 别名与 tsconfig.base.json 的 paths 对齐：验收用例只走包入口，不引用包内部文件（AGENTS §2）。
export default defineConfig({
  resolve: {
    alias: {
      '@aster/contracts': path.resolve('packages/contracts/src/index.ts'),
      '@aster/agent-runtime': path.resolve('packages/agent-runtime/src/index.ts'),
      '@aster/settings': path.resolve('packages/settings/src/index.ts'),
      '@aster/editor-host': path.resolve('packages/editor-host/src/index.ts'),
      '@aster/model-provider': path.resolve('packages/model-provider/src/index.ts'),
      '@aster/identity-client': path.resolve('packages/identity-client/src/index.ts'),
      '@aster/workspace-fs': path.resolve('packages/workspace-fs/src/index.ts'),
      '@aster/extension-host': path.resolve('packages/extension-host/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    // 收集面写死为「验收档案的模块目录下 cases 用例」，不得扩到 packages/apps（那是 g1 的判定面）。
    //
    // 为什么是 <模块>/cases 一层，而不是归档轮次目录 <模块>/<轮次>/cases：
    // 归档轮次里的 *.test.ts 是"一次性反例夹具"，它们的相对导入按 run.sh 的复制布局
    // （`<repo>/.accept/cases/`、`test/acceptance/`）编写，在归档位置上本身就无法解析
    // （实测：`../../apps/desktop/src/main/ipc/guard.js` 从归档路径解析到不存在的目录）。
    // 把它们计入验收套只会产出「路径不可解析」这种与产品无关的红，污染台账。
    // 转写产物统一落在 `<模块码>/cases/TC-*.test.ts`（spec/51 §6.1 第一步）；
    // 归档用例的存量清单由 scripts/gates/acceptance-debt.mjs 以 archivedInPlace 字段如实上报，
    // 不做判定、也不删除，供验收方逐条决定转写或作废。
    include: ['docs/acceptance/*/cases/*.test.ts'],
    // 显式排除 node_modules：自定义 exclude 会覆盖 Vitest 默认排除项
    exclude: ['**/node_modules/**'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
