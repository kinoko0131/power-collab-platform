/**
 * 设置宿主桥接（集成层）：把 K3 的 ApiKeySettings 接到 K1 的 SettingsPort / ModelSettingsPort。
 *
 * 为什么要这一层：两侧接口是不同阶段独立长出来的——
 * - K1 端口：`get(traceId, signal)` / `set(input, traceId, signal)`，模型侧 `list()` 同步；
 * - K3 服务：`snapshot()` / `set(input)` / `readApiKey(endpointId)`，全部异步。
 * 这里只做形状适配与一次快照缓存，不复制任何加密或落盘逻辑（权威仍在 K3）。
 *
 * 密钥回退：历史内置端点曾让 `deepseek-reasoner` 与 `deepseek-chat` 共用一把 Key
 * （旧键 `api-key.deepseek`）。回落规则已下沉到 `ApiKeySettings.readApiKey`：
 * 优先新键，缺失时读旧键，不回写；本层只做一次调用，不再保留第二套候选列表。
 *
 * 作者：Sam（@sam）
 */
import type { SettingsPort } from '../host/settings-host.js';
import type { ModelSettingsPort } from '../host/model-host.js';
import type { ApiKeySettings, SettingsRecord } from '../services/settings/api-key-settings.js';
import { createSettingsHostAdapter } from '../services/settings/api-key-settings.js';

export interface SettingsBridge {
  readonly settings: SettingsPort;
  readonly model: ModelSettingsPort;
  /** 启动预热：让同步的 model.list() 首次调用就能看到已存记录 */
  prime(): Promise<void>;
}

export function createSettingsBridge(service: ApiKeySettings): SettingsBridge {
  const adapter = createSettingsHostAdapter(service);
  // 缓存的是“授权端点清单”，不是用户设置记录：模型侧只读这份
  let cached: readonly SettingsRecord[] = [];

  async function refresh(): Promise<void> {
    cached = await service.authorizedEndpoints();
  }

  return {
    async prime() {
      // 读取失败不能阻塞启动：设置损坏时模型侧回退内置项，由 settings.get 暴露 ASTER-SETTINGS-STORE
      await refresh().catch(() => undefined);
    },

    settings: {
      get: (traceId, signal) => adapter.get({ traceId }, signal),
      async set(input, traceId, signal) {
        const result = await adapter.set({ traceId, input }, signal);
        // 写入成功后刷新缓存：model.list 立即反映新端点，不必等下次启动
        await refresh().catch(() => undefined);
        return result;
      },
    },

    model: {
      // exactOptionalPropertyTypes：未写入密钥的记录不能带 keyRef: undefined
      list: () =>
        cached.map(({ keyRef, ...rest }) => ({
          ...rest,
          ...(keyRef === undefined ? {} : { keyRef }),
        })),
      async resolveSecret(endpointId) {
        const result = await service.readApiKey(endpointId);
        // 解密失败按不可用处理（模型侧统一报 ASTER-SECRET-UNAVAILABLE），绝不降级为明文
        if (!result.ok) return null;
        return typeof result.value === 'string' && result.value.length > 0 ? result.value : null;
      },
      async getPreferences() {
        const snapshot = await service.snapshot();
        return { modelId: snapshot.preferences.modelId };
      },
    },
  };
}
