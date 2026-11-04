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
import { createTokenBudget, estimateMessageTokens, estimateTokens } from '@aster/agent-runtime';
import {
  createHttpTransport,
  type ErrorClass,
  type ToolCall,
  type Transport,
} from '@aster/model-provider';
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
import {
  adaptTransport,
  createAdapterFactory,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
} from './model-gateway-bridge.js';
import { decideRetry } from './model-retry.js';
import {
  ALLOWED_HOSTS_ENV,
  isHostAllowed,
  parseAllowlist,
  type ModelProfile,
} from './model-egress.js';
import { BUILTIN_ENDPOINTS as BUILTIN_ENDPOINT_DEFS } from '../services/settings/builtin-endpoints.js';
import { apiKeyKeyRef } from '../services/settings/api-key-ref.js';
import type { UserEndpointView, VerifyDraft } from './model-settings-host.js';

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
  /** 自定义模型的“完整 URL”开关；预置端点恒为缺省 */
  readonly fullUrl?: boolean;
  /** 端点来源：预置或用户自定义；缺省按预置处理 */
  readonly source?: 'preset' | 'user';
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
  /**
   * 非用户取消的断流落库回调（由装配根接到回合端口）：
   * 只在流已产生内容或需要记录错误码时调用；取消/成功不触发。
   */
  readonly onStreamFailure?: (input: StreamFailureInput) => void | Promise<void>;
  /** 测试注入：退避等待；缺省真实定时器，且可被取消打断 */
  readonly retrySleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  /** 测试注入：退避抖动来源；缺省 Math.random */
  readonly retryRandom?: () => number;
  /** cancel 等待上限；超时按“已取消”返回并强制注销登记项（默认 5s） */
  readonly cancelTimeoutMs?: number;
  /**
   * 用户自定义端点（同步快照）：与设置记录合并进同一次 catalog 读取。
   * 写入侧已保证 ID 不与预置冲突；这里仍做同源防御，避免两处来源漂移。
   */
  readonly userEndpoints?: () => readonly UserEndpointView[];
}

/** 断流失败的最小落库信息；文本为已累积的部分输出 */
export interface StreamFailureInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly text: string;
  readonly code: string;
  readonly receivedDeltas: number;
}

export interface ModelCancelResult {
  /** 是否有正在进行的流被终止（无在飞回合时为 false） */
  readonly cancelled: boolean;
  /** 中断瞬间已累积的文本；由调用方以 truncated 语义落库，不得当作完整回答 */
  readonly text: string;
  /** true 表示底层未响应 abort、已按等待上限强制注销（调用方仍按已取消落库） */
  readonly forced?: boolean;
}

export interface ModelHost {
  chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult>;
  list(): Promise<ModelListResult>;
  /** 当前默认端点的上下文窗口；供主进程回合上下文预算使用（可选，测试替身可不实现） */
  contextWindow?(): Promise<number>;
  /** 用户中断：按 sessionId+turnId 终止在飞流，并等待其退出后再返回已收文本 */
  cancel(sessionId: string, turnId: string): Promise<ModelCancelResult>;
  /**
   * 连通性测试：用草稿参数发一次真实请求，不写设置/密钥/审计。
   * 与 chat 共用同一 transport 与同一出网策略；失败按模型域错误码抛出。
   */
  verify(draft: VerifyDraft, traceId: string, signal: AbortSignal): Promise<void>;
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
 * - 定义与授权规则集中在 `services/settings/builtin-endpoints.ts`，此处只补齐网关注入字段；
 * - 生产打包态不注入任何云端内置项，只使用部署注入的私有端点（M1 fail-closed）。
 */
const BUILTIN_ENDPOINTS: readonly EndpointConfig[] = BUILTIN_ENDPOINT_DEFS.map((builtin) => ({
  ...builtin,
  // keyRef 由 endpointId 单点派生，与密钥写入/读取/删除使用同一规则
  keyRef: apiKeyKeyRef(builtin.id),
  authStyle: 'bearer',
  enabled: true,
}));

const DEFAULT_MAX_OUTPUT_TOKENS = 2_048;

function toEndpoint(record: ModelSettingsRecordView): EndpointConfig {
  return {
    id: record.endpointId,
    provider: record.provider,
    label: record.label,
    baseUrl: record.baseUrl,
    model: record.model,
    ...(record.keyRef !== undefined ? { keyRef: record.keyRef } : {}),
    ...(record.contextWindowLimit !== undefined
      ? { contextWindowLimit: record.contextWindowLimit }
      : {}),
    authStyle: 'bearer',
    enabled: record.enabled,
    maxOutputTokens: record.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    // 预算值来自设置记录；缺省回落到网关的同一常量，避免多处魔数
    contextWindow: record.contextWindowLimit ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
    ...(record.fullUrl === true ? { fullUrl: true } : {}),
    ...(record.source === undefined ? {} : { source: record.source }),
    ...(record.keyRef === undefined ? {} : { keyRef: record.keyRef }),
  };
}

function errorCode(code: string): ReturnType<typeof ErrorCodeSchema.safeParse> {
  return ErrorCodeSchema.safeParse(code);
}

/** 网关错误 → 契约错误；未登记码收敛为 ASTER-MODEL-UNKNOWN */
function gatewayFailure(
  error: unknown,
  traceId: string,
  modelId: string,
  attemptOverride?: number,
): never {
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
        attempt: attemptOverride ?? error.attempt,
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
    ...(attemptOverride !== undefined ? { attempt: attemptOverride } : {}),
  });
}

