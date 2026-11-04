/**
 * API Key 的标识与引用派生规则（唯一来源）。
 *
 * 读、写、删、模型列表展示都从这里取值，禁止在端点定义或调用点手写字符串：
 * - secretId：`api-key.<endpointId>`
 * - keyRef：`safeStorage://powercollab/<secretId>`
 *
 * 旧版内置端点曾让 reasoner 与 chat 共用 `api-key.deepseek`。为兼容这类旧状态，
 * 提供一条**只读回落**：优先新键，缺失时读旧键；不回写、不做迁移。
 * 保留理由：用户已录入的 Key 不应因标识修正而失效，且删除时必须能一并清掉旧键。
 *
 * 作者：Sam（@sam）
 */
export function apiKeySecretId(endpointId: string): string {
  return `api-key.${endpointId}`;
}

export function secretKeyRef(secretId: string): string {
  return `safeStorage://powercollab/${secretId}`;
}

export function apiKeyKeyRef(endpointId: string): string {
  return secretKeyRef(apiKeySecretId(endpointId));
}

/** 旧共享 Key 的读取候选：仅 reasoner 有历史遗留 */
export function legacyApiKeySecretId(endpointId: string): string | null {
  return endpointId === 'deepseek-reasoner' ? apiKeySecretId('deepseek') : null;
}
