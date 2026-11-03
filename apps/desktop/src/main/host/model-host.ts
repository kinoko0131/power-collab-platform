/**
 * 模型宿主（K1 接线 M3 网关）。
 *
 * 职责：
 * 1. `model.list`：设置记录 + 内置 DeepSeek 默认项派生，永不返回 UNAVAILABLE；
 * 2. `model.chat`：经 `services/model-gateway` 的 `streamChat` 调用 `@aster/model-provider`，
 *    聚合 text/tool/usage 后返回；带 sessionId+turnId 时把 delta 投影为 `text.delta`，
 *    结束时补 `turn.done`；
 * 3. 鉴权：密钥解析走 `ModelSettingsPort`（由 K3 的加密设置仓库实现）。
 *    **K3 尚未接线时 resolveSecret 返回 null，必须报 `ASTER-SECRET-UNAVAILABLE`，不得假装可用。**
 *
 * 边界：本文件不实现加密、不落库、不改 `services/**`；只做端口桥接与事件投影。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import {
  ErrorCodeSchema,
  createAppError,
  type ModelChatResult,
  type ModelListResult,
  type modelChat,
} from '@aster/contracts';
import { createHttpTransport, type Transport } from '@aster/model-provider';
import type { z } from 'zod';
import type { AgentEventInput } from '../agent/event-hub.js';
import { streamChat } from '../services/model-gateway/gateway.js';
import { isGatewayError } from '../services/model-gateway/errors.js';
import type {
  EndpointConfig,
  GatewayChatRequest,
  GatewayLoggerPort,
  StreamTimers,
} from '../services/model-gateway/types.js';
import { adaptTransport, createAdapterFactory } from './model-gateway-bridge.js';
import {
  ALLOWED_HOSTS_ENV,
  isHostAllowed,
  parseAllowlist,
  type ModelProfile,
} from './model-egress.js';

export type ModelChatRequest = z.infer<typeof modelChat.request>;

/** 设置记录的最小视图（结构兼容 @aster/settings ModelSettingsRecord，避免跨包耦合） */
export interface ModelSettingsRecordView {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'deepseek' | 'openai-compatible';
  readonly baseUrl: string;
  readonly model: string;
  readonly keyRef?: string;
  readonly contextWindowLimit?: number;
  readonly maxOutputTokens?: number;
  readonly enabled: boolean;
}

/**
 * K3 设置仓库端口。
 * `resolveSecret` 未接线/未配置时返回 null；K1 据此 fail-closed。
 */
export interface ModelSettingsPort {
  list(): readonly ModelSettingsRecordView[];
  resolveSecret(endpointId: string): Promise<string | null>;
  /** 可选：读取用户选择的模型；缺省时用记录顺序/内置项 */
  getPreferences?(): Promise<{ readonly modelId: string | null } | null>;
}

export interface ModelHostOptions {
  readonly settings?: ModelSettingsPort;
  /** 测试注入：默认 HTTP 传输；cassette/mock 走同一注入点 */
  readonly transport?: Transport;
  readonly streamTimers?: StreamTimers;
  /** 事件出口：主进程注入 AgentEventHub.publish；缺省时不推送 */
  readonly emit?: (input: AgentEventInput) => void;
  readonly now?: () => number;
  /**
   * 出网 profile：生产（打包态）fail-closed，dev 允许官方云端。
   * 缺省按 dev 处理以兼容单测；主进程必须显式传入。
   */
  readonly profile?: ModelProfile;
  /** 管理端显式白名单（生产下追加放行；缺省读 ASTER_MODEL_ALLOWED_HOSTS） */
  readonly allowedHosts?: readonly string[];
}

export interface ModelCancelResult {
  /** 是否有正在进行的流被终止（无在飞回合时为 false） */
  readonly cancelled: boolean;
  /** 中断瞬间已累积的文本；由调用方以 truncated 语义落库，不得当作完整回答 */
  readonly text: string;
}

