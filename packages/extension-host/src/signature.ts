/**
 * 市场包整包摘要、规范化签名载荷与 Ed25519 验签。
 *
 * 口径（spec/47 §2.4–2.5，v0.13 整包裁定）：
 * - `digest` 覆盖除 `signature.json` 外全部普通文件，按相对路径 UTF-8 字节序升序；
 * - 单项 `sha256(relPath + "\0" + 文件原始字节)`，清单项 `relPath\0<hex>\n`，
 *   终值 `sha256:<hex>`；`manifest.json` 按原文参与，不做 JSON 规范化；
 * - `integrity.hash` 与 digest 同算序，但排除 `manifest.json` 与 `signature.json`，
 *   返回**裸 64 位 hex**（无 `sha256:` 前缀）；
 * - 签名对象是规范化载荷 JSON（键字典序、无空白），不是 digest 原串。
 *
 * 作者：Sam（@sam）
 */
import { createHash, sign, verify } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { SignatureFileSchema, type SignatureFile } from './manifest.js';
// 规范化实现只有一份：与打包器共用同一模块，避免两处各写一份后载荷漂移
import {
  buildSignaturePayload,
  canonicalJson,
  type SignaturePayload,
} from './signature-payload.mjs';

export { buildSignaturePayload, canonicalJson };
export type { SignaturePayload };

/**
 * 整包 digest：覆盖除 `signature.json` 外全部普通文件。
 * 空目录/目录条目不计；符号链接直接拒绝（无法保证"字节即交付字节"）。
 */
export async function computePackageDigest(sourceDir: string): Promise<string> {
  return computeDigest(sourceDir, new Set(['signature.json']), true);
}

/**
 * `integrity.hash`：同一算序，排除 `manifest.json` 与 `signature.json`。
 * 返回裸 64 位 hex，写入 manifest 时不得带 `sha256:` 前缀。
 */
export async function computeContentIntegrity(sourceDir: string): Promise<string> {
  return computeDigest(sourceDir, new Set(['manifest.json', 'signature.json']), false);
}

/** `manifestHash`：manifest.json 原始字节摘要，带 `sha256:` 前缀 */
export async function computeManifestHash(sourceDir: string): Promise<string> {
  const bytes = await readFile(path.join(sourceDir, 'manifest.json'));
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function computeDigest(
  sourceDir: string,
  excluded: ReadonlySet<string>,
  withPrefix: boolean,
): Promise<string> {
  const root = path.resolve(sourceDir);
  const files: { relPath: string; absolute: string }[] = [];

  const stack: { absolute: string; relative: string }[] = [{ absolute: root, relative: '' }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    for (const entry of await readdir(current.absolute, { withFileTypes: true })) {
      const relPath = current.relative === '' ? entry.name : `${current.relative}/${entry.name}`;
      const absolute = path.join(current.absolute, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`包内不允许符号链接：${relPath}`);
      }
      if (entry.isDirectory()) {
        stack.push({ absolute, relative: relPath });
        continue;
      }
      if (!entry.isFile()) throw new Error(`包内存在非法条目：${relPath}`);
      if (!excluded.has(relPath)) files.push({ relPath, absolute });
    }
  }

  // UTF-8 字节序排序：不能用 localeCompare，否则不同平台/语言会给出不同结果
  files.sort((left, right) =>
    Buffer.compare(Buffer.from(left.relPath, 'utf8'), Buffer.from(right.relPath, 'utf8')),
  );

  const lines: string[] = [];
  for (const file of files) {
    const bytes = await readFile(file.absolute);
    const item = createHash('sha256')
      .update(Buffer.concat([Buffer.from(`${file.relPath}\0`, 'utf8'), bytes]))
      .digest('hex');
    lines.push(`${file.relPath}\0${item}\n`);
  }
  const total = createHash('sha256').update(lines.join(''), 'utf8').digest('hex');
  return withPrefix ? `sha256:${total}` : total;
}

export async function readSignature(sourceDir: string): Promise<SignatureFile> {
  const raw = await readFile(path.join(sourceDir, 'signature.json'), 'utf8');
  return SignatureFileSchema.parse(JSON.parse(raw));
}

/**
 * 用 signature.json 的**声明字段**重建载荷并验 Ed25519。
 *
 * 签名保护的是"签名文件声明的这些值"，因此这里绝不能用实算值顶替：
 * 否则任何人都可以改 `digest` 而不破坏签名。实算值与声明值的比对
 * 由调用方在验签**通过之后**执行（spec/23 §6.2.3 的既定顺序）。
 */
export function verifyPackageSignature(
  signature: SignatureFile,
  trustedKeys: Readonly<Record<string, string>>,
): boolean {
  const publicKeyPem = trustedKeys[signature.keyId];
  if (publicKeyPem === undefined) return false;
  try {
    const payload = buildSignaturePayload({
      schemaVersion: signature.schemaVersion,
      algorithm: signature.algorithm,
      keyId: signature.keyId,
      digest: signature.digest,
      // 只有 signature.json 声明过 manifestHash 才纳入载荷，保持"缺省键省略"
      ...(signature.manifestHash === undefined ? {} : { manifestHash: signature.manifestHash }),
      ...(signature.signedAt === undefined ? {} : { signedAt: signature.signedAt }),
    });
    return verify(
      null,
      Buffer.from(payload, 'utf8'),
      publicKeyPem,
      Buffer.from(signature.signature, 'base64'),
    );
  } catch {
    return false;
  }
}

/** 仅用于测试与夹具生成；生产签名由发行方离线完成 */
export function signSignaturePayload(payload: SignaturePayload, privateKeyPem: string): string {
  return sign(null, Buffer.from(buildSignaturePayload(payload), 'utf8'), privateKeyPem).toString(
    'base64',
  );
}
