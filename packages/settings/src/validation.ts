/**
 * 设置校验：把不安全/不可能的配置挡在写入前（spec/31 §2.2）。
 *
 * 判定口径：
 * - Base URL 必须 HTTPS；仅回环地址允许 HTTP（本地私有网关）。
 * - 端点标识必须稳定、可审计，且不得是裸 URL（禁止 endpointId 直连）。
 * - context 上限与输出上限的关系必须自洽。
 *
 * 作者：Sam（@sam）
 */
import type { ModelSettingsInput, ValidationError, ValidationResult } from './types.js';

export type BaseUrlResult = { ok: true; value: string } | { ok: false; error: ValidationError };

const ENDPOINT_ID = /^[a-z][a-z0-9._-]{2,63}$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** 控制字符会污染日志与命令行，禁止进入模型名与密钥 */
function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function error(code: string, message: string): ValidationResult {
  return { ok: false, error: { code, message } };
}

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK.has(hostname);
}

/** 返回规范化 Base URL（去尾斜杠），校验失败返回错误码 */
export function validateBaseUrl(raw: string): BaseUrlResult {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      error: { code: 'SETTINGS-BASE-URL-INVALID', message: 'Base URL 不是合法 URL' },
    };
  }
  if (url.username !== '' || url.password !== '') {
    return {
      ok: false,
      error: { code: 'SETTINGS-BASE-URL-CREDENTIAL', message: 'Base URL 不得内嵌凭证' },
    };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    return {
      ok: false,
      error: { code: 'SETTINGS-BASE-URL-INSECURE', message: '仅允许 HTTPS，HTTP 仅限回环地址' },
    };
  }
  if (url.search !== '' || url.hash !== '') {
    return {
      ok: false,
      error: { code: 'SETTINGS-BASE-URL-INVALID', message: 'Base URL 不得包含查询串或片段' },
    };
  }
  const normalized = `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  return { ok: true, value: normalized };
}

export function validateModelSettings(input: ModelSettingsInput): ValidationResult {
  if (!ENDPOINT_ID.test(input.endpointId)) {
    return error(
      'SETTINGS-ENDPOINT-ID-INVALID',
      'endpointId 必须是 3-64 位小写标识，禁止直接使用 URL',
    );
  }
  const url = validateBaseUrl(input.baseUrl);
  if (!url.ok) return url;
  const base = url.value;

  if (input.label.trim() === '' || input.label.length > 64) {
    return error('SETTINGS-LABEL-INVALID', '显示名称必须为 1-64 个字符');
  }
  if (input.provider !== 'deepseek' && input.provider !== 'openai-compatible') {
    return error('SETTINGS-PROVIDER-INVALID', '不支持的 Provider');
  }
  if (input.model.trim() === '' || input.model.length > 128 || hasControlChars(input.model)) {
    return error('SETTINGS-MODEL-INVALID', '模型名必须为 1-128 个可见字符');
  }
  if (input.contextWindowLimit < 1024 || input.contextWindowLimit > 1_048_576) {
    return error('SETTINGS-CONTEXT-LIMIT-INVALID', 'context 上限必须在 1024 到 1048576 之间');
  }
  const maxOutput =
    input.maxOutputTokens ?? Math.min(8192, Math.floor(input.contextWindowLimit / 4));
  if (maxOutput <= 0 || maxOutput > input.contextWindowLimit / 2) {
    return error(
      'SETTINGS-MAX-OUTPUT-INVALID',
      'maxOutputTokens 必须为正且不超过 context 上限的一半',
    );
  }
  if (input.apiKey !== undefined) {
    if (input.apiKey.length < 8 || hasControlChars(input.apiKey) || /\s/.test(input.apiKey)) {
      return error('SETTINGS-API-KEY-INVALID', 'API Key 必须是 8 位以上、无空白字符的字符串');
    }
  }
  const value: ModelSettingsInput = {
    endpointId: input.endpointId,
    label: input.label.trim(),
    provider: input.provider,
    baseUrl: base,
    model: input.model.trim(),
    contextWindowLimit: input.contextWindowLimit,
    maxOutputTokens: maxOutput,
    enabled: input.enabled,
  };
  if (input.apiKey !== undefined) value.apiKey = input.apiKey;
  return { ok: true, value };
}
