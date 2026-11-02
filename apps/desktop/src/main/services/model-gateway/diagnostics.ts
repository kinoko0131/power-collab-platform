/**
 * 诊断包：可安全外发的运行信息（端点主机、用量、日志、存储降级标记）。
 *
 * 诊断包在构造时即做密钥扫描；调用方（设置页/反馈入口）必须使用扫描通过的结果。
 *
 * 作者：Sam（@sam）
 */
import { containsAnySecret, redactDeep } from './redaction.js';
import type { UsageRecord } from './types.js';

export interface DiagnosticEndpoint {
  id: string;
  provider: string;
  model: string;
  host: string;
  enabled: boolean;
}

export interface DiagnosticLog {
  code: string;
  requestId: string;
  endpointId: string;
  message: string;
}

export interface DiagnosticsBundle {
  generatedAt: number;
  endpoints: DiagnosticEndpoint[];
  usage: UsageRecord[];
  logs: DiagnosticLog[];
  secretStorageMode: string;
  notes: string[];
}

export interface DiagnosticsInput {
  generatedAt: number;
  endpoints: DiagnosticEndpoint[];
  usage: UsageRecord[];
  logs: DiagnosticLog[];
  secretStorageMode: string;
  notes?: string[];
}

export function createDiagnosticsBundle(input: DiagnosticsInput): DiagnosticsBundle {
  const bundle: DiagnosticsBundle = {
    generatedAt: input.generatedAt,
    endpoints: input.endpoints,
    usage: input.usage,
    logs: input.logs,
    secretStorageMode: input.secretStorageMode,
    notes: input.notes ?? [],
  };
  // 诊断包出口强制脱敏：日志与备注可能含上游回显文本
  return redactDeep(bundle);
}

/** 返回命中明文的密钥数量；0 才允许外发 */
export function countPlaintextSecrets(bundle: DiagnosticsBundle, secrets: string[]): number {
  if (containsAnySecret(bundle, secrets))
    return secrets.filter((secret) => JSON.stringify(bundle).includes(secret)).length;
  return 0;
}
