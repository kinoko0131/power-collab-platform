/**
 * 设置存储端口（K1 定义，K3 注入实现）。
 *
 * 密钥加密、钥匙串/加密文件的选择与迁移全部归 K3；K1 只保留端口与 fail-closed 语义：
 * - 端口缺失时 `settings.get/set` 返回 ASTER-SETTINGS-UNAVAILABLE；
 * - 请求携带 apiKey 且端口缺失时返回 ASTER-SECRET-UNAVAILABLE，
 *   明确告诉前端“密钥通道未接通”，绝不把明文密钥写进任何本地存储。
 *
 * 作者：Sam（@sam）
 */
import {
  createAppError,
  type SettingsSaveResult,
  type SettingsSetInput,
  type SettingsSnapshot,
} from '@aster/contracts';

export interface SettingsPort {
  get(traceId: string, signal: AbortSignal): Promise<SettingsSnapshot>;
  set(input: SettingsSetInput, traceId: string, signal: AbortSignal): Promise<SettingsSaveResult>;
}

export interface SettingsGetRequest {
  readonly traceId: string;
}

export interface SettingsSetRequest {
  readonly traceId: string;
  readonly input: SettingsSetInput;
}

export interface SettingsHost {
  get(request: SettingsGetRequest, signal: AbortSignal): Promise<SettingsSnapshot>;
  set(request: SettingsSetRequest, signal: AbortSignal): Promise<SettingsSaveResult>;
}

/** 返回 handlers 可直接使用的 settings 适配器；未注入端口时全部 fail-closed。 */
export function createSettingsHost(port?: SettingsPort): SettingsHost {
  return {
    async get(request: SettingsGetRequest, signal: AbortSignal): Promise<SettingsSnapshot> {
      if (port === undefined) {
        throw createAppError('ASTER-SETTINGS-UNAVAILABLE', request.traceId, {
          channel: 'aster.v1.settings.get',
        });
      }
      return port.get(request.traceId, signal);
    },
    async set(request: SettingsSetRequest, signal: AbortSignal): Promise<SettingsSaveResult> {
      if (port === undefined) {
        // apiKey 是唯一必须经过加密存储的字段：单独给出不可用码，避免前端误以为“设置已保存”
        throw createAppError(
          request.input.apiKey === undefined
            ? 'ASTER-SETTINGS-UNAVAILABLE'
            : 'ASTER-SECRET-UNAVAILABLE',
          request.traceId,
          { channel: 'aster.v1.settings.set' },
        );
      }
      return port.set(request.input, request.traceId, signal);
    },
  };
}
