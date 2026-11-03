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
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const SignatureFileSchema = z.object({
  schemaVersion: z.literal(1),
  algorithm: z.literal('ed25519'),
  keyId: z.string().min(1),
  /** sha256:<hex>，覆盖 manifest.json + '\n' + 入口文件原文字节 */
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  signature: z.string().min(1),
});

export type SignatureFile = z.infer<typeof SignatureFileSchema>;
