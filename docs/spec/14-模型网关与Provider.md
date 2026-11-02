# 14 模型网关与 Provider

> 文档编号：14 ｜ 版本：v0.1 ｜ 状态：已定（Provider 字段兼容性标注 `待实测`）
> 作者：Sam（@sam） ｜ 日期：2026-11-02
> 上游：`04-技术架构方案.md` 第 5.5 节、`02-功能需求清单.md` F-MDL-01–08
> 下游：`12-Agent运行时协议.md`、`15-数据模型与接口清单.md`、`16-测试与发布.md`

---

## 0. 结论先行

1. **模型网关是唯一出网点**：Agent、Renderer、Extension Host 均不得直接访问模型；全部经 `model.stream`。
2. **密钥只存在于网关内存**：其他进程只持有 `endpointId`；`keyRef` 可入库但不可反解。
3. **能力必须探测，不得假设**：`functionCalling`、`streaming`、`contextWindow`、`usageInStream` 四项为 Agent 启动硬条件。
4. **归一化失败即失败**：Provider 返回的未知字段/未知工具调用一律拒绝并计数，不做「猜测式解析」。
5. **降级只降体验，不降权限**：任何降级路径都不得绕过审批、不得放宽路径/命令策略。
6. **跨数据域不自动回退**：公有云与私有化端点之间的回退必须显式配置，默认禁止。

---

## 1. 范围与边界

| 做 | 不做 |
|---|---|
| 端点配置、能力探测、请求构建、流式解析、错误归一化 | 不拼装业务上下文（由 Agent 负责） |
| 重试、熔断、降级链、token 计量 | 不实现 UI 展示与交互 |
| 密钥解析与使用、BYOK 隔离 | 不把密钥下发给任何其他进程 |
| 请求审计（不含内容） | 不记录提示词、回复正文、文件内容 |

---

## 2. 统一类型

### 2.1 `ModelEndpoint`

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `id` | string（UUIDv7） | 是 | 主键 |
| `provider` | enum | 是 | `deepseek \| openai-compatible \| enterprise-gateway` |
| `label` | string | 是 | 1–64 字符，用户可见 |
| `baseUrl` | string | 是 | https（localhost 允许 http）；必须命中出网白名单 |
| `model` | string | 是 | Provider 模型名，≤128 字符 |
| `keyRef` | string? | 条件 | `keychain://com.aster.desktop/model.key.<id>`；企业网关可为空 |
| `authStyle` | enum | 是 | `bearer \| header \| none`；`header` 需 `authHeaderName` |
| `maxTokensField` | enum | 是 | `max_tokens \| max_completion_tokens` |
| `contextWindow` | number | 是 | 声明值，1024–2,000,000 |
| `maxOutputTokens` | number | 是 | 1–200,000 |
| `capabilities` | object | 是 | 见 2.2，探测后写入 |
| `dataClass` | enum | 是 | `private \| public`；用于回退边界 |
| `headers` | object | 否 | 非敏感附加头，≤10 个；禁止 `Authorization` |
| `proxy` | string? | 否 | 覆盖全局代理 |
| `enabled` | boolean | 是 | 禁用后不参与路由 |
| `lastProbeAt` | number? | 否 | 最近探测时间 |
| `probeStatus` | enum | 是 | `unknown \| ok \| partial \| failed` |

### 2.2 `ModelCapabilities`

| 字段 | 类型 | 说明 | Agent 硬要求 |
|---|---|---|---|
| `streaming` | boolean | 是否支持 SSE 流 | 是 |
| `functionCalling` | boolean | 是否支持 tools/function calling | 是 |
| `parallelToolCalls` | boolean | 是否支持一次返回多个工具调用 | 否（可串行化） |
| `toolChoice` | `auto\|required\|none\|unsupported` | 是否支持强制调用 | 否 |
| `contextWindow` | number | 有效上下文窗口 | ≥32,768 |
| `maxOutputTokens` | number | 单次最大输出 | ≥4,096 |
| `vision` | boolean | 是否支持图片输入 | 否 |
| `reasoningContent` | boolean | 是否有思维链增量字段 | 否 |
| `usageInStream` | boolean | 流式是否返回 usage | 否（缺失则估算） |
| `jsonMode` | boolean | 是否支持 `response_format` | 否 |

