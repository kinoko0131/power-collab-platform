/**
 * 工具描述符「风险 × 副作用 × 审批」自洽契约测试（AGENTS §7 红线 3、§8 自检清单、spec/13 §1.2）。
 *
 * 两层保障：
 * 1. schema 级正/负例：R2/R3+never、network/fs.write/process+never、非幂等出网非 always
 *    必须被拒，且携带 errors.ts 登记的具体错误码；
 * 2. 全仓注册表测试：遍历所有描述符注册点导出的真实描述符
 *    （agent-runtime 工具 + 桌面宿主 fs.write_file），逐条过同一 schema。
 *    宿主注册点在 apps/desktop 下且无包别名，契约门禁必须可达注册现场，
 *    故此处显式跨目录静态导入（仅测试代码，不引入任何运行期反向依赖）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import * as agentRuntime from '@aster/agent-runtime';
// eslint-disable-next-line no-restricted-imports -- 全仓注册表门禁必须直达宿主注册现场（fs.write_file）；仅测试引用，无运行期反向依赖（与 reports/merge/evidence 先例同等处置）
import { WRITE_FILE_DESCRIPTOR } from '../../../apps/desktop/src/main/host/agent-tools.js';
import {
  AppErrorSchema,
  ERROR_REGISTRY,
  ToolDescriptorPolicySchema,
  TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE,
  TOOL_DESCRIPTOR_EGRESS_OPTOUT_CODE,
  validateToolDescriptorPolicy,
} from '../src/index.js';

const TRACE_ID = '01JDESCRPT0POLICY0TEST00';

/** 合法基线：R0 + none + never + 幂等；各用例只覆盖被考察字段 */
function policyOf(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    name: 'test.tool',
    risk: 'R0',
    sideEffects: ['none'],
    requiresApproval: 'never',
    idempotent: true,
    version: '1.0.0',
    ...overrides,
  };
}

describe('描述符自洽契约：拒绝形态（规则 A）', () => {
  it('R2 + never 被拒，错误码为登记过的 ASTER-TOOL-DESC-APPROVAL-INCOHERENT', () => {
    const error = validateToolDescriptorPolicy(policyOf({ risk: 'R2' }), TRACE_ID);
    expect(error).not.toBeNull();
    expect(error?.code).toBe(TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE);
    expect(ToolDescriptorPolicySchema.safeParse(policyOf({ risk: 'R2' })).success).toBe(false);
  });

  it('R3 + never 被拒', () => {
    const error = validateToolDescriptorPolicy(policyOf({ risk: 'R3' }), TRACE_ID);
    expect(error?.code).toBe(TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE);
  });

  it('network + never 被拒（复现 v1 审查的 browser.navigate 原始病灶形态）', () => {
    const auditShape = policyOf({
      name: 'browser.navigate',
      risk: 'R1',
      sideEffects: ['network'],
      requiresApproval: 'never',
      idempotent: false,
    });
    const error = validateToolDescriptorPolicy(auditShape, TRACE_ID);
    expect(error?.code).toBe(TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE);
    expect(error?.details?.['tool']).toBe('browser.navigate');
  });

  it('fs.write + never 被拒', () => {
    const error = validateToolDescriptorPolicy(policyOf({ sideEffects: ['fs.write'] }), TRACE_ID);
    expect(error?.code).toBe(TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE);
  });

  it('process + never 被拒', () => {
    const error = validateToolDescriptorPolicy(policyOf({ sideEffects: ['process'] }), TRACE_ID);
    expect(error?.code).toBe(TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE);
  });
});

describe('描述符自洽契约：拒绝形态（规则 B：非幂等出网不得静默退出审批）', () => {
  it('非幂等 + network + policy 被拒，错误码为 ASTER-TOOL-DESC-EGRESS-OPTOUT', () => {
    const error = validateToolDescriptorPolicy(
      policyOf({
        risk: 'R2',
        sideEffects: ['network'],
        requiresApproval: 'policy',
        idempotent: false,
      }),
      TRACE_ID,
    );
    expect(error?.code).toBe(TOOL_DESCRIPTOR_EGRESS_OPTOUT_CODE);
    expect(
      ToolDescriptorPolicySchema.safeParse(
        policyOf({
          risk: 'R2',
          sideEffects: ['network'],
          requiresApproval: 'policy',
          idempotent: false,
        }),
      ).success,
    ).toBe(false);
  });
});

