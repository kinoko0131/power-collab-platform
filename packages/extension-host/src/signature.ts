/**
 * 插件签名与验签。
 *
 * M1 用 Ed25519：签名对象是 manifest 与入口文件原文的 SHA-256 摘要，
 * 不做 JSON 重排，避免"格式化差异导致签名失效"的隐性约定。
 *
 * ⚠️ 签名覆盖范围仅限 `manifest.json` 与 `entry` 入口文件：
 * 包内其他资源（图片、模板、附加 JS/JSON 等）**不在签名覆盖范围**，
 * 改动这些资源不会被现有 digest 检出。本轮不扩展签名范围（需变更契约），
 * 阅读审计/验签结论时不得误判为“整包可信”。
 *
 * 作者：Sam（@sam）
 */
import { createHash, sign, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SignatureFileSchema, type SignatureFile } from './manifest.js';

/**
 * 摘要覆盖范围：manifest.json 原文 + 换行 + 入口文件原文。
 * 注意：包内其他资源不在摘要/签名覆盖范围内（见文件头说明）。
 */
export async function computePluginDigest(sourceDir: string, entry: string): Promise<string> {
  const manifestBytes = await readFile(path.join(sourceDir, 'manifest.json'));
  const entryBytes = await readFile(path.join(sourceDir, entry));
  const combined = Buffer.concat([manifestBytes, Buffer.from('\n'), entryBytes]);
  return `sha256:${createHash('sha256').update(combined).digest('hex')}`;
}

export async function readSignature(sourceDir: string): Promise<SignatureFile> {
  const raw = await readFile(path.join(sourceDir, 'signature.json'), 'utf8');
  return SignatureFileSchema.parse(JSON.parse(raw));
}

/** 验证签名；公钥按 keyId 从宿主信任列表取，未登记 keyId 一律拒绝 */
export function verifyPluginSignature(
  digest: string,
  signature: SignatureFile,
  trustedKeys: Readonly<Record<string, string>>,
): boolean {
  const publicKeyPem = trustedKeys[signature.keyId];
  if (publicKeyPem === undefined) return false;
  if (signature.digest !== digest) return false;
  try {
    return verify(
      null,
      Buffer.from(signature.digest),
      publicKeyPem,
      Buffer.from(signature.signature, 'base64'),
    );
  } catch {
    return false;
  }
}

/** 仅用于测试与 fixture 生成；生产签名由发行方离线完成 */
export function signDigest(digest: string, privateKeyPem: string): string {
  return sign(null, Buffer.from(digest), privateKeyPem).toString('base64');
}
