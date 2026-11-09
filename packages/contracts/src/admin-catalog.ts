/**
 * 市场包与模板库的列表契约。
 * 这两个路径（`/market/packages`、`/templates`）此前只存在于前端 HttpAdminApi 里，
 * 属于「契约外偷偷调用」；收敛到契约后由服务端按同一 schema 实现与校验。
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { AdminRoleSchema, IsoDateTimeSchema, pagedSchema } from './admin-base.js';

/** 双语字段：中文必填，英文可缺（后台表单不强求英文） */
export const LocalizedTextSchema = z.object({
  'zh-CN': z.string().min(1),
  'en-US': z.string().min(1).optional(),
});

export const PackageTypeSchema = z.enum(['plugin', 'skill', 'template']);
export const PackageStatusSchema = z.enum(['published', 'deprecated', 'yanked', 'revoked']);
export const PackageClassificationSchema = z.enum(['public', 'internal', 'secret', 'confidential']);
export const SignatureStatusSchema = z.enum(['verified', 'unsigned', 'invalid']);
export const VisibilityScopeSchema = z.enum(['org', 'dept', 'user']);

export const PackageSummarySchema = z.object({
  packageId: z.string().min(1),
  type: PackageTypeSchema,
  displayName: LocalizedTextSchema,
  summary: LocalizedTextSchema,
  latestVersion: z.string().min(1),
  publisher: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    verified: z.boolean(),
  }),
  classification: PackageClassificationSchema,
  downloads: z.number().int().nonnegative(),
  rating: z.number().min(0).max(5),
  updatedAt: IsoDateTimeSchema,
  status: PackageStatusSchema,
  tags: z.array(z.string()),
  compatible: z.boolean(),
  category: z.string().min(1),
  /** 后台扩展：签名状态来自验签结果，与管理台展示一致 */
  signature: z.object({
    status: SignatureStatusSchema,
    keyId: z.string().min(1),
  }),
  /** 后台扩展：可见范围 = 密级与策略取交集后的结果 */
  visibility: z.object({
    scope: VisibilityScopeSchema,
    deptIds: z.array(z.string().min(1)),
    roles: z.array(AdminRoleSchema),
  }),
  /** Skill 专属来源；插件为 null */
  source: z.enum(['internal', 'external', 'official']).nullable(),
});

/** 后台上架新包的请求体：库层 CHECK 仅 plugin/skill（模板另有 template 表），故 type 不收 template */
export const PackageCreateSchema = z.object({
  packageId: z.string().min(1).max(128),
  type: z.enum(['plugin', 'skill']),
  displayNameZh: z.string().min(1).max(120),
  summaryZh: z.string().min(1).max(500),
  latestVersion: z.string().min(1).max(32),
  category: z.string().min(1).max(64),
});

export const PackageQuerySchema = z.object({
  type: PackageTypeSchema,
  q: z.string().min(1).optional(),
  status: PackageStatusSchema.optional(),
  category: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().positive().max(100).optional(),
});

export const PackagePageSchema = pagedSchema(PackageSummarySchema);

export const TemplateItemSchema = z.object({
  templateId: z.string().min(1),
  title: LocalizedTextSchema,
  summary: LocalizedTextSchema,
  categoryPath: z.object({
    primary: z.string().min(1),
    secondary: z.array(z.string().min(1)),
  }),
  classification: z.enum(['L1', 'L2', 'L3', 'L4']),
  version: z.string().min(1),
  status: z.enum(['draft', 'pending_review', 'published', 'expired', 'revoked']),
  owner: z.object({
    deptId: z.string().min(1),
    deptName: z.string().min(1),
    userId: z.string().min(1),
    name: z.string().min(1),
  }),
  deptScope: z.array(z.string().min(1)),
  updatedAt: IsoDateTimeSchema,
  previewLines: z.array(z.string()),
});

export const TemplateQuerySchema = z.object({
  q: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
});

/* ---------------- 类型导出：一律从 schema 推导，禁止手写重复结构 ---------------- */

export type LocalizedText = z.infer<typeof LocalizedTextSchema>;
export type PackageType = z.infer<typeof PackageTypeSchema>;
export type PackageStatus = z.infer<typeof PackageStatusSchema>;
export type PackageClassification = z.infer<typeof PackageClassificationSchema>;
export type SignatureStatus = z.infer<typeof SignatureStatusSchema>;
export type VisibilityScope = z.infer<typeof VisibilityScopeSchema>;
export type PackageSummary = z.infer<typeof PackageSummarySchema>;
export type PackageQuery = z.infer<typeof PackageQuerySchema>;
export type PackagePage = z.infer<typeof PackagePageSchema>;
export type PackageCreate = z.infer<typeof PackageCreateSchema>;
export type TemplateItem = z.infer<typeof TemplateItemSchema>;
export type TemplateQuery = z.infer<typeof TemplateQuerySchema>;