function requestIdFor(traceId: string): string {
  // 网关日志/用量需要稳定 requestId；用 traceId 派生，避免额外计时器依赖
  return `req_${createHash('sha256').update(traceId).digest('hex').slice(0, 24)}`;
}

/**
 * 请求前输入 token 估算：复用 agent-runtime 的同一估算口径。
 * 只用于 fail-closed 预算判定，不作为计费值；与 provider usage 的差异由上层对账。
 */
function estimateRequestTokens(messages: ModelChatRequest['messages']): number {
  let total = 0;
  for (const message of messages) {
    const text = message.content
      .map((part) => {
        if (part.type === 'text') return part.text;
        if (part.type === 'image') return part.artifactRef;
        return part.path;
      })
      .join('\n');
    total += estimateMessageTokens({
      seq: 0,
      role: message.role,
      content: text,
      toolCalls: (message.toolCalls ?? []).map((call) => ({
        callId: call.id,
        tool: call.name,
      })),
    });
    for (const call of message.toolCalls ?? []) {
      total += estimateTokens(JSON.stringify(call.arguments) ?? '');
    }
  }
  return total;
}

/**
 * 超预算压缩（spec/54 §10）：
 * 保留系统消息与最近对话，从最早处成对丢弃；结果仍超输入上限返回 null（走硬失败）。
 * 渲染层手拼 messages 与主进程自建上下文共用这一处降级。
 */
function compactRequestMessages(
  messages: ModelChatRequest['messages'],
  inputLimit: number,
): ModelChatRequest['messages'] | null {
  const system = messages.filter((message) => message.role === 'system');
  let kept = messages.filter((message) => message.role !== 'system');
  while (kept.length > 1 && estimateRequestTokens([...system, ...kept]) > inputLimit) {
    kept = kept.slice(2);
  }
  const candidate = [...system, ...kept];
  return estimateRequestTokens(candidate) <= inputLimit ? candidate : null;
}

function defaultLogger(): GatewayLoggerPort {
  return { log: () => undefined };
}

function abortError(): Error {
  return Object.assign(new Error('模型请求已取消'), { name: 'AbortError' });
}

