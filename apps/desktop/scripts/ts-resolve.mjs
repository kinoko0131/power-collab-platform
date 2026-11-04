/**
 * 本机运行期解析钩子：把 `.ts` 源码里的 `./x.js` 说明符映射回 `x.ts`。
 * 桌面端审计导出 CLI 用 `node --import` 直接跑 TS 源码时需要这层桥；部署产物不依赖它。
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
        return nextResolve(specifier, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
