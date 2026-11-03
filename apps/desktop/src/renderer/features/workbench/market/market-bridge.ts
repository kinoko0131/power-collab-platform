/**
 * 市场桥探测：只读 `window.aster.v1.market`，不直连网关、不读取令牌。
 *
 * 三条通道（list / install / invoke）由 preload 暴露；旧版主进程缺市场面时
 * 桥为 null，界面走空态并保留刷新入口，不崩溃。
 *
 * 作者：Sam（@sam）
 */
import type { PreloadApi } from '@aster/contracts';

export type MarketBridge = PreloadApi['market'];

export function readMarketBridge(): MarketBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: { market?: MarketBridge } } }).aster;
  return api?.v1?.market ?? null;
}
