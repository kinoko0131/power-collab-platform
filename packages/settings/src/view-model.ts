/**
 * 设置页视图模型（渲染进程只消费该结构，UI 层不接触密钥）。
 *
 * 约束：
 * - 密钥字段只出现 `maskedApiKey`，不出现原文；
 * - 降级存储（加密文件）必须显示提示；
 * - 错误态必须给出可重试动作，而不是只显示文案。
 *
 * 作者：Sam（@sam）
 */
import { maskSecret } from './mask.js';
import type { ModelSettingsRecord, SecretStorageMode } from './types.js';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export interface ErrorGuidance {
  title: string;
  detail: string;
  /** 用户可执行动作；`null` 表示只能修改配置 */
  retryAction: 'retry' | 'retry_later' | 'edit_settings' | 'relogin' | null;
}

export interface SettingsViewModel {
  endpointId: string;
  label: string;
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowLimit: number;
  maxOutputTokens: number;
  enabled: boolean;
  maskedApiKey: string | null;
  hasApiKey: boolean;
  secretStorageMode: SecretStorageMode;
  storageNotice: string;
  saveState: SaveState;
  error: ErrorGuidance | null;
}

export function buildSettingsViewModel(input: {
  record: ModelSettingsRecord;
  apiKey?: string;
  saveState?: SaveState;
  errorCode?: string | null;
  storageNotice?: string;
}): SettingsViewModel {
  const hasApiKey = input.record.keyRef !== undefined;
  return {
    endpointId: input.record.endpointId,
    label: input.record.label,
    provider: input.record.provider,
    baseUrl: input.record.baseUrl,
    model: input.record.model,
    contextWindowLimit: input.record.contextWindowLimit,
    maxOutputTokens: input.record.maxOutputTokens,
    enabled: input.record.enabled,
    maskedApiKey: input.apiKey !== undefined ? maskSecret(input.apiKey) : hasApiKey ? '••••' : null,
    hasApiKey,
    secretStorageMode: input.record.secretStorageMode,
    storageNotice:
      input.record.secretStorageMode === 'encrypted-file'
        ? (input.storageNotice ?? '系统钥匙串不可用，密钥已降级为本地加密文件存储。')
        : '',
    saveState: input.saveState ?? 'idle',
    error:
      input.errorCode === undefined || input.errorCode === null
        ? null
        : explainError(input.errorCode),
  };
}

const GUIDANCE: Record<string, ErrorGuidance> = {
  'SETTINGS-BASE-URL-INSECURE': {
    title: '端点地址不安全',
    detail: '请使用 HTTPS；仅本机回环地址（127.0.0.1/localhost）允许 HTTP。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-BASE-URL-CREDENTIAL': {
    title: '端点地址含凭证',
    detail: '请移除 URL 中的用户名/密码，API Key 只通过密钥字段配置。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-ENDPOINT-ID-INVALID': {
    title: '端点标识不合法',
    detail: '端点标识必须是 3-64 位小写字母、数字或 . _ -，不能是 URL。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-API-KEY-INVALID': {
    title: 'API Key 格式不正确',
    detail: '请检查是否包含空格或不可见字符。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-KEYCHAIN-FAILED': {
    title: '无法写入系统钥匙串',
    detail: '已保留原有配置；可重试，或改为加密文件存储后重试保存。',
    retryAction: 'retry',
  },
  'SETTINGS-SECRET-CORRUPTED': {
    title: '本地密钥文件损坏',
    detail: '请重新输入 API Key 保存以恢复。',
    retryAction: 'edit_settings',
  },
  'ASTER-MODEL-AUTH': {
    title: '模型鉴权失败',
    detail: 'API Key 可能已失效或无权限，请在设置页更新后重试。',
    retryAction: 'edit_settings',
  },
  'ASTER-MODEL-RATE-LIMIT': {
    title: '请求过于频繁',
    detail: '已按上游提示等待后自动重试；也可稍后手动重试。',
    retryAction: 'retry_later',
  },
  'ASTER-MODEL-TIMEOUT': {
    title: '模型响应超时',
    detail: '请检查网络或私有端点负载，可重试。',
    retryAction: 'retry',
  },
  'ASTER-MODEL-CONTEXT': {
    title: '上下文超出限制',
    detail: '请缩短对话或下调 context 上限配置。',
    retryAction: 'edit_settings',
  },
};

const FALLBACK: ErrorGuidance = {
  title: '操作失败',
  detail: '请查看诊断信息后重试。',
  retryAction: 'retry',
};

export function explainError(code: string): ErrorGuidance {
  return GUIDANCE[code] ?? FALLBACK;
}