### 2.3 消息模型（内部统一）

```ts
type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; artifactRef: string; mime: string }
  | { type: 'file_ref'; path: string; startLine?: number; endLine?: number };

interface ChatMessage {
  role: ChatRole;
  content: ContentPart[];
  name?: string;
  toolCallId?: string;      // role=tool 时必填
  toolCalls?: ToolCall[];   // role=assistant 时可选
}

interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;  // 已解析对象，不是字符串
}
```

约束：内部消息的 `arguments` 必须是对象；字符串化只发生在 Provider 适配层。工具结果消息 `content` 只能是文本或 artifact 引用。

### 2.4 `ChatRequest`

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `requestId` | string（ULID） | 是 | 幂等键；60s 内相同 ID 去重 |
| `endpointId` | string | 是 | 已启用端点 |
| `model` | string | 是 | 覆盖端点默认模型时必填 |
| `messages` | ChatMessage[] | 是 | ≥1；system 至多 1 条 |
| `tools` | ToolSchema[] | 否 | ≤128 个；名称唯一 |
| `toolChoice` | enum | 否 | `auto\|required\|none`；默认 auto |
| `temperature` | number | 否 | 0–2，默认 0.2（Agent）/ 0.7（Chat） |
| `topP` | number | 否 | 0–1，默认 1 |
| `maxOutputTokens` | number | 是 | 1–端点上限 |
| `stop` | string[] | 否 | ≤4 项 |
| `stream` | boolean | 是 | Agent 必须 true |
| `metadata` | object | 是 | `{traceId, taskId?, sessionId, purpose}` |

`purpose` ∈ `agent | chat | inline | completion | summarize | probe`，用于计量与策略。

### 2.5 网关事件（归一化后）

| 事件 | 触发 | 字段 |
|---|---|---|
| `gateway.started` | 请求已发出 | `requestId, endpointId, model, startedAt` |
| `gateway.text_delta` | 收到文本增量 | `requestId, delta, index` |
| `gateway.reasoning_delta` | 收到思维链增量 | `requestId, delta, index` |
| `gateway.tool_call_delta` | 收到工具调用增量 | `requestId, index, id?, name?, argsDelta?` |
| `gateway.tool_call_done` | 单个工具调用参数完整 | `requestId, call{id,name,arguments}` |
| `gateway.usage` | 收到 usage | `requestId, inputTokens, outputTokens, cachedTokens?, source` |
| `gateway.done` | 流正常结束 | `requestId, finishReason, durationMs, firstTokenMs` |
| `gateway.error` | 失败 | `requestId, code, message, retryable, httpStatus?, attempt` |

映射：`gateway.*` 由主进程转发为 `12` 文档的 `model.*` 事件；`gateway.reasoning_delta` 默认 `visibility=internal`，用户可在设置中开启展示。

---

## 3. Provider 接口

```ts
interface ProviderAdapter {
  readonly provider: ModelEndpoint['provider'];
  probe(endpoint: ModelEndpoint, signal: AbortSignal): Promise<ProbeResult>;
  buildRequest(req: ChatRequest, endpoint: ModelEndpoint): ProviderRequest;
  parseStream(res: AsyncIterable<ProviderChunk>, ctx: ParseContext): AsyncIterable<GatewayEvent>;
  classifyError(err: unknown, httpStatus?: number): GatewayError;
  estimateTokens?(messages: ChatMessage[], tools: ToolSchema[]): number;
}
```

约束：