/** 可被取消打断的退避等待：返回 true 表示正常睡满，false 表示被 abort */
async function sleepOrAbort(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  return await new Promise<boolean>((resolve) => {
    const finish = (completed: boolean): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const onAbort = (): void => finish(false);
    const timer = setTimeout(() => finish(true), delayMs);
    // 退避计时不应阻止进程退出
    (timer as { unref?: () => void }).unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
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
    const users = options.userEndpoints?.() ?? [];
    if (users.length > 0) {
      records = [
        ...records.map((item) => ({ ...item, source: 'preset' as const })),
        ...users
          .filter((item) => !records.some((row) => row.endpointId === item.endpointId))
          .map((item) => ({ ...item, source: 'user' as const })),
      ];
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
    async verify(draft, traceId, signal) {
      // 白名单与 chat 派发前同一判定：测试请求同样不得越界
      const host = hostOf(draft.baseUrl);
      if (host === null || !isHostAllowed(profile, host, allowlist)) {
        throw createAppError('ASTER-MODEL-EGRESS-DENIED', traceId, {
          channel: 'aster.v1.model.save',
          ...(host !== null ? { host } : {}),
          profile,
        });
      }
      const url = draft.fullUrl
        ? draft.baseUrl
        : `${draft.baseUrl.replace(/\/+$/u, '')}/chat/completions`;
      let response;
      try {
        response = await transport.open(
          {
            url,
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json',
              authorization: `Bearer ${draft.apiKey}`,
            },
            body: {
              model: draft.model,
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: Math.min(draft.maxOutputTokens, 64),
              stream: false,
            },
          },
          signal,
        );
      } catch (error) {
        if (signal.aborted) {
          throw createAppError('ASTER-MODEL-TIMEOUT', traceId, {
            channel: 'aster.v1.model.save',
            host,
          });
        }
        throw createAppError('ASTER-MODEL-NETWORK', traceId, {
          channel: 'aster.v1.model.save',
          host,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
      if (response.status >= 200 && response.status < 300) {
        await response.text();
        return;
      }
      const code =
        response.status === 401 || response.status === 403
          ? 'ASTER-MODEL-AUTH'
          : response.status === 429
            ? 'ASTER-MODEL-RATE-LIMIT'
            : response.status >= 500
              ? 'ASTER-MODEL-SERVER'
              : 'ASTER-MODEL-BAD-REQUEST';
      throw createAppError(code, traceId, {
        channel: 'aster.v1.model.save',
        host,
        status: response.status,
      });
    },

    async list(): Promise<ModelListResult> {
      const { endpoints, defaultId } = await catalog();
      return {
        models: endpoints.map((endpoint) => ({
          id: endpoint.id,
          displayName: endpoint.label,
          provider: endpoint.provider === 'deepseek' ? 'deepseek' : 'openai-compatible',
          isDefault: endpoint.id === defaultId,
          // 只读能力值：来自授权端点清单，用户侧不可写
          model: endpoint.model,
          ...(endpoint.contextWindowLimit === undefined
            ? {}
            : { contextWindowLimit: endpoint.contextWindowLimit }),
          source: endpoint.source === 'user' ? 'user' : 'preset',
          ...(endpoint.source === 'user'
            ? { keyState: endpoint.keyRef === undefined ? 'none' : 'set' }
            : {}),
          // 用户自己填的地址：仅对自定义模型回显，便于编辑；预置地址仍是运维参数
          ...(endpoint.source === 'user'
            ? { baseUrl: endpoint.baseUrl, fullUrl: endpoint.fullUrl === true }
            : {}),
        })),
      };
    },

    /** 默认端点窗口；无端点时按 32k 估算，chat 仍会用端点预算闸兜底 */
    async contextWindow(): Promise<number> {
      const { endpoints, defaultId } = await catalog();
      const endpoint = endpoints.find((item) => item.id === defaultId) ?? endpoints[0];
      return endpoint?.contextWindow ?? 32_000;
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

      // 发请求前的上下文预算闸：超限先压缩（保留系统消息与最近对话），
      // 压缩后仍超硬上限才拒绝，绝不静默截断成“看起来成功”。
      // 窗口值来自端点配置（设置记录的 contextWindowLimit），预算计算复用 createTokenBudget。
      const budget = createTokenBudget(endpoint.contextWindow);
      const estimatedInputTokens = estimateRequestTokens(request.messages);
      let outboundMessages = request.messages;
      if (estimatedInputTokens > budget.inputLimit) {
        // 先压缩再发；压缩后仍超硬上限才拒绝（保留失败路径，本 spec/54 §10）
        const compacted = compactRequestMessages(request.messages, budget.inputLimit);
        if (compacted === null) {
          throw createAppError('ASTER-MODEL-CONTEXT', request.traceId, {
            channel: 'aster.v1.model.chat',
            modelId: endpoint.id,
            estimatedInputTokens,
            inputLimit: budget.inputLimit,
            windowTokens: budget.windowTokens,
            outputReserve: budget.outputReserve,
            maxOutputTokens: endpoint.maxOutputTokens,
            reason: 'hard_limit_exceeded',
          });
        }
        outboundMessages = compacted;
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
        messages: outboundMessages,
        maxOutputTokens: endpoint.maxOutputTokens,
        ...(request.tools !== undefined && request.tools.length > 0
          ? { tools: request.tools as unknown[] }
          : {}),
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
      // 模型产生的工具调用按流式顺序累积；循环层据此执行并回灌（spec/57 §3）
      const toolCalls: ToolCall[] = [];
      // 运行时侧重试：网关每次只尝试一次，attempt/退避/终止条件由这里统一决策（spec/14 §7.6）
      let attempt = 1;
      let receivedDeltas = 0;
      // 强制取消会先注销登记项：若底层之后才恢复，迟到增量/终态不得再推给前端
      let deregistered = false;
      const control = running?.signal ?? signal;
      const baseRequestId = gatewayRequest.requestId;

      function emitError(input: {
        readonly code: string;
        readonly message: string;
        readonly partial: boolean;
        readonly deltas: number;
        readonly gateway: unknown;
      }): void {
        // 强制取消后不再产生任何迟到事件
        if (streamTarget === null || deregistered) return;
        const gateway = input.gateway;
        streamTarget.emit({
          type: 'error',
          sessionId: streamTarget.sessionId,
          turnId: streamTarget.turnId,
          traceId: request.traceId,
          payload: {
            code: input.code,
            message: input.message,
            modelId: endpoint.id,
            partial: input.partial,
            receivedDeltas: input.deltas,
            attempt,
            ...(isGatewayError(gateway) && gateway.retryableHint !== undefined
              ? { retryableHint: gateway.retryableHint }
              : {}),
            ...(isGatewayError(gateway) && gateway.retryAfterMs !== undefined
              ? { retryAfterMs: gateway.retryAfterMs }
              : {}),
          },
        });
      }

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

        // 重试成功时上一轮没有任何增量（partial=false），因此事件序列仍是连续 text.delta
        while (true) {
          try {
            const attemptRequest: GatewayChatRequest = {
              ...gatewayRequest,
              // 每次尝试必须换 requestId，否则网关日志/用量无法区分重复请求
              requestId: `${baseRequestId}.${String(attempt)}`,
              attempt,
            };
            for await (const event of streamChat(deps, attemptRequest, control)) {
              if (running !== null && activeChats.get(running.key) !== running.entry) {
                deregistered = true;
              }
              if (event.type === 'gateway.text_delta') {
                const delta = typeof event['delta'] === 'string' ? event['delta'] : '';
                // 已强制注销：继续消费底层输出，但不再对外产生任何增量
                if (deregistered) continue;
                text += delta;
                if (running !== null && delta.length > 0) running.entry.text += delta;
                if (delta.length > 0) receivedDeltas += 1;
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
              } else if (event.type === 'gateway.tool_call_done') {
                const call = event['call'];
                if (
                  typeof call === 'object' &&
                  call !== null &&
                  typeof (call as { id?: unknown }).id === 'string' &&
                  typeof (call as { name?: unknown }).name === 'string' &&
                  typeof (call as { arguments?: unknown }).arguments === 'object' &&
                  (call as { arguments?: unknown }).arguments !== null
                ) {
                  toolCalls.push(call as ToolCall);
                }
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
            break;
          } catch (error) {
            // 已被强制注销：静默退出，不重试、不推送、不落库（取消已优先落盘）
            if (deregistered) {
              gatewayFailure(abortError(), request.traceId, endpoint.id, attempt);
            }
            const gateway = isGatewayError(error) ? error : null;
            const aborted =
              control.aborted ||
              gateway?.errorClass === 'cancelled' ||
              (error instanceof Error && error.name === 'AbortError');
            const partial = gateway?.partial ?? receivedDeltas > 0;
            const deltas = gateway?.receivedDeltas ?? receivedDeltas;

            if (aborted) {
              emitError({
                code: 'ASTER-MODEL-CANCELLED',
                message: '模型请求已取消',
                partial,
                deltas,
                gateway,
              });
              gatewayFailure(gateway ?? abortError(), request.traceId, endpoint.id, attempt);
            }

            const decision = decideRetry({
              // 未知分类按不可重试处理，避免把鉴权/参数错误误判为网络抖动
              errorClass: (gateway?.errorClass ?? 'unknown') as ErrorClass,
              retryableHint: gateway?.retryableHint ?? false,
              partial,
              attempt,
              ...(gateway?.retryAfterMs !== undefined
                ? { retryAfterMs: gateway.retryAfterMs }
                : {}),
              ...(options.retryRandom !== undefined ? { random: options.retryRandom } : {}),
            });

            if (decision.retry) {
              if (streamTarget !== null) {
                // 让前端知道在等而不是卡死；该事件不参与文本拼接
                streamTarget.emit({
                  type: 'turn.status',
                  sessionId: streamTarget.sessionId,
                  turnId: streamTarget.turnId,
                  traceId: request.traceId,
                  payload: {
                    status: 'retrying',
                    attempt: decision.nextAttempt,
                    delayMs: decision.delayMs,
                    modelId: endpoint.id,
                  },
                });
              }
              const slept =
                options.retrySleep !== undefined
                  ? await options.retrySleep(decision.delayMs, control).then(() => true)
                  : await sleepOrAbort(decision.delayMs, control);
              if (!slept || control.aborted) {
                // 退避期间被用户取消：与直接取消同口径，不再发起下一次尝试
                emitError({
                  code: 'ASTER-MODEL-CANCELLED',
                  message: '模型请求已取消',
                  partial,
                  deltas,
                  gateway,
                });
                gatewayFailure(abortError(), request.traceId, endpoint.id, attempt);
              }
              attempt = decision.nextAttempt;
              continue;
            }

            const tooLong = decision.reason === 'retry_after_too_long';
            emitError({
              code: gateway?.code ?? 'ASTER-MODEL-UNKNOWN',
              message: tooLong
                ? '请求被限流，请稍后重试'
                : error instanceof Error
                  ? error.message
                  : '模型调用失败',
              partial,
              deltas,
              gateway,
            });

            // 非用户取消的断流：把半截内容与错误码交给回合端口落库（取消路径不落 failed）
            if (streamTarget !== null && options.onStreamFailure !== undefined) {
              try {
                await options.onStreamFailure({
                  sessionId: streamTarget.sessionId,
                  turnId: streamTarget.turnId,
                  text,
                  code: gateway?.code ?? 'ASTER-MODEL-UNKNOWN',
                  receivedDeltas: deltas,
                });
              } catch {
                // 落库失败不应掩盖原始模型错误
              }
            }
            gatewayFailure(error, request.traceId, endpoint.id, attempt);
          }
        }
      } finally {
        // 无论成功/失败/取消都要注销，避免后续 cancel 误伤已结束回合
        if (running !== null) {
          if (activeChats.get(running.key) !== running.entry) deregistered = true;
          running.detach();
          running.settle();
          if (activeChats.get(running.key) === running.entry) activeChats.delete(running.key);
        }
      }

      if (streamTarget !== null && !deregistered) {
        streamTarget.emit({
          type: 'turn.done',
          sessionId: streamTarget.sessionId,
          turnId: streamTarget.turnId,
          traceId: request.traceId,
          payload: { finishReason, usage, modelId: endpoint.id },
        });
      }

      return {
        text,
        finishReason,
        usage,
        modelId: endpoint.id,
        ...(toolCalls.length === 0 ? {} : { toolCalls }),
      };
    },

    async cancel(sessionId: string, turnId: string): Promise<ModelCancelResult> {
      const key = activeKey(sessionId, turnId);
      const entry = activeChats.get(key);
      if (entry === undefined) return { cancelled: false, text: '' };
      entry.controller.abort();

      // 等待流真正退出；底层不响应 abort 时必须有上限，否则 cancel 会永久挂住
      const timeoutMs = options.cancelTimeoutMs ?? 5_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exceeded = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      });
      const outcome = await Promise.race([entry.done.then(() => 'done' as const), exceeded]);
      if (timer !== undefined) clearTimeout(timer);
      if (outcome === 'timeout') {
        // 强制注销：后续 cancel 不再命中该登记项；调用方仍按“已取消”落库
        if (activeChats.get(key) === entry) activeChats.delete(key);
        return { cancelled: true, text: entry.text, forced: true };
      }
      return { cancelled: true, text: entry.text };
    },
  };
}