describe('描述符自洽契约：合法形态必须放行', () => {
  it.each([
    ['R0 + none + never', policyOf({})],
    [
      'R2 + network + always + 非幂等（browser.navigate 整改后形态）',
      policyOf({
        risk: 'R2',
        sideEffects: ['network'],
        requiresApproval: 'always',
        idempotent: false,
      }),
    ],
    [
      'R1 + network + policy + 幂等（market.list 整改后形态）',
      policyOf({ risk: 'R1', sideEffects: ['network'], requiresApproval: 'policy' }),
    ],
    [
      'R1 + fs.write + policy',
      policyOf({ risk: 'R1', sideEffects: ['fs.write'], requiresApproval: 'policy' }),
    ],
    ['R0 + external + never（ask_user 形态）', policyOf({ sideEffects: ['external'] })],
    ['R0 + fs.read + never', policyOf({ sideEffects: ['fs.read'] })],
  ])('%s 通过校验（返回 null）', (_case, descriptor) => {
    expect(validateToolDescriptorPolicy(descriptor, TRACE_ID)).toBeNull();
    expect(ToolDescriptorPolicySchema.safeParse(descriptor).success).toBe(true);
  });
});

describe('错误码注册完整性', () => {
  it('两条新码均已登记元数据，且拒绝结果符合 AppError 契约', () => {
    for (const code of [
      TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE,
      TOOL_DESCRIPTOR_EGRESS_OPTOUT_CODE,
    ] as const) {
      expect(ERROR_REGISTRY[code]).toBeDefined();
      expect(ERROR_REGISTRY[code].retryable).toBe(false);
    }
    const error = validateToolDescriptorPolicy(policyOf({ risk: 'R2' }), TRACE_ID);
    expect(AppErrorSchema.safeParse(error).success).toBe(true);
  });
});

/** 描述符形状探测：裸描述符或 executor.descriptor，统一收集 */
function extractDescriptors(value: unknown, sink: Map<string, Record<string, unknown>>): void {
  if (Array.isArray(value)) {
    for (const item of value) extractDescriptors(item, sink);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const obj = value as Record<string, unknown>;
  const isDescriptor =
    typeof obj['name'] === 'string' &&
    typeof obj['risk'] === 'string' &&
    Array.isArray(obj['sideEffects']) &&
    typeof obj['requiresApproval'] === 'string' &&
    typeof obj['idempotent'] === 'boolean';
  if (isDescriptor) {
    sink.set(obj['name'] as string, obj);
    return;
  }
  if ('descriptor' in obj) extractDescriptors(obj['descriptor'], sink);
}

describe('全仓注册表：每一条已注册描述符必须满足自洽契约', () => {
  const collected = new Map<string, Record<string, unknown>>();
  for (const exported of Object.values(agentRuntime)) {
    extractDescriptors(exported, collected);
  }
  extractDescriptors(WRITE_FILE_DESCRIPTOR, collected);

  it('扫描必须真实覆盖所有注册点（防止空集合假通过）', () => {
    expect(collected.size).toBeGreaterThanOrEqual(15);
    for (const name of [
      'fs.read_file',
      'fs.list_dir',
      'search.text',
      'fs.propose_patch',
      'fs.apply_patch',
      'fs.write_file',
      'term.run',
      'todo.write',
      'ask_user',
      'browser.navigate',
      'browser.screenshot',
      'browser.console',
      'market.list',
      'market.install',
      'market.invoke',
    ]) {
      expect(collected.has(name), `描述符 ${name} 未进入全仓扫描`).toBe(true);
    }
  });

  it.each([...collected.entries().map(([name, d]) => [name, d] as const)])(
    '%s 通过策略校验',
    (name, descriptor) => {
      const error = validateToolDescriptorPolicy(descriptor, TRACE_ID);
      expect(error, `描述符 ${name} 违反自洽契约: ${error?.message ?? ''}`).toBeNull();
    },
  );
});