1. `buildRequest` 与 `parseStream` 必须**纯函数化**（除传入上下文外无全局状态），便于录制回放测试。
2. Adapter 不得自行读取密钥；密钥由网关在发请求前注入到 `ProviderRequest.headers`，且不进入日志。
3. 未知 Provider 字段：计数 `unknownFieldCount`，丢弃；计数 >0 时写诊断（不含值）。
4. 新增 Provider = 新增 Adapter + 兼容性 fixture，不得改动 Agent。

---

## 4. DeepSeek 官方适配

> DeepSeek 提供 OpenAI 兼容接口。以下映射以官方文档为准，具体字段以 Spike S2 实测锁定。

### 4.1 端点配置

| 配置 | 值 |
|---|---|
| `provider` | `deepseek` |
| `baseUrl` | `https://api.deepseek.com/v1`（可覆盖为企业代理） |
| `authStyle` | `bearer` |
| `maxTokensField` | `max_tokens` |
| 默认模型 | Agent：`deepseek-chat`；长上下文/推理场景：`deepseek-reasoner`（名称待实测确认） |
| `dataClass` | `public`（除非经企业代理，则 `private`） |

### 4.2 字段映射（内部 → DeepSeek）

| 内部字段 | DeepSeek 字段 | 说明 |
|---|---|---|
| `messages[].role` | `messages[].role` | `system/user/assistant/tool` 直传 |
| `content: ContentPart[]` | `content: string` | P0 仅文本；多 Part 按顺序拼接，图片不支持则拒绝 |
| `tools[]` | `tools[{type:"function", function:{name,description,parameters}}]` | `parameters` 为 JSON Schema，必须 `additionalProperties:false` |
| `toolChoice` | `tool_choice` | `auto/required/none`；不支持时由探测标记 |
| `maxOutputTokens` | `max_tokens` | — |
| `temperature/topP/stop` | 同名 | — |
| `stream` | `stream: true` | 必须同时 `stream_options:{include_usage:true}` |
| `assistant.toolCalls` | `tool_calls[{id,type:"function",function:{name,arguments:string}}]` | `arguments` 必须 `JSON.stringify` |
| `role=tool` | `role:"tool", tool_call_id, content` | `tool_call_id` 必填 |
| `reasoning_delta` | `choices[0].delta.reasoning_content` | 仅 reasoner 模型；未知时忽略 |

### 4.3 流式解析

| 输入片段 | 归一化事件 | 备注 |
|---|---|---|
| `choices[0].delta.content` | `gateway.text_delta` | 空串忽略 |
| `choices[0].delta.reasoning_content` | `gateway.reasoning_delta` | 可选 |
| `choices[0].delta.tool_calls[i]` | `gateway.tool_call_delta` | 按 `index` 聚合；`arguments` 为增量字符串 |
| `choices[0].finish_reason` | 记录终态 | `stop/length/tool_calls/content_filter` |
| `usage` | `gateway.usage` | 流末尾对象；`cachedTokens` 取缓存命中字段（待实测） |
| `[DONE]` | `gateway.done` | 缺失 `[DONE]` 但连接关闭：视为 `length` 并告警 |

工具调用聚合规则：按 `index` 缓存 `{id,name,argsBuffer}`；收到 `finish_reason=tool_calls` 后逐个 `JSON.parse(argsBuffer)`；解析失败 → `ASTER-MODEL-TOOL-ARGS-INVALID`，不尝试修复。

### 4.4 错误映射

| HTTP | Provider 语义 | 归一化码 | 可重试 |
|---|---|---|---|
| 400 | 请求非法 | `ASTER-MODEL-BAD-REQUEST` | 否 |
| 401/403 | 鉴权失败 | `ASTER-MODEL-AUTH` | 否 |
| 402/429 | 余额/限流 | `ASTER-MODEL-RATE-LIMIT` | 429 是（尊重 `Retry-After`） |
| 422 | 参数/上下文 | `ASTER-MODEL-CONTEXT`（含长度字段时）否则 `BAD-REQUEST` | 否 |
| 500/502/503/504 | 服务端 | `ASTER-MODEL-SERVER` | 是（≤2 次） |
| 网络中断 | — | `ASTER-MODEL-NETWORK` | 是（若无已收内容） |

