/**
 * 内置模型端点定义（dev/test 可见）。
 *
 * 这里同时是“内置端点是否视同已授权”的唯一事实来源：
 * - 定义清单只写一次，模型目录与设置授权判定都从这里取；
 * - 内置项不写入部署预置的 `model-endpoints.json`，因此授权判断必须走
 *   `isBuiltinEndpointId` 这条单点规则，禁止在别处再复制一份 ID 列表。
 *
 * 作者：Sam（@sam）
 */
export interface BuiltinEndpointDefinition {
  readonly id: string;
  readonly provider: 'deepseek';
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  /** 两个内置模型共享同一把 Key（secretId 落在 deepseek） */
  readonly keyRef: string;
  readonly maxOutputTokens: number;
  readonly contextWindow: number;
}

/** 与 host/model-gateway-bridge 的 DEFAULT_CONTEXT_WINDOW_TOKENS 同值（固定能力值） */
const BUILTIN_CONTEXT_WINDOW = 32_768;

export const BUILTIN_ENDPOINTS: readonly BuiltinEndpointDefinition[] = [
  {
    id: 'deepseek',
    provider: 'deepseek',
    label: 'DeepSeek Chat',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    keyRef: 'safeStorage://powercollab/api-key.deepseek',
    maxOutputTokens: 8_192,
    contextWindow: BUILTIN_CONTEXT_WINDOW,
  },
  {
    id: 'deepseek-reasoner',
    provider: 'deepseek',
    label: 'DeepSeek Reasoner',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-reasoner',
    keyRef: 'safeStorage://powercollab/api-key.deepseek',
    maxOutputTokens: 8_192,
    contextWindow: BUILTIN_CONTEXT_WINDOW,
  },
];

const BUILTIN_ENDPOINT_IDS: ReadonlySet<string> = new Set(BUILTIN_ENDPOINTS.map(({ id }) => id));

/** 内置端点视同已授权的唯一判定点 */
export function isBuiltinEndpointId(endpointId: string): boolean {
  return BUILTIN_ENDPOINT_IDS.has(endpointId);
}
