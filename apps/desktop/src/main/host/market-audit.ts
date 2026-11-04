/**
 * 市场审计上报（M1）。
 *
 * 审计先写本地 JSONL 作为离线证据，再由主进程带**当前会话 access token** 上报管理后台；
 * 后台向身份网关复核 token 后落库，因此 actor/org 是真实登录用户，而不是脚本补记。
 * 上报失败即抛出：宁可让本次操作失败，也不产生“本地有记录、中心无证据”的假审计。
 *
 * 作者：Sam（@sam）
 */
import type { AuditEvent, AuditSink } from '@aster/extension-host';
import { createChainedJsonlAuditSink } from '../audit/local-audit.js';

/** 后台只接受三条成功动作；拒绝事件仍留在本地 JSONL，供排障取证 */
interface MarketAuditReport {
  readonly action: 'market.install' | 'market.file.snapshot' | 'market.invoke';
  readonly result: 'allow';
  readonly packageId: string;
  readonly version: string;
  readonly invokeId?: string;
  readonly commandId?: string;
  readonly durationMs?: number;
  readonly bytes?: number;
  readonly sha256?: string;
  readonly digest?: string;
  readonly keyId?: string;
}

function stringField(details: Record<string, unknown> | undefined, key: string): string | null {
  const value = details?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberField(details: Record<string, unknown> | undefined, key: string): number | null {
  const value = details?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 把本地审计事件投影成后台写入契约；不满足三条成功动作时返回 null */
function toReport(event: AuditEvent): MarketAuditReport | null {
  if (event.action === 'market.install' && event.result === 'allow') {
    const digest = stringField(event.details, 'digest');
    const keyId = stringField(event.details, 'keyId');
    if (digest === null || keyId === null) return null;
    return {
      action: 'market.install',
      result: 'allow',
      packageId: event.packageId,
      version: event.version,
      digest,
      keyId,
    };
  }
  if (event.action === 'market.file.snapshot' && event.result === 'allow') {
    const bytes = numberField(event.details, 'bytes');
    const sha256 = stringField(event.details, 'sha256');
    if (bytes === null || sha256 === null || event.invokeId === undefined) return null;
    return {
      action: 'market.file.snapshot',
      result: 'allow',
      packageId: event.packageId,
      version: event.version,
      invokeId: event.invokeId,
      bytes,
      sha256,
    };
  }
  if (event.action === 'market.invoke' && event.result === 'ok') {
    const commandId = stringField(event.details, 'commandId');
    const durationMs = numberField(event.details, 'durationMs');
    if (commandId === null || durationMs === null || event.invokeId === undefined) return null;
    return {
      action: 'market.invoke',
      result: 'allow',
      packageId: event.packageId,
      version: event.version,
      invokeId: event.invokeId,
      commandId,
      durationMs,
    };
  }
  return null;
}

export interface MarketAuditSinkOptions {
  /** 本地 JSONL 审计文件路径 */
  readonly auditFile: string;
  /** 管理后台基址，如 http://127.0.0.1:8788 */
  readonly adminBaseUrl: string;
  /** 当前桌面会话 token；未登录返回 null */
  readonly tokenProvider: () => string | null;
  readonly timeoutMs?: number;
}

/** 组合审计出口：本地 JSONL + 后台证据链上报（二者共用同一个事件对象） */
export function createMarketAuditSink(options: MarketAuditSinkOptions): AuditSink {
  const base = options.adminBaseUrl.replace(/\/+$/u, '');
  const timeoutMs = options.timeoutMs ?? 10_000;
  // 本地落盘即带 prevHash/hash，导出时可检测单行篡改
  const jsonl = createChainedJsonlAuditSink(options.auditFile);

  return async (event) => {
    await jsonl(event);
    const report = toReport(event);
    if (report === null) {
      return;
    }
    const token = options.tokenProvider();
    if (token === null) {
      throw new Error('审计上报失败：桌面会话缺失');
    }
    let response: Response;
    try {
      response = await fetch(`${base}/api/v1/market/audit/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error('审计上报失败：管理后台不可达');
    }
    if (!response.ok) {
      throw new Error(`审计上报失败：HTTP ${response.status}`);
    }
  };
}