---

## 5. OpenAI 兼容私有化适配

### 5.1 端点配置扩展

| 字段 | 说明 |
|---|---|
| `authStyle` | `bearer`（默认）/`header`（自建网关注入 `X-Api-Key` 等）/`none`（mTLS 场景） |
| `authHeaderName` | `authStyle=header` 时必填，≤64 字符 |
| `maxTokensField` | 兼容 `max_tokens` 或 `max_completion_tokens` |
| `supportsStreamUsage` | 私有实现常在流中不返回 usage；false 时用估算 |
| `reasoningField` | `none \| reasoning_content \| reasoning`；探测得到 |
| `toolChoiceSupport` | `full \| auto_only \| none` |
| `caBundleRef` | 内网 CA 引用；仅网关可读 |
| `extraBody` | 非敏感固定字段（≤10 键），如 `tenant` |

### 5.2 兼容差异处理

| 差异 | 处理 |
|---|---|
| `/models` 不存在 | 探测跳过该步，标记 `partial` 而非失败 |
| `tool_choice=required` 不支持 | 降级为 `auto`，并在计划阶段增加「必须调用工具」校验；不静默 |
| 流式 usage 缺失 | `usageInStream=false`，使用本地估算，标记 `source=estimate` |
| 工具调用参数分片不完整 | 以 `finish_reason` 为准；缺失则 `TOOL-ARGS-INVALID` |
| 一次返回多个工具调用 | 支持则并行；否则按 `index` 串行执行 |
| 返回 `reasoning` 字段 | 归一化到 `gateway.reasoning_delta`，默认不展示 |
| 返回非标准 `finish_reason` | 映射为 `stop` 并写诊断计数；未知值不得当作 `tool_calls` |
| HTTP 200 但 body 为错误对象 | 识别 `{error:{...}}`，归一化失败，不进入 delta |

### 5.3 私有化安全要求

1. `baseUrl` 必须命中企业出网白名单；默认仅允许 RFC1918 私网地址与显式域名。
2. 自签 CA 通过 `ASTER_CA_BUNDLE` 或端点 `caBundleRef` 注入；禁止 `rejectUnauthorized:false`。
3. 禁止跟随重定向到非允许域；最多 3 次。
4. 请求与响应均不得写入磁盘正文；仅保留 token 数、耗时、状态码。
5. 私有端点 `dataClass=private`，不得回退到 `public` 端点。

---

## 6. 能力探测

### 6.1 探测项与判定

| 步骤 | 请求 | 判定 | 耗时上限 |
|---|---|---|---|
| P0 模型列表 | `GET {baseUrl}/models` | 200 且包含目标模型 → `modelsListed=true`；404 → 跳过 | 5s |
| P1 流式文本 | 最小 chat，`stream=true`，`max_tokens=16` | 首个 delta ≤30s 且收到结束标记 → `streaming=true` | 35s |
| P2 工具调用 | 提供 1 个 `aster_probe` 工具，`tool_choice=required`（不支持则 auto），提示词要求调用 | 返回 `tool_calls[0].name=aster_probe` 且参数可解析 → `functionCalling=true`；`toolChoice=required` 成功则 `toolChoice=required` | 30s |
| P3 并行工具 | 提示一次调用 2 个探针工具 | 一次返回 2 个调用 → `parallelToolCalls=true` | 30s |
| P4 usage | 流式请求带 usage 选项 | 流末尾含 `prompt_tokens/completion_tokens` → `usageInStream=true` | 同 P1 |
| P5 思维链 | 使用 reasoner 模型发最小请求 | 出现 `reasoning_content` → `reasoningContent=true` | 20s |
| P6 长上下文 | **不发送大请求**；读取 `/models` 声明或端点配置 | 记录 `contextWindow`；仅在管理员点「深度检测」时做 needle 测试 | 手动 |

