/**
 * 企业策略文档 schema（`enterprise-policy.json`，spec/45 §8.2/§8.4；PRD F-SET-06 验收「策略签名校验」）。
 *
 * 这里是**公共边界**（后台下发 → 客户端执行），按 AGENTS.md §4.2 用 Zod 校验、类型从 schema 推导。
 * 全部负例走 fail-closed：文档只要有一条规则读不懂，整份文档判非法，
 * 而不是"跳过坏规则继续执行好规则"——后者会让攻击者用一条畸形规则淹没一条真锁。
 *
 * 版本轴的取舍（注释即约束，避免隐式约定）：spec/45 §8.4 同时要求 policyVersion
 * "单调递增"与"内容寻址 hash"。hash 本身没有序，可比的是签发时间，因此
 * **单调性判据取 `issuedAt`**，`policyVersion` 只作为可复核的标识落进审计。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { findPolicyKeySpec } from './policy-catalog.js';
import type { PolicyValue } from './policy-order.js';

const PolicyValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().min(1).max(256)).readonly(),
]);

const PolicyRuleSchema = z
  .object({
    key: z.string().min(1).max(160),
    value: PolicyValueSchema,
    /** true = 本地不可修改；false = 本地可写但与策略值冲突时取更严格者 */
    locked: z.boolean(),
    note: z.string().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const spec = findPolicyKeySpec(rule.key);
    if (spec === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['key'],
        message: `未登记的企业策略键：${rule.key}`,
      });
      return;
    }
    // 纯锁键不带可比值：comparator 为 null 却 locked=false 等于"下发了一条谁都不执行的规则"
    if (spec.comparator === null && !rule.locked) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['locked'],
        message: `${rule.key} 只能以 locked=true 下发`,
      });
    }
    if (!matchesValueKind(rule.value, spec.valueKind)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `${rule.key} 的值形状必须是 ${spec.valueKind}`,
      });
      return;
    }
    if (spec.comparator?.kind === 'enum' && !spec.comparator.order.includes(String(rule.value))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `${rule.key} 的取值不在危险度序位表内`,
      });
    }
    if (spec.comparator?.kind === 'min' && typeof rule.value === 'number' && rule.value < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: `${rule.key} 必须为非负数`,
      });
    }
  });

function matchesValueKind(
  value: PolicyValue,
  kind: 'string' | 'number' | 'boolean' | 'string[]',
): boolean {
  switch (kind) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number';
    case 'boolean':
      return typeof value === 'boolean';
    case 'string[]':
      return typeof value === 'object';
  }
}

export const EnterprisePolicyDocumentSchema = z
  .object({
    /** 后台下发标识（内容寻址 hash 或版本号）；单调性由 issuedAt 判定，见文件头注释 */
    policyVersion: z.string().min(1).max(80),
    issuedAt: z.number().int().nonnegative(),
    /** 缺省表示长期有效；到期后锁仍然生效（fail-closed），只是标记为 stale */
    expiresAt: z.number().int().nonnegative().optional(),
    signature: z
      .object({
        alg: z.literal('ed25519'),
        keyId: z.string().min(1).max(120),
        /** base64（签名值不是密钥，允许进文档） */
        value: z.string().min(16).max(256),
      })
      .strict()
      .optional(),
    rules: z.array(PolicyRuleSchema).max(200),
  })
  .strict()
  .superRefine((doc, ctx) => {
    if (doc.expiresAt !== undefined && doc.expiresAt <= doc.issuedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt 必须晚于 issuedAt',
      });
    }
    const counts = new Map<string, number>();
    for (const rule of doc.rules) {
      counts.set(rule.key, (counts.get(rule.key) ?? 0) + 1);
    }
    for (const [key, count] of counts) {
      if (count > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rules'],
          message: `策略键重复：${key}`,
        });
      }
    }
  });

export type EnterprisePolicyRule = z.infer<typeof PolicyRuleSchema>;
/** 类型一律从 schema 推导（AGENTS.md §4.2），不手写重复结构 */
export type EnterprisePolicyDocument = z.infer<typeof EnterprisePolicyDocumentSchema>;
export type EnterprisePolicySignature = NonNullable<EnterprisePolicyDocument['signature']>;

export type PolicyParseResult =
  | { readonly ok: true; readonly document: EnterprisePolicyDocument }
  | { readonly ok: false; readonly issues: readonly string[] };

/** 解析后台下发的策略文档；任何一条 issue 都使整份文档失效 */
export function parseEnterprisePolicy(raw: unknown): PolicyParseResult {
  const parsed = EnterprisePolicyDocumentSchema.safeParse(raw);
  if (parsed.success) {
    return { ok: true, document: parsed.data };
  }
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
  };
}
