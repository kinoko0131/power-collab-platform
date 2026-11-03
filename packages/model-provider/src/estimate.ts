/**
 * Token 估算（spec/14 §5.6、§7.5）。
 *
 * 精度口径：同步估算（±20% 视为可用）；超限时按估算值展开收敛，
 * 契约记录会在 usage 缺失时标注 `estimated = true`。
 *
 * 作者：Sam（@sam）
 */
import type { ChatMessage, ToolSchema } from './types.js';

const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const ASCII_PER_TOKEN = 4;
const MESSAGE_OVERHEAD = 4;
const TOOL_OVERHEAD = 8;

export function estimateTextTokens(text: string): number {
  let cjk = 0;
  let ascii = 0;
  for (const char of text) {
    if (CJK.test(char)) cjk += 1;
    else ascii += 1;
  }
  return cjk + Math.ceil(ascii / ASCII_PER_TOKEN);
}

export function estimateTokens(messages: ChatMessage[], tools: ToolSchema[] = []): number {
  let total = 3;
  for (const message of messages) {
    total += MESSAGE_OVERHEAD;
    total += estimateTextTokens(message.role);
    for (const part of message.content) {
      if (part.type === 'text') total += estimateTextTokens(part.text);
      else if (part.type === 'image')
        total += 85; // 图片按保守固定值，不在本地解码
      else total += 16;
    }
    if (message.toolCalls !== undefined) {
      for (const call of message.toolCalls) {
        total += estimateTextTokens(call.name);
        total += estimateTextTokens(JSON.stringify(call.arguments));
      }
    }
  }
  for (const tool of tools) {
    total += TOOL_OVERHEAD;
    total += estimateTextTokens(tool.name) + estimateTextTokens(tool.description);
    total += estimateTextTokens(JSON.stringify(tool.parameters));
  }
  return total;
}

export function estimateOutputTokens(text: string): number {
  return estimateTextTokens(text);
}
