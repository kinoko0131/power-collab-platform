/**
 * 本机运行期解析钩子：把 `.ts` 源码里的 `./x.js` 说明符映射回 `x.ts`。
 * 背景：仓库统一用 tsc/bundler 风格的 `.js` 后缀（`verbatimModuleSyntax` 要求），
 * 而 Node 22 的类型剥离只支持显式 `.ts` 后缀；本机用 `node src/main.ts` 直跑时需要这层桥。
 * 仅本地/联调使用；部署产物应走编译产物，不依赖此钩子。
 * 作者：Sam（@sam）
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromTs = typeof context.parentURL === 'string' && context.parentURL.endsWith('.ts');
    if (fromTs && specifier.startsWith('.') && specifier.endsWith('.js')) {
      try {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      } catch {
        // 真实的 .js 文件仍然按原样解析
        return nextResolve(specifier, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
