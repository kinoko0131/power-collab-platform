/**
 * Skill 加载通道（spec/24 §3.5）。
 *
 * Skill 是声明式数据资产，没有可执行入口；主 Agent 的 skill selector 在 main 进程内
 * 通过本通道读取已验签落盘的 `SKILL.md` 正文与 `skill.yaml` 元数据。
 * 只接收 packageId/version，不接受任何路径参数（防目录穿越）。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

const SKILL_ERRORS = [
  'ASTER-IPC-INVALID-ARGS',
  'ASTER-TIMEOUT',
  'ASTER-INTERNAL',
  'ASTER-MKT-SKILL-LOAD-FAILED',
] as const;

/** 与 spec/24 §2.3 一致的点号分层 id（长度 3–64，段数 ≤ 5） */
const SKILL_PACKAGE_ID = /^(?=.{3,64}$)[a-z][a-z0-9-]{1,62}(?:\.[a-z][a-z0-9-]{1,62}){0,4}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export const SkillClassificationSchema = z.enum(['L1', 'L2', 'L3', 'L4']);
export const SkillScopeSchema = z.enum(['user', 'project', 'org', 'market']);
export const SkillConfigTypeSchema = z.enum(['string', 'number', 'boolean', 'enum', 'secret']);

/** 宿主渲染与校验用的业务参数（spec/24 §2.6） */
export const SkillConfigFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
  type: SkillConfigTypeSchema,
  default: z.unknown().optional(),
  desc: z.string().min(1),
  needsBusinessConfirmation: z.boolean(),
});

/** L0/L1 选择所需的元数据，来源为 skill.yaml */
export const SkillMetadataSchema = z.object({
  name: z.string().min(1),
  summary: z.string().min(1),
  whenToUse: z.array(z.string().min(1)),
  whenNotToUse: z.array(z.string().min(1)),
  classification: SkillClassificationSchema,
  scope: z.array(SkillScopeSchema),
});

export const skillsLoad = defineIpcChannel({
  name: 'aster.v1.skills.load',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    packageId: z.string().regex(SKILL_PACKAGE_ID),
    /** 缺省取该包当前有效（active）版本 */
    version: z.string().regex(SEMVER).optional(),
  }),
  response: z.object({
    packageId: z.string().min(1),
    version: z.string().min(1),
    body: z.string().min(1),
    format: z.literal('markdown'),
    metadata: SkillMetadataSchema,
    config: z.array(SkillConfigFieldSchema),
    /** 安装时整包 digest，供调用方做缓存键与一致性比对 */
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    auditEventId: z.string().min(1),
  }),
  errorCodes: SKILL_ERRORS,
  timeoutMs: 10_000,
  permission: 'market.read',
  idempotent: true,
});
