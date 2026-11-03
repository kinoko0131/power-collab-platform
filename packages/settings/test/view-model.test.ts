/**
 * 设置页视图模型：遮罩、降级提示、错误态与重试引导。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { buildSettingsViewModel, explainError } from '../src/view-model.js';
import type { ModelSettingsRecord } from '../src/types.js';

function recordOf(overrides: Partial<ModelSettingsRecord> = {}): ModelSettingsRecord {
  return {
    endpointId: 'dep.deepseek',
    label: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyRef: 'model.dep.deepseek.api_key',
    contextWindowLimit: 65536,
    maxOutputTokens: 8192,
    enabled: true,
    secretStorageMode: 'system-keychain',
    updatedAt: 1,
    ...overrides,
  };
}

describe('设置页视图模型', () => {
  it('只输出遮罩后的密钥，不输出原文', () => {
    const view = buildSettingsViewModel({ record: recordOf(), apiKey: 'sk-live-0123456789abcdef' });
    expect(view.maskedApiKey).toBe('••••cdef');
    expect(JSON.stringify(view).includes('sk-live')).toBe(false);
    expect(view.hasApiKey).toBe(true);
  });

  it('降级存储时给出明确提示', () => {
    const view = buildSettingsViewModel({
      record: recordOf({ secretStorageMode: 'encrypted-file' }),
    });
    expect(view.secretStorageMode).toBe('encrypted-file');
    expect(view.storageNotice).toContain('加密文件');
  });

  it('正常钥匙串存储不出现降级提示', () => {
    const view = buildSettingsViewModel({ record: recordOf() });
    expect(view.storageNotice).toBe('');
  });

  it('错误码映射为可执行的重试引导', () => {
    expect(explainError('ASTER-MODEL-AUTH').retryAction).toBe('edit_settings');
    expect(explainError('ASTER-MODEL-RATE-LIMIT').retryAction).toBe('retry_later');
    expect(explainError('UNKNOWN-CODE').retryAction).toBe('retry');
    const view = buildSettingsViewModel({
      record: recordOf(),
      errorCode: 'SETTINGS-BASE-URL-INSECURE',
      saveState: 'error',
    });
    expect(view.saveState).toBe('error');
    expect(view.error?.title).toContain('不安全');
  });
});
