/**
 * 能力探测（spec/14 §6）。
 *
 * 策略：4 次最小请求覆盖 P1 基础可用 / P2 tool_choice / P3 流式 / P4 流式 usage。
 * 关键步骤失败 → failed；非关键失败 → partial，并降级对应能力（不阻断对话）。
 * 成本上限固定：每次 `max_tokens=1`，请求总数 4。
 *
 * 作者：Sam（@sam）
 */
import type {
  ModelCapabilities,
  ModelEndpoint,
  ProbeResult,
  ProbeStepResult,
  ProviderRequest,
  Transport,
} from '../types.js';

export type ProbeStep = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';

export interface ProbePlanItem {
  step: ProbeStep;
  request: ProviderRequest;
  critical: boolean;
}

export interface ProbeCapabilityInput {
  toolChoiceSupport: 'full' | 'auto_only' | 'none';
  streamUsage: boolean;
  transport: Transport;
}

export function probeCapabilities(
  endpoint: ModelEndpoint,
  input: ProbeCapabilityInput,
): ModelCapabilities {
  return {
    ...endpoint.capabilities,
    toolChoice:
      input.toolChoiceSupport === 'full'
        ? 'required'
        : input.toolChoiceSupport === 'auto_only'
          ? 'auto'
          : 'unsupported',
    usageInStream: input.streamUsage,
  };
}

const PROBE_TOOL = {
  type: 'function',
  function: {
    name: 'ping',
    description: '健康检查',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

/** 探测请求全部落在同一端点，不引入额外域名（保持出网白名单不变） */
export function createProbePlan(endpoint: ModelEndpoint, streamUsage: boolean): ProbePlanItem[] {
  const url = `${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  const streamHeaders: Record<string, string> = { ...headers, accept: 'text/event-stream' };
  const minimal = {
    model: endpoint.model,
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 1,
  };
  return [
    { step: 'P1', critical: true, request: { url, method: 'POST', headers, body: { ...minimal } } },
    {
      step: 'P2',
      critical: false,
      request: {
        url,
        method: 'POST',
        headers,
        body: { ...minimal, tools: [PROBE_TOOL], tool_choice: 'required' },
      },
    },
    {
      step: 'P3',
      critical: true,
      request: { url, method: 'POST', headers: streamHeaders, body: { ...minimal, stream: true } },
    },
    {
      step: 'P4',
      critical: false,
      request: {
        url,
        method: 'POST',
        headers: streamHeaders,
        body: {
          ...minimal,
          stream: true,
          ...(streamUsage ? { stream_options: { include_usage: true } } : {}),
        },
      },
    },
  ];
}

export async function runProbe(
  endpoint: ModelEndpoint,
  signal: AbortSignal,
  input: ProbeCapabilityInput,
): Promise<ProbeResult> {
  const capabilities = probeCapabilities(endpoint, input);
  const steps: ProbeStepResult[] = [];
  for (const item of createProbePlan(endpoint, input.streamUsage)) {
    if (signal.aborted) {
      steps.push({ step: item.step, ok: false, detail: 'cancelled' });
      return { status: 'failed', capabilities, steps };
    }
    try {
      const response = await input.transport.open(item.request, signal);
      const raw = await response.text();
      const httpOk = response.status >= 200 && response.status < 300;
      const usageMissing = item.step === 'P4' && httpOk && !raw.includes('"usage"');
      const ok = httpOk && !usageMissing;
      if (httpOk && !usageMissing) steps.push({ step: item.step, ok });
      else if (usageMissing) steps.push({ step: item.step, ok: false, detail: 'usage 缺失' });
      else steps.push({ step: item.step, ok: false, detail: `HTTP ${response.status}` });
      if (!ok && item.critical) return { status: 'failed', capabilities, steps };
      if (!ok && item.step === 'P2') capabilities.toolChoice = 'auto';
      if (!ok && item.step === 'P4') capabilities.usageInStream = false;
    } catch {
      steps.push({ step: item.step, ok: false, detail: '请求失败' });
      if (item.critical) return { status: 'failed', capabilities, steps };
    }
  }
  return { status: steps.some((step) => !step.ok) ? 'partial' : 'ok', capabilities, steps };
}
