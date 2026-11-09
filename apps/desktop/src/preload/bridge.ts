/**
 * 桥对象构造（纯函数，可在 vitest 中真实构造并核验键集合）。
 *
 * 显式标注 `AsterBridge`：preload 少暴露一个通道时，这里在编译期报错；
 * 运行期由 `bridge.test.ts` 再做一次双向差集核验，与 gate:bridge-shape 形成两条独立防线。
 *
 * 作者：Sam（@sam）
 */
import type { AsterBridge, PreloadApi } from '@aster/contracts';

export function createAsterBridge(api: PreloadApi): AsterBridge {
  return { v1: api };
}
