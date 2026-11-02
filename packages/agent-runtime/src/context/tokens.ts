/**
 * Token 估算与预算分配（spec/12 §8.1、§8.3）。
 * 估算只用于「是否触发压缩」的本地决策；与 provider usage 偏差超过 20% 时以 provider 为准。
 *
 * 作者：Sam（@sam）
 */
import type { ContentKind, ContextLayerName, ContextMessage, TokenBudget } from './types.js';

/** CJK 与全角标点按 1.5 字符/token 估算 */
const CJK_PATTERN =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/u;

/** 总体安全余量：估算偏小比偏大更危险 */
const SAFETY_MARGIN = 1.1;

export const LAYER_BUDGETS: Readonly<
  Record<Exclude<ContextLayerName, 'instruction' | 'selection'>, { ratio: number; cap: number }>
> = {
  system: { ratio: 0.08, cap: Number.POSITIVE_INFINITY },
  rules: { ratio: 0.07, cap: 20_000 },
  repoMap: { ratio: 0.1, cap: 30_000 },
  retrieval: { ratio: 0.35, cap: 80_000 },
  conversation: { ratio: 0.25, cap: 60_000 },
  toolResults: { ratio: 0.15, cap: 40_000 },
};

export const OUTPUT_RESERVE_MIN = 4_096;
export const OUTPUT_RESERVE_MAX = 32_768;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 单段文本估算：ASCII chars/4 + CJK chars/1.5，代码额外 +10%，最后整体 +10% */
export function estimateTokens(text: string, kind: ContentKind = 'text'): number {
  let ascii = 0;
  let cjk = 0;
  for (const char of text) {
    if (CJK_PATTERN.test(char)) {
      cjk += 1;
    } else {
      ascii += 1;
    }
  }
  const raw = Math.ceil(ascii / 4) + Math.ceil(cjk / 1.5);
  const codeBonus = kind === 'code' ? Math.ceil(raw * 0.1) : 0;
  return Math.ceil((raw + codeBonus) * SAFETY_MARGIN);
}

/** 按 token 上限截断文本；先粗估，再二分收敛，避免逐字符循环 */
export function sliceToTokens(text: string, maxTokens: number, kind: ContentKind = 'text'): string {
  if (maxTokens <= 0) {
    return '';
  }
  if (estimateTokens(text, kind) <= maxTokens) {
    return text;
  }
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (estimateTokens(text.slice(0, mid), kind) <= maxTokens) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return text.slice(0, low);
}

/** 输出预留：clamp(10% × window, 4096, 32768) */
export function outputReserveOf(windowTokens: number): number {
  return Math.floor(clamp(windowTokens * 0.1, OUTPUT_RESERVE_MIN, OUTPUT_RESERVE_MAX));
}

/** 生成预算：输入 + 预留 ≤ 0.9 × 窗口；压缩触发 0.8、目标 0.6（相对 window - reserve） */
export function createTokenBudget(windowTokens: number): TokenBudget {
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) {
    throw new RangeError('windowTokens 必须为正数');
  }
  const outputReserve = outputReserveOf(windowTokens);
  const usable = Math.max(0, windowTokens - outputReserve);
  const layers = {} as Record<Exclude<ContextLayerName, 'instruction' | 'selection'>, number>;
  for (const [name, config] of Object.entries(LAYER_BUDGETS) as [
    keyof typeof LAYER_BUDGETS,
    { ratio: number; cap: number },
  ][]) {
    layers[name] = Math.floor(Math.min(windowTokens * config.ratio, config.cap));
  }
  return {
    windowTokens,
    outputReserve,
    inputLimit: Math.max(0, Math.floor(windowTokens * 0.9) - outputReserve),
    triggerTokens: Math.floor(usable * 0.8),
    targetTokens: Math.floor(usable * 0.6),
    layers,
  };
}

export function shouldCompact(estimatedTokens: number, budget: TokenBudget): boolean {
  return estimatedTokens > budget.triggerTokens;
}

/** 消息级估算：正文 + 工具调用标识（不含 tool_result，由结果层单独计费） */
export function estimateMessageTokens(message: ContextMessage): number {
  let total = estimateTokens(message.content, message.kind ?? 'text');
  for (const call of message.toolCalls ?? []) {
    total += estimateTokens(`${call.tool}:${call.callId}`);
  }
  return total;
}

/** provider 回传 usage 后校正：偏差超过 20% 以 provider 为准并记录漂移 */
export function reconcileUsage(
  estimated: number,
  providerUsage: number | undefined,
): { readonly tokens: number; readonly drift: boolean } {
  if (providerUsage === undefined || providerUsage <= 0) {
    return { tokens: estimated, drift: false };
  }
  const drift = estimated > 0 && Math.abs(providerUsage - estimated) / estimated > 0.2;
  return { tokens: providerUsage, drift };
}
