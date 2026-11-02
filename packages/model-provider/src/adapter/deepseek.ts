/**
 * DeepSeek 官方适配器（spec/14 §4.1）。
 *
 * 已知能力：`tool_choice` 完整、流式返回 usage、推理内容位于 `reasoning_content`。
 * 端点约定：`baseUrl` 形如 `https://api.deepseek.com/v1`，本模块只拼 `/chat/completions`。
 *
 * 作者：Sam（@sam）
 */
import { createOpenAiCompatibleAdapter } from './openai-compatible.js';
import type { ProviderAdapter, Transport } from '../types.js';

export function createDeepSeekAdapter(transport: Transport): ProviderAdapter {
  return createOpenAiCompatibleAdapter({
    provider: 'deepseek',
    reasoningField: 'reasoning_content',
    toolChoiceSupport: 'full',
    streamUsage: true,
    supportsModelsList: false,
    transport,
  });
}
