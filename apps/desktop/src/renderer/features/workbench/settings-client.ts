/**
 * 设置页数据适配：只使用 K1 权威通道 settings.get / settings.set（window.aster.v1），
 * 密钥仅作为写入参数传给主进程，界面不回显明文。
 *
 * 作者：Sam（@sam）
 */
import type { AsterBridge, SettingsSnapshot } from '@aster/contracts';
import type { GatewayResult } from './types.js';
import {
  DEFAULT_SETTINGS_FORM,
  type SettingsEndpoint,
  type SettingsForm,
  type SettingsSaveValue,
} from './views/settings-view.js';

function mapError(error: {
  readonly code: string;
  readonly message: string;
}): GatewayResult<never> {
  return {
    ok: false,
    error: { code: error.code, message: error.message, recoverAction: 'retry' },
  };
}

function api(): AsterBridge['v1'] | null {
  return typeof window === 'undefined' || typeof window.aster?.v1 !== 'object'
    ? null
    : window.aster.v1;
}

export async function loadSettings(): Promise<GatewayResult<SettingsForm>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  const result = await preload.settings.get();
  if (!result.ok) return mapError(result.error);
  const records: SettingsSnapshot['records'] = result.value.records;
  // 端点清单由部署/服务端下发，桌面端只读展示，不接受用户自由填写
  const endpoints: SettingsEndpoint[] = records.map((record) => ({
    endpointId: record.endpointId,
    label: record.label,
    provider: record.provider,
    baseUrl: record.baseUrl,
    model: record.model,
    contextWindowLimit: record.contextWindowLimit,
    keyRef: record.keyRef ?? null,
  }));
  const record = records.find((item) => item.provider === 'deepseek') ?? records[0];
  if (record === undefined) {
    return { ok: true, value: { ...DEFAULT_SETTINGS_FORM, endpoints } };
  }
  return {
    ok: true,
    value: {
      endpointId: record.endpointId,
      label: record.label,
      provider: record.provider,
      baseUrl: record.baseUrl,
      model: record.model,
      apiKey: '',
      contextWindowLimit: record.contextWindowLimit,
      maxOutputTokens: record.maxOutputTokens,
      enabled: record.enabled,
      keyRef: record.keyRef ?? null,
      endpoints,
    },
  };
}

export async function saveSettings(form: SettingsForm): Promise<GatewayResult<SettingsSaveValue>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  const result = await preload.settings.set({
    input: {
      endpointId: form.endpointId,
      label: form.label,
      provider: form.provider,
      baseUrl: form.baseUrl,
      model: form.model,
      ...(form.apiKey.length > 0 ? { apiKey: form.apiKey } : {}),
      contextWindowLimit: form.contextWindowLimit,
      maxOutputTokens: form.maxOutputTokens,
      enabled: form.enabled,
    },
  });
  if (!result.ok) return mapError(result.error);
  return { ok: true, value: { keyRef: result.value.record?.keyRef ?? null } };
}