### 6.2 探测状态机

```text
unknown ──probe──> probing ──ok──> ok
                         ├─partial──> partial（缺非关键能力）
                         └─failed──> failed（鉴权/网络/无流式/无工具）
```

| 规则 | 值 |
|---|---|
| 触发 | 启动时异步、新增/编辑端点、密钥变更、手动「测试连接」、连续失败 3 次 |
| 缓存 | 成功 24h；失败 5min；配置变更立即失效 |
| 并发 | 同端点同时只允许 1 个探测 |
| 成本 | 单次探测总输出 ≤256 tokens；P6 默认不执行 |
| 结果 | 写 `model_endpoints.capabilities` 与 `last_probe_at`；UI 显示逐项通过/失败 |

### 6.3 能力门槛

| 用途 | 必须 | 建议 |
|---|---|---|
| Agent | `streaming`、`functionCalling`、`contextWindow ≥32k`、`maxOutputTokens ≥4096` | `parallelToolCalls`、`usageInStream` |
| Chat | `streaming` | `contextWindow ≥16k` |
| Inline | `streaming` | — |
| Completion | 无 | `streaming` |
| Summarize | `contextWindow ≥16k` | — |

不满足时：

- Agent：`agent.start` 返回 `ASTER-MODEL-NO-TOOL-CALL` 或 `ASTER-MODEL-CONTEXT-SMALL`，并给出可切换端点。
- Chat/Inline：允许继续，但 UI 标注「非流式/无工具」的降级状态。

---

## 7. 失败降级与重试

### 7.1 降级层级（按顺序，且必须满足 `dataClass` 不跨界）

| 级别 | 条件 | 行为 | 对用户 |
|---|---|---|---|
| L0 | 全部能力可用 | 正常流式 + 工具 | 无提示 |
| L1 | `parallelToolCalls=false` | 工具串行执行 | 显示「串行工具」标记 |
| L2 | `streaming=false`（仅 Chat/Inline） | 非流式一次返回 | 显示「非流式」标记 |
| L3 | `functionCalling=false` | **禁止 Agent 写入**；仅 Chat 可用 | 明确提示，不可绕过 |
| L4 | 当前端点失败 | 切换同 `dataClass` 的下一个端点 | 提示已切换端点 |
| L5 | 无可用端点 | 失败 | 引导配置/联系管理员 |

**文本工具协议（L3 的可选替代）**：首期**禁用**（ADR-017）。如企业显式开启，仅允许 R0/R1 提案，不允许 R2/R3，且解析失败不得重试超过 2 次。

### 7.2 端点回退链

| 规则 | 值 |
|---|---|
| 链来源 | 端点配置 `fallbackEndpointIds[]`，≤4 个 |
| 兼容条件 | `dataClass` 相同；`streaming` + `functionCalling` 满足用途 |
| 触发 | 网络错误、5xx、429（Retry-After >30s 时直接切换）、熔断打开 |
| 禁止 | 401/403/400/422/内容过滤/上下文超限不切换 |
| 上限 | 单请求最多切换 1 次；切换后不再回退原端点 |
| 记录 | `gateway.error` + `endpoint_switch` 审计事件 |

### 7.3 超时与重试

| 参数 | 值 |
|---|---|
| 连接超时 | 10s |
| 首字节超时 | 30s |
| 流空闲超时 | 60s |
| 单请求总时长 | 由任务 `maxWallMs` 约束，默认 30min |
| 429 重试 | ≤2 次；`Retry-After` ≤30s 时等待，否则切换 |
| 5xx 重试 | ≤2 次；1s、4s（±20% 抖动） |
| 网络重试 | ≤1 次；仅当未收到任何 delta |
| 已收内容后断流 | 不自动重试；标记 `truncated`，由用户决定重试 |