export interface ModelHost {
  chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult>;
  list(): Promise<ModelListResult>;
  /** 用户中断：按 sessionId+turnId 终止在飞流，并等待其退出后再返回已收文本 */
  cancel(sessionId: string, turnId: string): Promise<ModelCancelResult>;
}

/** 在飞流登记项：cancel 通过它终止上游并读取已累积文本 */
interface ActiveChat {
  readonly controller: AbortController;
  text: string;
  readonly done: Promise<void>;
}

/** 回合键：sessionId/turnId 由 IPC 契约限定为安全 id，用分隔符拼接避免碰撞 */
function activeKey(sessionId: string, turnId: string): string {
  return `${sessionId}\u0000${turnId}`;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * 内置 DeepSeek 官方端点（OpenAI 兼容协议）——**仅 dev/test profile 可见**：
 * - 两个可选模型共享同一把 Key（用户只需填一次，secretId 落在 `deepseek`）；
 * - baseUrl 取官方推荐值 `https://api.deepseek.com`，provider 只拼 `/chat/completions`；
 * - 生产打包态不注入任何云端内置项，只使用部署注入的私有端点（M1 fail-closed）。
 */
const BUILTIN_ENDPOINTS: readonly EndpointConfig[] = [
  {
    id: 'deepseek',
    provider: 'deepseek',
    label: 'DeepSeek Chat',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    keyRef: 'safeStorage://powercollab/api-key.deepseek',
    authStyle: 'bearer',
    enabled: true,
    maxOutputTokens: 8_192,
  },
  {
    id: 'deepseek-reasoner',
    provider: 'deepseek',
    label: 'DeepSeek Reasoner',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-reasoner',
    keyRef: 'safeStorage://powercollab/api-key.deepseek',
    authStyle: 'bearer',
    enabled: true,
    maxOutputTokens: 8_192,
  },
];

const DEFAULT_MAX_OUTPUT_TOKENS = 2_048;

function toEndpoint(record: ModelSettingsRecordView): EndpointConfig {
  return {
    id: record.endpointId,
    provider: record.provider,
    label: record.label,
    baseUrl: record.baseUrl,
    model: record.model,
    ...(record.keyRef !== undefined ? { keyRef: record.keyRef } : {}),
    authStyle: 'bearer',
    enabled: record.enabled,
    maxOutputTokens: record.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
  };
}

function errorCode(code: string): ReturnType<typeof ErrorCodeSchema.safeParse> {
  return ErrorCodeSchema.safeParse(code);
}

/** 网关错误 → 契约错误；未登记码收敛为 ASTER-MODEL-UNKNOWN */
function gatewayFailure(error: unknown, traceId: string, modelId: string): never {
  if (isGatewayError(error)) {
    const parsed = errorCode(error.code);
    if (parsed.success) {
      throw createAppError(parsed.data, traceId, {
        channel: 'aster.v1.model.chat',
        modelId,
        reason: error.code,
        retryableHint: error.retryableHint,
        // partial/已收增量要带给渲染层，避免断流后重发造成重复输出（spec/14 §4.4）
        partial: error.partial,
        receivedDeltas: error.receivedDeltas,
        // 重试边界由运行时执行：这里只透出可判定依据，网关自身不重试（§11）
        attempt: error.attempt,
        ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      });
    }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    throw createAppError('ASTER-MODEL-CANCELLED', traceId, {
      channel: 'aster.v1.model.chat',
      modelId,
    });
  }
  throw createAppError('ASTER-MODEL-UNKNOWN', traceId, {
    channel: 'aster.v1.model.chat',
    modelId,
  });
}

function requestIdFor(traceId: string): string {
  // 网关日志/用量需要稳定 requestId；用 traceId 派生，避免额外计时器依赖
  return `req_${createHash('sha256').update(traceId).digest('hex').slice(0, 24)}`;
}

function defaultLogger(): GatewayLoggerPort {
  return { log: () => undefined };
}

export function createModelHost(options: ModelHostOptions = {}): ModelHost {
  const settings = options.settings;
  const transport: Transport = options.transport ?? createHttpTransport();
  const adapters = createAdapterFactory(transport);
  const gatewayTransport = adaptTransport(transport);
  const now = options.now ?? Date.now;
  const profile: ModelProfile = options.profile ?? 'dev';
  const allowlist = new Set(
    options.allowedHosts !== undefined
      ? options.allowedHosts.map((host) => host.trim().toLowerCase())
      : parseAllowlist(process.env[ALLOWED_HOSTS_ENV]),
  );

  function hostOf(baseUrl: string): string | null {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return null;
    }
  }

  async function catalog(): Promise<{
    readonly endpoints: readonly EndpointConfig[];
    readonly deniedHosts: ReadonlyMap<string, string | null>;
    readonly defaultId: string | null;
  }> {
    let records: readonly ModelSettingsRecordView[] = [];
    try {
      records = settings?.list() ?? [];
    } catch {
      records = []; // 设置仓库不可读时退回内置项，避免打开应用就不可用
    }
    const enabled = records.filter((record) => record.enabled).map(toEndpoint);
    // 出网策略在派发前先过滤：生产下公网端点既不进列表，也不进网关白名单
    const allowed: EndpointConfig[] = [];
    const deniedHosts = new Map<string, string | null>();
    for (const endpoint of enabled) {
      const host = hostOf(endpoint.baseUrl);
      if (profile === 'production' && (host === null || !isHostAllowed(profile, host, allowlist))) {
        deniedHosts.set(endpoint.id, host);
        continue;
      }
      allowed.push(endpoint);
    }
    // 内置云端项只在 dev/test 出现；生产缺私有端点时列表为空，由 chat 拒绝
    const builtins =
      profile === 'dev'
        ? BUILTIN_ENDPOINTS.filter(
            (builtin) => !allowed.some((endpoint) => endpoint.id === builtin.id),
          )
        : [];
    const endpoints = [...builtins, ...allowed];
    let preferred: string | null = null;
    try {
      const preferences = await settings?.getPreferences?.();
      preferred = preferences?.modelId ?? null;
    } catch {
      preferred = null;
    }
    const preferredId =
      preferred !== null && endpoints.some((endpoint) => endpoint.id === preferred)
        ? preferred
        : null;
    const defaultId = preferredId ?? endpoints[0]?.id ?? null;
    return { endpoints, deniedHosts, defaultId };
  }

  function egressDenied(traceId: string, modelId: string, host: string | null): never {
    throw createAppError('ASTER-MODEL-EGRESS-DENIED', traceId, {
      channel: 'aster.v1.model.chat',
      modelId,
      ...(host !== null ? { host } : {}),
      profile,
    });
  }

  function privateEndpointRequired(traceId: string, modelId: string | null): never {
    throw createAppError('ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED', traceId, {
      channel: 'aster.v1.model.chat',
      ...(modelId !== null ? { modelId } : {}),
      profile,
    });
  }

  async function resolveEndpoint(
    request: ModelChatRequest,
  ): Promise<{ endpoint: EndpointConfig; endpoints: readonly EndpointConfig[] }> {
    // 单次快照：列表与默认项来自同一次设置读取，避免调用过程中设置变化导致不一致
    const { endpoints, deniedHosts, defaultId } = await catalog();
    const requested = request.modelId ?? defaultId;
    if (requested === null) {
      // 生产未注入私有端点：直接拒绝，不回落云端、不回落任意默认值
      privateEndpointRequired(request.traceId, null);
    }
    const endpoint = endpoints.find((candidate) => candidate.id === requested);
    if (endpoint === undefined) {
      if (deniedHosts.has(requested)) {
        egressDenied(request.traceId, requested, deniedHosts.get(requested) ?? null);
      }
      if (profile === 'production' && endpoints.length === 0) {
        privateEndpointRequired(request.traceId, requested);
      }
      throw createAppError('ASTER-MODEL-ENDPOINT-UNKNOWN', request.traceId, {
        channel: 'aster.v1.model.chat',
        modelId: requested,
      });
    }
    return { endpoint, endpoints };
  }

  // 在飞流登记：用户中断必须真正终止上游，而不是只把 UI 状态改成 cancelled
  const activeChats = new Map<string, ActiveChat>();

  return {
    async list(): Promise<ModelListResult> {
      const { endpoints, defaultId } = await catalog();
      return {
        models: endpoints.map((endpoint) => ({
          id: endpoint.id,
          displayName: endpoint.label,
          provider: endpoint.provider === 'deepseek' ? 'deepseek' : 'openai-compatible',
          isDefault: endpoint.id === defaultId,
        })),
      };
    },

    async chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult> {
      const { endpoint, endpoints } = await resolveEndpoint(request);
      const key =
        settings === undefined ? null : await settings.resolveSecret(endpoint.id).catch(() => null);
      if (key === null || key.length === 0) {
        // K3 未接线 / 未配置密钥：必须 fail-closed，前端据此引导用户去设置页
        throw createAppError('ASTER-SECRET-UNAVAILABLE', request.traceId, {
          channel: 'aster.v1.model.chat',
          modelId: endpoint.id,
        });
      }

      const endpointMap = new Map(endpoints.map((item) => [item.id, item] as const));
      const allowedHosts = [
        ...new Set([...endpointMap.values()].map((item) => new URL(item.baseUrl).hostname)),
      ];
      const secretCache = new Map<string, string | null>();
      const gatewayRequest: GatewayChatRequest = {
        requestId: requestIdFor(request.traceId),
        endpointId: endpoint.id,
        model: endpoint.model,
        messages: request.messages,
        maxOutputTokens: endpoint.maxOutputTokens,
        metadata: {
          traceId: request.traceId,
          // 网关要求非空 sessionId；无会话时用 traceId 作为诊断标识
          sessionId: request.sessionId ?? request.traceId,
          purpose: 'chat',
        },
      };

      // 带 sessionId+turnId 才做流式投影；两者缺一则纯聚合返回，避免生成半条事件序列
      const streamTarget =
        options.emit !== undefined &&
        request.sessionId !== undefined &&
        request.turnId !== undefined
          ? { emit: options.emit, sessionId: request.sessionId, turnId: request.turnId }
          : null;
      // 仅在可投影（有 sessionId+turnId）时登记在飞流；纯聚合调用不参与用户中断
      let running: {
        readonly key: string;
        readonly entry: ActiveChat;
        readonly signal: AbortSignal;
        readonly settle: () => void;
        readonly detach: () => void;
      } | null = null;
      if (streamTarget !== null) {
        const controller = new AbortController();
        const onAbort = (): void => controller.abort();
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
        const deferredDone = deferred();
        const entry: ActiveChat = { controller, text: '', done: deferredDone.promise };
        const key = activeKey(streamTarget.sessionId, streamTarget.turnId);
        activeChats.set(key, entry);
        running = {
          key,
          entry,
          signal: controller.signal,
          settle: deferredDone.resolve,
          detach: () => signal.removeEventListener('abort', onAbort),
        };
      }

      let text = '';
      let finishReason: ModelChatResult['finishReason'] = 'stop';
      let usage = { promptTokens: 0, completionTokens: 0 };

      try {
        const deps = {
          endpoints: { get: (id: string) => endpointMap.get(id) },
          secrets: {
            resolve: async (candidate: EndpointConfig): Promise<string | null> => {
              if (candidate.id === endpoint.id) return key;
              if (settings === undefined) return null;
              const cached = secretCache.get(candidate.id);
              if (cached !== undefined) return cached;
              const resolved = await settings.resolveSecret(candidate.id).catch(() => null);
              secretCache.set(candidate.id, resolved);
              return resolved;
            },
          },
          adapters,
          transport: gatewayTransport,
          usage: { record: () => undefined },
          logger: defaultLogger(),
          policy: { allowedHosts },
          clock: { now },
          ...(options.streamTimers !== undefined ? { streamTimers: options.streamTimers } : {}),
        };

        for await (const event of streamChat(deps, gatewayRequest, running?.signal ?? signal)) {
          if (event.type === 'gateway.text_delta') {
            const delta = typeof event['delta'] === 'string' ? event['delta'] : '';
            text += delta;
            if (running !== null && delta.length > 0) running.entry.text += delta;
            if (streamTarget !== null && delta.length > 0) {
              streamTarget.emit({
                type: 'text.delta',
                sessionId: streamTarget.sessionId,
                turnId: streamTarget.turnId,
                traceId: request.traceId,
                payload: { text: delta, modelId: endpoint.id },
              });
            }
          } else if (event.type === 'gateway.usage') {
            usage = {
              promptTokens: typeof event['inputTokens'] === 'number' ? event['inputTokens'] : 0,
              completionTokens:
                typeof event['outputTokens'] === 'number' ? event['outputTokens'] : 0,
            };
          } else if (event.type === 'gateway.done') {
            const reason = event['finishReason'];
            if (
              reason === 'stop' ||
              reason === 'length' ||
              reason === 'tool_calls' ||
              reason === 'content_filter'
            ) {
              finishReason = reason;
            }
          }
        }
      } catch (error) {
        if (streamTarget !== null) {
          // partial / receivedDeltas 必须随错误事件一起下发：UI 才能区分“半截内容”与完整结果
          const gateway = isGatewayError(error) ? error : null;
          const code =
            gateway?.code ??
            (error instanceof Error && error.name === 'AbortError'
              ? 'ASTER-MODEL-CANCELLED'
              : 'ASTER-MODEL-UNKNOWN');
          streamTarget.emit({
            type: 'error',
            sessionId: streamTarget.sessionId,
            turnId: streamTarget.turnId,
            traceId: request.traceId,
            payload: {
              code,
              message: error instanceof Error ? error.message : '模型调用失败',
              modelId: endpoint.id,
              partial: gateway?.partial ?? text.length > 0,
              receivedDeltas: gateway?.receivedDeltas ?? (text.length > 0 ? 1 : 0),
              ...(gateway?.retryableHint !== undefined
                ? { retryableHint: gateway.retryableHint }
                : {}),
              ...(gateway?.retryAfterMs !== undefined
                ? { retryAfterMs: gateway.retryAfterMs }
                : {}),
              // 事件流里同样带 attempt，UI 才能知道“这次失败是第几次尝试”
              attempt: gateway?.attempt ?? 1,
            },
          });
        }
        gatewayFailure(error, request.traceId, endpoint.id);
      } finally {
        // 无论成功/失败/取消都要注销，避免后续 cancel 误伤已结束回合
        if (running !== null) {
          running.detach();
          running.settle();
          if (activeChats.get(running.key) === running.entry) activeChats.delete(running.key);
        }
      }

      if (streamTarget !== null) {
        streamTarget.emit({
          type: 'turn.done',
          sessionId: streamTarget.sessionId,
          turnId: streamTarget.turnId,
          traceId: request.traceId,
          payload: { finishReason, usage, modelId: endpoint.id },
        });
      }

      return { text, finishReason, usage, modelId: endpoint.id };
    },

    async cancel(sessionId: string, turnId: string): Promise<ModelCancelResult> {
      const entry = activeChats.get(activeKey(sessionId, turnId));
      if (entry === undefined) return { cancelled: false, text: '' };
      entry.controller.abort();
      // 等待流真正退出：调用方随后落库 cancelled，事件顺序不能倒挂
      await entry.done;
      return { cancelled: true, text: entry.text };
    },
  };
}
