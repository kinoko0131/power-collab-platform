/**
 * 渲染进程的 window 类型声明：只暴露 preload 白名单 API。
 * 使用 type-only import，运行时不会引入任何包。
 *
 * 作者：Sam（@sam）
 */
import type { AsterBridge } from '@aster/contracts';

/** 构建期注入：仅开发构建为 true */
declare global {
  const __ASTER_DEV_BUILD__: boolean;
}

declare global {
  interface Window {
    readonly aster: AsterBridge;
  }
}

export {};
