/**
 * 更新通道与发布契约。
 *
 * 两个面：
 * - `/admin/updates/*` 管理面：通道配置、发布、下架、发布历史，写操作必须留审计；
 * - `/updates/{platform}/{arch}/{channel}/manifest.json` 客户端面：返回已签名清单，
 *   客户端仍按既有 Ed25519 规则验签并比较版本；无可用版本返回 204。
 *
 * 签名覆盖「除 signature 外的整个清单」，因此 sequence 必须由发布人填写并在发布时固定，
 * 不允许服务端事后改写，否则发布人签署的载荷会与客户端复算的载荷不一致。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { IsoDateTimeSchema } from './admin-base.js';

export const AdminAdminUpdateChannelNameSchema = z.enum(['stable', 'beta', 'hotfix']);
export type AdminAdminUpdateChannelName = z.infer<typeof AdminAdminUpdateChannelNameSchema>;

export const AdminUpdatePlatformSchema = z.enum(['darwin', 'win32', 'linux']);
export const AdminUpdateArchSchema = z.enum(['arm64', 'x64']);

/** 管理面通道视图 */
export const AdminUpdateChannelSchema = z.object({
  channelId: z.string().min(1),
  platform: AdminUpdatePlatformSchema,
  arch: AdminUpdateArchSchema,
  name: AdminAdminUpdateChannelNameSchema,
  currentVersion: z.string().nullable(),
  rolloutPercent: z.number().int().min(0).max(100),
  required: z.boolean(),
  enabled: z.boolean(),
  updatedAt: IsoDateTimeSchema,
});

export const AdminUpdateChannelQuerySchema = z.object({
  platform: AdminUpdatePlatformSchema.optional(),
  arch: AdminUpdateArchSchema.optional(),
  name: AdminAdminUpdateChannelNameSchema.optional(),
});

export const AdminUpdateChannelCreateSchema = z.object({
  platform: AdminUpdatePlatformSchema,
  arch: AdminUpdateArchSchema,
  name: AdminAdminUpdateChannelNameSchema,
  rolloutPercent: z.number().int().min(0).max(100).optional(),
  required: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

/** 只允许改灰度、强制与启停；平台/架构/通道名是身份，不允许原地改名 */
export const AdminUpdateChannelUpdateSchema = z.object({
  rolloutPercent: z.number().int().min(0).max(100).optional(),
  required: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

export const AdminUpdateReleaseSchema = z.object({
  releaseId: z.string().min(1),
  channelId: z.string().min(1),
  platform: AdminUpdatePlatformSchema,
  arch: AdminUpdateArchSchema,
  channel: AdminAdminUpdateChannelNameSchema,
  version: z.string().min(1),
  build: z.number().int().min(1),
  sequence: z.number().int().min(1),
  artifactUrl: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
  keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  signature: z.string().regex(/^[A-Za-z0-9+/=]{20,512}$/),
  notes: z.string(),
  minimumVersion: z.string().min(1),
  publishedBy: z.string().min(1),
  publishedByName: z.string().min(1),
  publishedAt: IsoDateTimeSchema,
  yankedAt: IsoDateTimeSchema.nullable(),
});

/**
 * 发布请求：签名由发布人离线生成，服务端只存储、不代签。
 * sequence 必须与签名载荷中的 sequence 一致；服务端拒绝重复序号。
 */
export const AdminUpdateReleasePublishSchema = z.object({
  channelId: z.string().min(1),
  version: z.string().min(1),
  build: z.number().int().min(1),
  sequence: z.number().int().min(1),
  artifactUrl: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
  keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  signature: z.string().regex(/^[A-Za-z0-9+/=]{20,512}$/),
  notes: z.string().max(2000).optional(),
  minimumVersion: z.string().min(1),
});

export const AdminUpdateReleaseYankSchema = z.object({
  reason: z.string().min(5, '下架原因至少 5 个字'),
});

export const AdminUpdateReleaseQuerySchema = z.object({
  channelId: z.string().min(1).optional(),
  limit: z.number().int().positive().max(200).optional(),
});

/**
 * 客户端清单：字段与 `apps/desktop/src/main/services/updater/manifest.ts` 的
 * `AdminUpdateManifest` 逐字一致。多一个字段或少一个字段都会改变签名载荷，故不做宽松透传。
 */
export const AdminUpdateManifestSchema = z.object({
  schemaVersion: z.literal(1),
  sequence: z.number().int().min(1),
  keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  channel: AdminAdminUpdateChannelNameSchema,
  platform: z.string().min(1),
  arch: z.string().min(1),
  version: z.string().min(1),
  build: z.number().int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  minimumVersion: z.string().min(1),
  rollout: z.object({ percent: z.number().int().min(0).max(100) }),
  notes: z.string(),
  artifactName: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
  rollback: z
    .object({
      toVersion: z.string().min(1),
      sequence: z.number().int().min(1),
    })
    .optional(),
  signature: z.string().regex(/^[A-Za-z0-9+/=]{20,512}$/),
});

export type AdminUpdateChannel = z.infer<typeof AdminUpdateChannelSchema>;
export type AdminUpdateChannelQuery = z.infer<typeof AdminUpdateChannelQuerySchema>;
export type AdminUpdateChannelCreate = z.infer<typeof AdminUpdateChannelCreateSchema>;
export type AdminUpdateChannelUpdate = z.infer<typeof AdminUpdateChannelUpdateSchema>;
export type AdminUpdateRelease = z.infer<typeof AdminUpdateReleaseSchema>;
export type AdminUpdateReleasePublish = z.infer<typeof AdminUpdateReleasePublishSchema>;
export type AdminUpdateReleaseYank = z.infer<typeof AdminUpdateReleaseYankSchema>;
export type AdminUpdateReleaseQuery = z.infer<typeof AdminUpdateReleaseQuerySchema>;
export type AdminUpdateManifest = z.infer<typeof AdminUpdateManifestSchema>;