### 7.4 熔断

| 项 | 值 |
|---|---|
| 打开条件 | 60s 窗口内 ≥5 次失败，或失败率 ≥50% 且样本 ≥20 |
| 打开时长 | 60s |
| 半开 | 放行 1 个探测请求；成功则关闭，失败则再开 60s |
| 粒度 | `endpointId + model` |
| 旁路 | 手动「测试连接」不受熔断限制 |

---

## 8. Token 计量与成本

### 8.1 计量来源

| 项 | 优先 | 兜底 |
|---|---|---|
| 输入 tokens | `usage.prompt_tokens` | 估算（12 文档 8.3） |
| 输出 tokens | `usage.completion_tokens` | 按 delta 字符估算 |
| 缓存命中 | `usage.prompt_cache_hit_tokens`（字段名待实测） | 不记录 |
| 来源标记 | `source=provider` | `source=estimate` |

### 8.2 记录字段（`usage_records`）

| 字段 | 说明 |
|---|---|
| `id`、`ts` | 主键与时间 |
| `endpoint_id`、`provider`、`model` | 端点与模型 |
| `purpose` | `agent/chat/inline/completion/summarize/probe` |
| `session_id`、`task_id?` | 归属（可空） |
| `input_tokens`、`output_tokens`、`cached_tokens` | 计量 |
| `source` | `provider \| estimate` |
| `latency_ms`、`first_token_ms` | 性能 |
| `status` | `ok \| error \| cancelled \| timeout` |
| `error_code?` | 归一化错误码 |
| `cost_micros?` | 企业配置单价后计算；无单价则不写 |

禁止：记录消息内容、工具参数、响应正文、密钥、完整 URL（仅域名）。

### 8.3 预算联动

1. 请求前：`估算输入 + maxOutputTokens ≤ 0.9 × contextWindow`，否则 `ASTER-MODEL-CONTEXT`。
2. 每请求后：扣减任务 token 预算；剩余 ≤20% 发 `context.budget_warning`。
3. 预算耗尽：任务 `paused(reason=budget)`，不自动续费。
4. 企业配额：服务端下发 `quota`，本地缓存 5min；超额 `ASTER-MODEL-QUOTA`。

---

## 9. 密钥安全与 BYOK 隔离

### 9.1 存储

| 项 | 规则 |
|---|---|
| 用户自带 Key | 系统安全存储（Keychain/Credential Manager），键 `model.key.<endpointId>` |
| 企业 Key | 不下发客户端；由企业网关以短期令牌鉴权 |
| `keyRef` | 可入库、可导出（不含明文）；导出后导入需重新输入密钥 |
| 内存 | 仅网关模块持有解密后的 `Buffer`，用后 `zeroize`；禁止模块级全局变量缓存 |
| 日志 | `Authorization`、`X-Api-Key`、`api_key` 一律替换为 `[REDACTED]`；请求头快照禁止落盘 |
| 崩溃 | 关闭 Electron crashReporter 的附件上传；诊断包不含环境变量 |

### 9.2 BYOK 隔离

| 场景 | 规则 |
|---|---|
| 个人工作区 + 个人 Key | 允许；Key 仅该用户端点可用 |
| 企业工作区 + 个人 Key | 默认禁止；企业策略可显式允许（需审计） |
| 多用户共享设备 | 每用户独立 Keychain 条目；切换账号不继承端点 |
| 端点共享 | 仅企业网关端点可共享；BYOK 端点 `ownerUserId` 唯一 |
| 删除账号 | 删除该用户全部 `model.key.*` 条目并写审计 |

### 9.3 轮换

