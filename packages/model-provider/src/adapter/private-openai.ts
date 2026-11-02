/**
 * OpenAI 兼容私有端点适配器（spec/14 §4.2）。
 *
 * 私有网关普遍存在的差异：`tool_choice=required` 不被支持、流式不返回 usage、
 * 推理字段命名不统一。默认按最保守能力构造，由能力探测结果覆盖。
 *
 * 作者：Sam（@sam）
 */
import { createOpenAiCompatibleAdapter } from './openai-compatible.js';
import type { OpenAiCompatibleOptions } from './openai-compatible.js';
import type { ProviderAdapter, Transport } from '../types.js';

export type PrivateOpenAiOptions = Omit<OpenAiCompatibleOptions, 'provider' | 'transport'>;

export function createPrivateOpenAiAdapter(
  transport: Transport,
  overrides: PrivateOpenAiOptions = {},
): ProviderAdapter {
  return createOpenAiCompatibleAdapter({
    provider: 'openai-compatible',
    reasoningField: 'reasoning',
    toolChoiceSupport: 'auto_only',
    streamUsage: false,
    supportsModelsList: false,
    transport,
    ...overrides,
  });
}
