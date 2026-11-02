/**
 * 应用级 ESLint 配置：继承仓库根规则，仅对本应用内的 mock fixture 放宽相对导入限制。
 * 根规则禁止 `../../` 是为了阻止跨包引用；本应用 fixture 位于同一包内，
 * 该相对路径不构成跨包依赖，故仅在此目录关闭该规则，其余规则保持不变。
 * 作者：Sam（@sam）
 */
import rootConfig from '../../eslint.config.js';

export default [
  ...rootConfig,
  {
    files: ['src/api/mock/fixtures/**/*.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
];
