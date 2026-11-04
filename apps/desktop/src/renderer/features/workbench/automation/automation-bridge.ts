/**
 * 自动化桥探测：只读 `window.aster.v1.automation`，不直连网关、不读令牌。
 * 旧版主进程缺自动化通道时桥为 null，界面落在可刷新的提示态，不伪造数据。
 *
 * 作者：Sam（@sam）
 */
import type { PreloadApi } from '@aster/contracts';

export type AutomationBridge = PreloadApi['automation'];

export function readAutomationBridge(): AutomationBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: { automation?: AutomationBridge } } }).aster;
  return api?.v1?.automation ?? null;
}
