/**
 * 设置校验：URL 协议、端点标识、上下文与输出上限、密钥形态。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isLoopbackHost, validateBaseUrl, validateModelSettings } from '../src/validation.js';
import type { ModelSettingsInput } from '../src/types.js';

function inputOf(overrides: Partial<ModelSettingsInput> = {}): ModelSettingsInput {
  return {
    endpointId: 'dep.deepseek',
    label: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    contextWindowLimit: 65536,
    enabled: true,
    ...overrides,
  };
}

describe('validateModelSettings', () => {
  it('接受 HTTPS 端点并规范化尾斜杠', () => {
    const result = validateModelSettings(inputOf({ baseUrl: 'https://api.deepseek.com/v1/' }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.baseUrl).toBe('https://api.deepseek.com/v1');
      expect(result.value.maxOutputTokens).toBe(8192);
    }
  });

  it('拒绝公网 HTTP 与 URL 内嵌凭证', () => {
    expect(validateModelSettings(inputOf({ baseUrl: 'http://api.deepseek.com/v1' })).ok).toBe(
      false,
    );
    const withCredential = validateModelSettings(
      inputOf({ baseUrl: 'https://user:pass@api.deepseek.com/v1' }),
    );
    expect(withCredential.ok).toBe(false);
    if (!withCredential.ok) expect(withCredential.error.code).toBe('SETTINGS-BASE-URL-CREDENTIAL');
  });

  it('允许回环地址使用 HTTP（本地私有网关）', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(validateModelSettings(inputOf({ baseUrl: 'http://127.0.0.1:8080/v1' })).ok).toBe(true);
    expect(validateModelSettings(inputOf({ baseUrl: 'http://localhost:11434/v1' })).ok).toBe(true);
  });

  it('拒绝把 URL 当作 endpointId（直连禁令的写入侧拦截）', () => {
    const result = validateModelSettings(inputOf({ endpointId: 'https://evil.example/v1' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SETTINGS-ENDPOINT-ID-INVALID');
  });

  it('拒绝越界 context 与不合法的输出上限', () => {
    expect(validateModelSettings(inputOf({ contextWindowLimit: 512 })).ok).toBe(false);
    expect(validateModelSettings(inputOf({ contextWindowLimit: 2_000_000 })).ok).toBe(false);
    const tooLarge = validateModelSettings(
      inputOf({ contextWindowLimit: 4096, maxOutputTokens: 4096 }),
    );
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.error.code).toBe('SETTINGS-MAX-OUTPUT-INVALID');
  });

  it('拒绝含空白的 API Key，且不回显原文', () => {
    const result = validateModelSettings(inputOf({ apiKey: 'sk-abc def 123456' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message.includes('sk-abc')).toBe(false);
  });

  it('validateBaseUrl 拒绝查询串与片段', () => {
    expect(validateBaseUrl('https://api.deepseek.com/v1?x=1').ok).toBe(false);
    expect(validateBaseUrl('https://api.deepseek.com/v1#x').ok).toBe(false);
    expect(validateBaseUrl('not-a-url').ok).toBe(false);
  });
});
