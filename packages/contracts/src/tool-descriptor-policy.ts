/**
 * 工具描述符「风险 × 副作用 × 审批」自洽契约（spec/13 §1.2、AGENTS §7 红线 3、§8 自检清单）。
 *
 * 背景（v1 安全审查）：`browser.navigate` 曾以 R1/network/never 的形态通过注册校验，
 * 声明层没有机器可判的自洽规则，越界描述符只能靠人工审查才能暴露。
 * 本文件把该规则钉在契约边界上：
 * - 规则 A（审批自洽）：risk 为 R2/R3，或 sideEffects 命中危险集合
 *   （network / fs.write / process）时，禁止声明 requiresApproval: 'never'。
 *   依据：AGENTS §7 红线 3「R2/R3 工具无有效 approvalToken 一律拒绝」，
 *   出网与落盘类副作用不得由模型单方面静默触发。
 * - 规则 B（出网策略不可静默退出）：非幂等且带 network 副作用的工具必须 'always'。
 *   'policy' 会被宿主审批服务折叠为「一次审批」（host/tool-loop 口径），
 *   超时后禁止重放的非幂等出网动作不允许依赖会话级记忆放行。
 * - `external`（向用户追问、UI 联动）不在危险集合内：其本身就是人机确认通道，
 *   `ask_user` 为 external + never 属合法形态。
 *
 * 违反本契约不是警告，是带登记错误码的拒绝（AGENTS §4.6）。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { createAppError, type AppError, type ErrorCode } from './errors.js';

/** 与 agent-runtime 的 SideEffect / ToolRisk / requiresApproval 枚举逐一对齐（契约唯一来源在本包） */
export const TOOL_DESCRIPTOR_RISKS = ['R0', 'R1', 'R2', 'R3'] as const;
export const TOOL_DESCRIPTOR_SIDE_EFFECTS = [
  'none',
  'fs.read',
  'fs.write',
  'process',
  'network',
  'external',
] as const;
export const TOOL_DESCRIPTOR_APPROVAL_POLICIES = ['never', 'policy', 'always'] as const;

/**
 * 危险副作用集合：网络出网 / 文件系统写入 / 进程 spawn。
 * 命中任一即不得声明 never 审批（规则 A）；fs.read / none / external 不在此列。
 */
export const DANGEROUS_SIDE_EFFECTS = ['network', 'fs.write', 'process'] as const;

/** 触发规则拒绝时登记的错误码（均已注册在 errors.ts） */
export const TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE: ErrorCode =
  'ASTER-TOOL-DESC-APPROVAL-INCOHERENT';
export const TOOL_DESCRIPTOR_EGRESS_OPTOUT_CODE: ErrorCode = 'ASTER-TOOL-DESC-EGRESS-OPTOUT';

/** 只做自洽判定所需的最小字段面；其余描述符字段透传，避免与 agent-runtime 的完整形状对撞 */
const PolicyShapeSchema = z
  .object({
    name: z.string().min(1),
    risk: z.enum(TOOL_DESCRIPTOR_RISKS),
    sideEffects: z.array(z.enum(TOOL_DESCRIPTOR_SIDE_EFFECTS)),
    requiresApproval: z.enum(TOOL_DESCRIPTOR_APPROVAL_POLICIES),
    idempotent: z.boolean(),
  })
  .passthrough();

type PolicyIssue = { readonly rule: 'approval' | 'egress' };

export const ToolDescriptorPolicySchema = PolicyShapeSchema.superRefine((descriptor, ctx) => {
  const dangerousHit = descriptor.sideEffects.filter((effect) =>
    (DANGEROUS_SIDE_EFFECTS as readonly string[]).includes(effect),
  );
  // 规则 A：R2/R3 或危险副作用 ⇒ 不允许 never
  const needsApproval =
    descriptor.risk === 'R2' || descriptor.risk === 'R3' || dangerousHit.length > 0;
  if (needsApproval && descriptor.requiresApproval === 'never') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `审批策略与风险/副作用不自洽：risk=${descriptor.risk}、sideEffects=[${dangerousHit.join(',')}] 不得声明 requiresApproval='never'`,
      path: ['requiresApproval'],
      params: { rule: 'approval' } satisfies PolicyIssue,
    });
    return;
  }
  // 规则 B：非幂等 + network ⇒ 必须 always（'policy' 视为静默退出出网策略）
  if (
    descriptor.idempotent === false &&
    descriptor.sideEffects.includes('network') &&
    descriptor.requiresApproval !== 'always'
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `非幂等出网工具必须 requiresApproval='always'，当前为 '${descriptor.requiresApproval}'`,
      path: ['requiresApproval'],
      params: { rule: 'egress' } satisfies PolicyIssue,
    });
  }
});
export type ToolDescriptorPolicyInput = z.infer<typeof PolicyShapeSchema>;

/**
 * 描述符策略自洽校验：通过返回 null；违例返回携带登记错误码的 AppError。
 * 结构不合法（枚举越界、缺字段）同样拒绝，统一归入审批自洽码并在 details 标注原因。
 */
export function validateToolDescriptorPolicy(input: unknown, traceId: string): AppError | null {
  const parsed = ToolDescriptorPolicySchema.safeParse(input);
  if (parsed.success) return null;
  const first = parsed.error.issues[0] as
    | { message?: string; params?: Partial<PolicyIssue> }
    | undefined;
  const rule = first?.params?.rule;
  // 结构不合法（枚举越界、缺字段）归入审批自洽码；规则 B 单独成码，排查时可区分
  const code: ErrorCode =
    rule === 'egress'
      ? TOOL_DESCRIPTOR_EGRESS_OPTOUT_CODE
      : TOOL_DESCRIPTOR_APPROVAL_INCOHERENT_CODE;
  const toolName =
    typeof input === 'object' && input !== null ? String((input as { name?: unknown }).name) : '';
  return createAppError(code, traceId, {
    tool: toolName,
    reason: rule === undefined ? 'descriptor_shape_invalid' : `rule_${rule}`,
    detail: first?.message ?? 'descriptor rejected',
  });
}
