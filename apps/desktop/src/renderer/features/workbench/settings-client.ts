/**
 * 设置页数据适配：授权端点来自 model.list（部署预置清单），
 * 用户侧只读 settings.get 的选择与 keyRef；写入只带 endpointId/apiKey。
 * 密钥仅作为写入参数传给主进程，界面不回显明文。
 *
 * 作者：Sam（@sam）
 */
import type { AsterBridge, ModelRemoveResult, ModelSaveResult } from '@aster/contracts';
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
  if (typeof window === 'undefined') return null;
  const bridge = (window as Window & { readonly aster?: AsterBridge }).aster;
  return bridge === undefined || typeof bridge.v1 !== 'object' ? null : bridge.v1;
}

export async function loadSettings(): Promise<GatewayResult<SettingsForm>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  // 并行取：端点能力值来自授权清单，选择/keyRef 来自用户设置
  const [settingsResult, modelsResult] = await Promise.all([
    preload.settings.get(),
    preload.model.list(),
  ]);
  if (!settingsResult.ok) return mapError(settingsResult.error);
  if (!modelsResult.ok) return mapError(modelsResult.error);

  const selection = settingsResult.value;
  const models = modelsResult.value.models;
  const endpoints: SettingsEndpoint[] = models.map((model) => ({
    endpointId: model.id,
    label: model.displayName,
    provider: model.provider,
    model: model.model,
    contextWindowLimit: model.contextWindowLimit ?? null,
    // keyRef 只对当前选中端点有权威值，其余端点在保存后才有
    keyRef: model.id === selection.endpointId ? (selection.keyRef ?? null) : null,
  }));
  const selected =
    endpoints.find((item) => item.endpointId === selection.endpointId) ??
    endpoints.find((item) => item.endpointId === 'deepseek') ??
    endpoints[0];
  if (selected === undefined) {
    return { ok: true, value: { ...DEFAULT_SETTINGS_FORM, endpoints } };
  }
  return {
    ok: true,
    value: {
      endpointId: selected.endpointId,
      label: selected.label,
      provider: selected.provider,
      model: selected.model,
      apiKey: '',
      contextWindowLimit: selected.contextWindowLimit,
      keyRef: selected.keyRef,
      endpoints,
    },
  };
}

export async function saveSettings(form: SettingsForm): Promise<GatewayResult<SettingsSaveValue>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  // 只写用户自己的配置：端点选择 +（开发构建下的）密钥；运维参数不在入参里
  const result = await preload.settings.set({
    input: {
      endpointId: form.endpointId,
      ...(form.apiKey.length > 0 ? { apiKey: form.apiKey } : {}),
    },
  });
  if (!result.ok) return mapError(result.error);
  return { ok: true, value: { keyRef: result.value.keyRef ?? null } };
}

/** 模型目录项：预置与自定义模型同表展示；source/keyState 只在宿主给出时才有值 */
export interface ModelCatalogItem {
  readonly id: string;
  readonly displayName: string;
  readonly provider: 'deepseek' | 'openai-compatible';
  readonly model: string;
  readonly contextWindowLimit: number | null;
  readonly isDefault: boolean;
  readonly source: 'preset' | 'user' | null;
  readonly keyState: 'none' | 'set' | null;
  /** 仅自定义模型回显地址与“完整 URL”开关 */
  readonly baseUrl: string | null;
  readonly fullUrl: boolean;
}

/** 自定义模型表单提交值（对应 `model.save` 入参） */
export interface CustomModelPayload {
  readonly mode: 'create' | 'update';
  readonly endpointId?: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly fullUrl: boolean;
  readonly model: string;
  readonly contextWindowLimit: number | null;
  readonly maxOutputTokens: number | null;
  readonly apiKey: string;
}

export async function loadModelCatalog(): Promise<GatewayResult<readonly ModelCatalogItem[]>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  const result = await preload.model.list();
  if (!result.ok) return mapError(result.error);
  return {
    ok: true,
    value: result.value.models.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      provider: model.provider,
      model: model.model,
      contextWindowLimit: model.contextWindowLimit ?? null,
      isDefault: model.isDefault,
      source: model.source ?? null,
      keyState: model.keyState ?? null,
      baseUrl: model.baseUrl ?? null,
      fullUrl: model.fullUrl === true,
    })),
  };
}

export async function saveCustomModel(
  payload: CustomModelPayload,
): Promise<GatewayResult<ModelSaveResult>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  const result = await preload.model.save({
    input: {
      mode: payload.mode,
      ...(payload.endpointId === undefined ? {} : { endpointId: payload.endpointId }),
      label: payload.label,
      provider: 'openai-compatible',
      baseUrl: payload.baseUrl,
      fullUrl: payload.fullUrl,
      model: payload.model,
      ...(payload.apiKey.length > 0 ? { apiKey: payload.apiKey } : {}),
      ...(payload.contextWindowLimit === null
        ? {}
        : { contextWindowLimit: payload.contextWindowLimit }),
      ...(payload.maxOutputTokens === null ? {} : { maxOutputTokens: payload.maxOutputTokens }),
      // 新增/修改都先发一次真实请求；失败不落盘
      verify: true,
    },
  });
  if (!result.ok) return mapError(result.error);
  return { ok: true, value: result.value };
}

export async function removeCustomModel(
  endpointId: string,
): Promise<GatewayResult<ModelRemoveResult>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  const result = await preload.model.remove({ input: { endpointId } });
  if (!result.ok) return mapError(result.error);
  return { ok: true, value: result.value };
}

export async function getAppVersion(): Promise<GatewayResult<{ readonly version: string }>> {
  const preload = api();
  if (preload === null)
    return mapError({ code: 'ASTER-IPC-UNIMPLEMENTED', message: 'preload 未注入' });
  const result = await preload.app.getVersion();
  if (!result.ok) return mapError(result.error);
  return { ok: true, value: { version: result.value.version } };
}
