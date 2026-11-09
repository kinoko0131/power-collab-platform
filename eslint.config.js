import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * 边界规则是本仓库“进程即权限边界”的第一道静态防线：
 * 反向依赖一旦被 import 就直接报错，避免靠人工评审记忆。
 */
export default tseslint.config(
  {
    // `.qoder/worktrees/**` 是代理/工具在本仓库内创建的隔离工作树（1.2G 的另一份仓库检出）。
    // 它不是本仓库源码：其中 `docs/acceptance/**` 等文件在根配置里本就免检，被嵌套路径重新计入后
    // 会产生与本仓库规则无关的红。这里只排除工作树目录本身，`.qoder/` 下若出现真实源码仍会被检查。
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'coverage/**',
      'docs/**',
      'vendor/**',
      '.qoder/worktrees/**',
      // R02 归档反例脚本需相对引用仓库根 vitest.config.js 才能复现历史取证环境；
      // 其 sha256 已固定在同目录 report.json 中，改写文件会破坏证据完整性。
      // 它不是产品源码，单独排除该文件（不排除整个 reports/，其余证据脚本照常受检）。
      'reports/M1-T02/path-guard-side-effect-proof/mutation.config.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // 构建与门禁脚本是 Node ESM，需要 process/console 等 Node 全局
    files: ['**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      'no-console': ['error', { allow: ['error'] }],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@aster/workspace-core', '@aster/storage'],
              message: '仅主进程可依赖 workspace-core/storage；其他进程走契约。',
            },
            {
              group: ['@aster/*/src/**'],
              message: '禁止跨包引用内部文件，必须从包入口 index.ts 导入。',
            },
            {
              group: ['../../**'],
              message: '禁止跨包相对路径引用，必须走包入口。',
            },
          ],
        },
      ],
    },
  },
  {
    /**
     * admin-server 是独立叶子应用（同仓单包）：`src/http/routes/**` → `src/db/**` 这类
     * `../../` 引用仍在同一个包内，不属于「跨包相对路径」。
     * 因此只禁止真正逃出该应用的相对路径（`../../../**` 起即可覆盖更深的越界），
     * 跨包入口规则（@aster/*）保持不变。
     */
    files: ['apps/admin-server/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@aster/workspace-core', '@aster/storage'],
              message: '仅主进程可依赖 workspace-core/storage；其他进程走契约。',
            },
            {
              group: ['@aster/*/src/**'],
              message: '禁止跨包引用内部文件，必须从包入口 index.ts 导入。',
            },
            {
              group: ['../../../**'],
              message: 'admin-server 内禁止引用应用目录之外的文件，跨包必须走包入口。',
            },
          ],
        },
      ],
    },
  },
  {
    // 渲染进程不得触碰 Node / Electron 能力（spec/11 §2.2）
    files: ['apps/desktop/src/renderer/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['electron', 'electron/*'], message: '渲染进程禁止依赖 electron。' },
            { group: ['node:*'], message: '渲染进程禁止依赖 Node 内置模块。' },
            { group: ['../../**'], message: '禁止跨包相对路径引用，必须走包入口。' },
          ],
        },
      ],
    },
  },
  {
    /**
     * 测试需要直连 apps/desktop 内部实现做单元级验证。
     * 仅对 test/** 放宽跨包相对导入；生产代码仍受上面的规则约束。
     */
    files: ['test/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@aster/workspace-core', '@aster/storage'],
              message: '测试不得依赖主进程专属的存储/工作区实现。',
            },
            {
              group: ['@aster/*/src/**'],
              message: '禁止跨包引用内部文件，必须从包入口 index.ts 导入。',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
