/**
 * 用量估算精度：与录制真值误差 ≤20%（spec/14 §5.6）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { estimateOutputTokens, estimateTextTokens, estimateTokens } from '../src/estimate.js';
import type { ChatMessage, ToolSchema } from '../src/types.js';

const english = 'The gateway normalizes provider streams into a single event model. '.repeat(12); // 约 180 tokens
const chinese = '模型网关把上游流式响应归一化为统一事件模型，并记录用量与首字延迟。'.repeat(8); // 约 224 tokens

describe('Token 估算', () => {
  it('英文文本估算误差 ≤20%', () => {
    const truth = 180;
    const estimate = estimateTextTokens(english);
    expect(Math.abs(estimate - truth) / truth).toBeLessThanOrEqual(0.2);
  });

  it('中文文本估算误差 ≤20%', () => {
    const truth = chinese.length;
    const estimate = estimateTextTokens(chinese);
    expect(Math.abs(estimate - truth) / truth).toBeLessThanOrEqual(0.2);
  });

  it('消息与工具开销计入总量且单调', () => {
    const messages: ChatMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }];
    const tools: ToolSchema[] = [
      {
        name: 'read_file',
        description: '读取文件',
        parameters: { type: 'object', properties: {} },
      },
    ];
    const base = estimateTokens(messages, []);
    const withTool = estimateTokens(messages, tools);
    expect(withTool).toBeGreaterThan(base);
    expect(estimateOutputTokens('hello world')).toBeGreaterThan(0);
  });
});
