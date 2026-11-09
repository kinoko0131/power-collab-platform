/**
 * 企业策略装配（组合根专用）：把「注入的策略文档」变成两条真实写路径共用的一个守卫。
 *
 * 为什么单独成文件：装配层要回答三件容易写错的事——
 * 1. 文档从哪来（本仓库尚无下发通道，只能由装配方以参数注入；见 spec/45 §8.4 与 NEEDS DECISION）；
 * 2. 装载失败怎么办（必须 fail-closed：解析/签名不过 ⇒ 交出一个"引擎无生效文档"的守卫，
 *    由守卫把受治理的写入一律拒掉，而不是回落到"没有策略"放行）；
 * 3. 审计落在哪（沿用既有 `settings-audit.jsonl` 与哈希链写入器，不新增表、不新增通道）。
 *
 * `document === undefined` 与 `document` 装载失败是两种不同状态，必须可观测：
 * 前者是无后台的单机部署（spec/53 §9 明确 V1 不做组织级锁定，写路径不受约束），
 * 后者是下发链路故障（写路径一律拒）。两者都记结构化事件，字段只到版本号与状态级别。
 *
 * 本文件位于 `services/` 而非 `services/settings/`：装配要同时够到 `settings/` 与 `audit/`，
 * 而 eslint `no-restricted-imports` 禁止 `../../**` 跨目录相对引用（进程内边界同样适用）。
 * 把它放回 `settings/` 就必须改成两处引用，别自作聪明挪回去。
 *
 * 作者：Sam（@sam）
 */
import { randomBytes } from 'node:crypto';

import {
  createEnterprisePolicyGuard,
  EnterprisePolicyEngine,
  SettingsError,
  type AuditSink,
  type EnterprisePolicyGuard,
  type SecretStorageMode,
  type SettingsAuditEvent,
  type SignatureVerifier,
} from '@aster/settings';

import { appendChainedJsonl } from '../audit/local-audit.js';

/** 装配结果状态：`not-configured` 是唯一允许"本地照常可写"的状态 */
export type PolicyProtectedState = 'policy-active' | 'policy-not-configured' | 'policy-unavailable';

export interface EnterprisePolicyAssemblyInput {
  /**
   * 已解析或待解析的策略文档（`enterprise-policy.json`，schema 见 `policy-document.ts`）。
   * 由装配方注入：当前仓库没有下发通道，测试用注入即可验证接了引擎的写路径。
   * 禁止在这里新增 IPC 通道、网络端点或数据库表——那属于需要 ADR 的传输层决策。
   */
  readonly document?: unknown;
  readonly auditFile: string;
  readonly clock: { now(): number };
  readonly storageMode: SecretStorageMode;
  /** 签名校验器：后台公钥/内网 CA 属外部依赖，本包不内置信任根（AGENTS.md §7.2） */
  readonly verifySignature?: SignatureVerifier;
  /** 仅内网引导期首份策略可显式打开；默认 false，"没签名"不等于"可信" */
  readonly trustUnsigned?: boolean;
  readonly newId?: () => string;
  /**
   * 结构化日志出口（由组合根绑定到主进程 logger）。
   * 字段名只允许 logger 白名单内的键（reason/count/code/policyVersion），
   * 且只到版本标识与计数级别：策略取值、端点地址、路径一律不进日志。
   */
  readonly log?: (
    level: 'info' | 'warn',
    event: string,
    fields: Record<string, string | number | boolean>,
  ) => void;
}

export interface EnterprisePolicyAssembly {
  /** `policy-not-configured` 时为 undefined：装配层据此不接入策略判断，而不是接入一个空引擎 */
  readonly guard: EnterprisePolicyGuard | undefined;
  readonly protectedState: PolicyProtectedState;
  readonly policyVersion: string | null;
  /** 装载失败的错误码（`SETTINGS-POLICY-*`）；成功或未配置时为 null，供诊断包引用 */
  readonly installErrorCode: string | null;
  /** 策略拒绝事件的目标审计文件由装配层持有，测试与诊断据此复核 */
  readonly audit: AuditSink;
}

/**
 * 审计落地：与企业策略事件同用 `settings-audit.jsonl`（spec/53 §5.1），
 * 走既有的哈希链写入器，保证"被拒事实"可随审计导出一起复核。
 * `list()` 只保留本次会话的内存副本，供设置页与测试直接断言，不重复读盘。
 */
function createChainedSettingsAuditSink(file: string): AuditSink {
  const events: SettingsAuditEvent[] = [];
  return {
    append(event: SettingsAuditEvent): void {
      events.push(event);
      appendChainedJsonl(file, { ...event });
    },
    list: () => [...events],
  };
}

export async function assembleEnterprisePolicy(
  input: EnterprisePolicyAssemblyInput,
): Promise<EnterprisePolicyAssembly> {
  const newId = input.newId ?? (() => `policy-audit-${randomBytes(8).toString('hex')}`);
  const audit = createChainedSettingsAuditSink(input.auditFile);

  if (input.document === undefined) {
    // 字段名沿用 logger 白名单（reason/count/code/policyVersion）：未登记字段会被日志器丢弃
    input.log?.('info', 'settings.policy_not_configured', { reason: 'no-policy-document' });
    return {
      guard: undefined,
      protectedState: 'policy-not-configured',
      policyVersion: null,
      installErrorCode: null,
      audit,
    };
  }

  const engine = new EnterprisePolicyEngine({
    now: input.clock.now,
    ...(input.verifySignature === undefined ? {} : { verifySignature: input.verifySignature }),
    trustUnsigned: input.trustUnsigned ?? false,
  });

  let installErrorCode: string | null = null;
  try {
    const installed = await engine.install(input.document);
    input.log?.('info', 'settings.policy_installed', {
      policyVersion: installed.policyVersion,
      count: installed.lockedCount,
    });
  } catch (error) {
    // 装载失败不降级为"没有策略"：交出一个无生效文档的引擎，守卫据此一律拒写
    installErrorCode = error instanceof SettingsError ? error.code : 'SETTINGS-POLICY-UNCOMPARABLE';
    input.log?.('warn', 'settings.policy_install_failed', { code: installErrorCode });
  }

  const guard = createEnterprisePolicyGuard({
    engine,
    audit,
    clock: input.clock,
    newId,
    storageMode: input.storageMode,
  });
  return {
    guard,
    protectedState: installErrorCode === null ? 'policy-active' : 'policy-unavailable',
    policyVersion: engine.policyVersion,
    installErrorCode,
    audit,
  };
}
