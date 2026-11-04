/**
 * 插件清单契约（M1 最小子集）。
 *
 * M1 只支持目录型插件包与单入口 main.js；zip 解压、资源配额等
 * 由 spec/47 规划，留到后续版本，不在此处提前实现。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

/** 包标识固定三段，避免安装目录被版本号或斜杠污染 */
export const PACKAGE_ID_PATTERN = /^pc\.plugin\.[a-z0-9-]+$/;

export const PluginCommandSchema = z.object({
  id: z.string().regex(/^[a-z][a-zA-Z0-9-]*$/),
  title: z.string().min(1),
  description: z.string().min(1).optional(),
  /** M1 只做声明与回显，不做表单渲染；文件参数走 files 通道 */
  inputSchema: z
    .object({
      type: z.literal('object'),
      properties: z.record(z.unknown()).default({}),
      required: z.array(z.string()).default([]),
    })
    .default({ type: 'object', properties: {}, required: [] }),
});

export const PluginManifestSchema = z.object({
  schemaVersion: z.literal(1),
  packageId: z.string().regex(PACKAGE_ID_PATTERN),
  name: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  publisher: z.string().min(1),
  summary: z.string().min(1).optional(),
  /** 入口文件必须是安装目录内的顶层单文件，禁止路径穿越 */
  entry: z.string().regex(/^[a-zA-Z0-9._-]+\.js$/),
  commands: z.array(PluginCommandSchema).min(1),
  /** 打包注入：覆盖除 manifest.json 与 signature.json 外全部内容，裸 64 位 hex */
  integrity: z.object({
    algorithm: z.literal('sha256'),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/**
 * Skill 包标识：三类资产共用点号分层命名空间（spec/24 §2.3）。
 * `pc.skill.<domain>.<name>`，总长 3–64，段数 ≤ 5，每段 [a-z][a-z0-9-]{1,62}。
 */
export const SKILL_ID_PATTERN = /^(?=.{3,64}$)pc\.skill(?:\.(?=[a-z])[a-z0-9-]{1,62}){1,3}$/;

const LocalizedTextSchema = z.object({
  'zh-CN': z.string().min(1),
  'en-US': z.string().min(1).optional(),
});

const StrictSemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);

/**
 * Skill 安装层清单（spec/24 §2.5.2 / spec/47 §2.2）。
 *
 * 关键约束：skill 是数据资产，没有进程与命令贡献点，
 * `entry` / `commands` / `permissions` / `activationEvents` 出现即拒绝（PKG-003）；
 * `.strict()` 让任何未声明字段（含上述四项）直接解析失败，不复用 PluginManifestSchema。
 */
export const SkillManifestSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    kind: z.literal('skill'),
    id: z.string().regex(SKILL_ID_PATTERN),
    name: LocalizedTextSchema,
    version: StrictSemverSchema,
    publisher: z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      verified: z.boolean(),
    }),
    engine: z.object({ client: z.string().min(1) }),
    /** 由打包脚本注入；覆盖除 manifest.json 与 signature.json 外的全部内容文件 */
    integrity: z.object({
      algorithm: z.literal('sha256'),
      hash: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    classification: z.enum(['L1', 'L2', 'L3', 'L4']),
    owner: z.object({
      deptId: z.string().min(1),
      userId: z.string().min(1),
      contact: z.string().min(1),
    }),
    review: z.object({ required: z.boolean() }),
    summary: LocalizedTextSchema.optional(),
    tags: z.array(z.string().min(1)).optional(),
    license: z.string().min(1).optional(),
    repository: z.string().min(1).optional(),
    limits: z.record(z.unknown()).optional(),
  })
  .strict();

export type SkillManifest = z.infer<typeof SkillManifestSchema>;

/**
 * Template 包标识：`pc.template.<domain>.<name>`，与 skill 同一命名空间规则。
 * 模板与 skill 同为数据资产，但清单契约不同（spec/26 §6、spec/47 §2.2）。
 */
export const TEMPLATE_ID_PATTERN = /^(?=.{3,64}$)pc\.template(?:\.(?=[a-z])[a-z0-9-]{1,62}){1,3}$/;

/** 模板变量定义（spec/26 §6.2/§6.3）：类型闭集，字段显式声明，拒绝 passthrough */
const TemplateVariableSchema = z
  .object({
    key: z.string().min(1),
    label: LocalizedTextSchema,
    type: z.enum(['text', 'number', 'date', 'enum', 'person', 'dept', 'org', 'bool', 'table']),
    required: z.boolean(),
    /** 默认值类型随 type 变化，只校验"存在"，不在此处做类型收窄 */
    default: z.unknown().optional(),
    placeholder: z.string().optional(),
    help: z.string().max(100).optional(),
    maxLength: z.number().int().positive().optional(),
    pattern: z.string().optional(),
    /** enum 与 table 的取值定义，资产里是字符串数组 */
    options: z.array(z.string().min(1)).optional(),
    columns: z.array(z.string().min(1)).optional(),
    sensitive: z.boolean().optional(),
  })
  .strict();

/**
 * Template 安装层清单（spec/47 §2.2、spec/26 §2.3.1）。
 * 与 skill 的差异：kind 固定 template，且 variables / renderEngine 必填。
 */
export const TemplateManifestSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    kind: z.literal('template'),
    id: z.string().regex(TEMPLATE_ID_PATTERN),
    name: LocalizedTextSchema,
    version: StrictSemverSchema,
    publisher: z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      verified: z.boolean(),
    }),
    engine: z.object({ client: z.string().min(1) }),
    integrity: z.object({
      algorithm: z.literal('sha256'),
      hash: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    classification: z.enum(['L1', 'L2', 'L3', 'L4']),
    owner: z.object({
      deptId: z.string().min(1),
      userId: z.string().min(1),
      contact: z.string().min(1),
    }),
    review: z.object({ required: z.boolean() }),
    summary: LocalizedTextSchema.optional(),
    tags: z.array(z.string().min(1)).optional(),
    license: z.string().min(1).optional(),
    repository: z.string().min(1).optional(),
    limits: z.record(z.unknown()).optional(),
    variables: z.array(TemplateVariableSchema),
    renderEngine: z.enum(['docx-v1', 'pptx-v1', 'xlsx-v1', 'md-v1', 'scaffold-v1']),
  })
  .strict();

export type TemplateManifest = z.infer<typeof TemplateManifestSchema>;

/**
 * signature.json：显式字段，禁止 passthrough（未知字段必须拒绝）。
 * manifestHash / signedAt 市场分发必填、私有离线可缺省；缺省不阻断验签，
 * 但缺省时签名载荷也不得凭空补键。
 */
export const SignatureFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    algorithm: z.literal('ed25519'),
    keyId: z.string().min(1),
    /** sha256:<hex>：整包 digest（除 signature.json 外全部文件，含 manifest.json） */
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    signature: z.string().min(1),
    /** manifest.json 原始字节摘要；市场分发必填 */
    manifestHash: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .optional(),
    signedAt: z.string().min(1).optional(),
    /** 市场/企业通道复核签名；私有离线包不要求 */
    marketSignature: z
      .object({
        keyId: z.string().min(1),
        reviewStatus: z.enum(['approved', 'rejected']),
        signature: z.string().min(1),
      })
      .optional(),
  })
  .strict();

export type SignatureFile = z.infer<typeof SignatureFileSchema>;
