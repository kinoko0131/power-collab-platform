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
    ignores: ['**/dist/**', '**/node_modules/**', 'coverage/**', 'docs/**', 'vendor/**'],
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