1. 编辑端点密钥 → 覆盖安全存储 → 失效探测缓存 → 强制重新探测。
2. 企业网关令牌过期前 60s 刷新；刷新失败进入 `ASTER-MODEL-AUTH`，不重试旧令牌。
3. 轮换失败不得回退到旧密钥（避免已撤销密钥继续可用）。

---

## 10. 出网控制

| 控制 | 规则 |
|---|---|
| 主机白名单 | 仅 `ASTER_MODEL_ALLOWLIST` + 端点 `baseUrl` 主机；其余拒绝 |
| 协议 | 仅 https；`http` 仅允许 `localhost/127.0.0.1` |
| 重定向 | 最多 3 次，目标主机必须在白名单；否则中断 |
| TLS | 强制校验；自签 CA 通过显式 bundle；禁止关闭校验 |
| 代理 | 仅对白名单主机生效；代理本身不计入白名单 |
| 请求体上限 | 16MB；超出 `ASTER-MODEL-REQUEST-TOO-LARGE` |
| 响应体上限 | 非流式 16MB；流式单块 ≤1MB，总输出 ≤maxOutputTokens |
| 遥测 | 模型请求不携带任何遥测头/cookie |
| DNS | 解析结果若为私有地址且端点 `dataClass=public` → 警告并要求确认 |

---

## 11. 关键取舍、失败模式与不可逆性

| 决策 | 取舍 | 失败模式 | 不可逆性 |
|---|---|---|---|
| 网关收敛在 main 进程模块 | 实现简单、密钥面小 | main 卡顿影响 UI；需严格异步 | 低：可迁 utility 进程，接口不变 |
| 能力探测而非假设 | 启动多耗 1 次请求 | 私有端点探测误判导致 Agent 不可用（可手动覆盖） | 低 |
| 禁止未知字段猜测解析 | 安全、可诊断 | 某些私有实现字段略有差异即失败（需适配器迭代） | 中：兼容性依赖实测矩阵 |
| 不自动跨 `dataClass` 回退 | 数据不出域 | 私有端点故障时直接不可用，而非降级到公有云 | 高：这是合规底线，不可放宽 |
| 已收内容后断流不自动重试 | 避免重复输出/重复工具调用 | 用户需手动重试，体验损失 | 低 |
| 首期禁用文本工具协议 | 缩小攻击面与不确定性 | 无 function calling 的私有模型无法跑 Agent | 中：开启需 ADR 与安全评审 |

---

## 12. 待实测（本节）

| 编号 | 事项 | 验证方法 | 判定阈值 | 归属 |
|---|---|---|---|---|
| T-14-01 | DeepSeek 流式工具调用分片与 `finish_reason` 行为 | Spike S2：录制 200 次含 1–4 个工具调用 | 解析成功率 ≥99%；参数完整率 100% | 模型网关 |
| T-14-02 | DeepSeek usage/缓存字段名称 | 抓取 100 次响应，比对字段 | 字段映射覆盖 100% | 模型网关 |
| T-14-03 | 私有 OpenAI 兼容端点差异矩阵（≥2 家） | 跑 P0–P5 探测与 50 次对话 | 探测准确率 ≥95%；无静默错误 | 模型网关 |
| T-14-04 | 长上下文真实上限与截断行为 | 端点允许时做 needle 测试（脱敏文本） | 声明值与实测偏差 ≤10% | 模型网关 |
| T-14-05 | SSE 断流/半包/多字节字符边界 | 注入 20 种断流模式 | 不产生乱码；不丢合法 delta | 模型网关 |
| T-14-06 | 熔断与回退在真实 429 下的表现 | 模拟 429/503 序列 | 切换 ≤1 次；无重复工具调用 | 模型网关 |
| T-14-07 | 密钥在崩溃转储/诊断包中的泄漏 | 触发崩溃并抓取诊断包 | 0 明文命中 | 安全 |

---

## 13. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 首版统一 Provider 接口、DeepSeek/OpenAI 兼容适配、探测、降级、计量、密钥与出网规范 | Sam（@sam） |
