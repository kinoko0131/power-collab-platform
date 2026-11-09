/**
 * 主进程设置服务：选择密钥存储后端并标注降级状态。
 *
 * 职责：
 * - 探测系统钥匙串是否可用（macOS `security` 命令）；
 * - 不可用时降级为加密文件，并把 `storageNotice` 暴露给 UI 与诊断包；
 * - 探测过程失败不得回显任何密钥内容。
 *
 * 依赖通过注入提供（`SettingsServiceDeps`）：跨包入口无法在本任务范围内接线，
 * 详见 reports/M3-MDL/<runId>/contract-requests.md。
 *
 * 作者：Sam（@sam）
 */
export type SecretStorageMode = 'system-keychain' | 'encrypted-file';

export interface SettingsSecretBackend {
  readonly mode: SecretStorageMode;
  readonly degraded: boolean;
  read(ref: string): Promise<string | null>;
  write(ref: string, secret: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

export interface SettingsStorePort {
  readonly secretStorageMode: SecretStorageMode;
  readonly degraded: boolean;
  list(): unknown[];
  resolveSecret(endpointId: string): Promise<string | null>;
}

export interface SettingsServiceDeps {
  /** 探测钥匙串可用性；抛出异常按不可用处理 */
  probeKeychain(): Promise<boolean>;
  createKeychainBackend(): SettingsSecretBackend;
  createEncryptedFileBackend(): SettingsSecretBackend;
  createStore(secret: SettingsSecretBackend): SettingsStorePort;
}

/** M3 应用级设置服务（钥匙串存储形态）；与 K3 的 ApiKeySettings 明确区分 */
export interface AppSettings {
  readonly store: SettingsStorePort;
  readonly storageMode: SecretStorageMode;
  readonly degraded: boolean;
  /** 降级时必须展示的提示文案；正常钥匙串为空 */
  readonly storageNotice: string;
}

export const KEYCHAIN_UNAVAILABLE_NOTICE =
  '系统钥匙串不可用，API Key 已降级为本地加密文件存储（非钥匙串）。';

export async function createSettingsService(deps: SettingsServiceDeps): Promise<AppSettings> {
  let available = false;
  try {
    available = await deps.probeKeychain();
  } catch {
    available = false;
  }

  let secret: SettingsSecretBackend;
  if (available) {
    try {
      secret = deps.createKeychainBackend();
    } catch {
      secret = deps.createEncryptedFileBackend();
    }
  } else {
    secret = deps.createEncryptedFileBackend();
  }

  const store = deps.createStore(secret);
  const degraded = secret.degraded;
  return {
    store,
    storageMode: secret.mode,
    degraded,
    storageNotice: degraded ? KEYCHAIN_UNAVAILABLE_NOTICE : '',
  };
}
