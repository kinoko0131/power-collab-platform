#!/usr/bin/env node
/**
 * 给目录型资产包（plugin/skill/template）注入 integrity 并生成 signature.json。
 *
 * 用法：node packages/extension-host/scripts/sign-plugin.mjs <包目录> <私钥PEM> <keyId>
 *
 * 与 spec/47 §2.4–2.5 一致：
 * - integrity.hash 覆盖除 manifest.json/signature.json 外全部文件，裸 64 hex；
 * - digest 覆盖除 signature.json 外全部文件（含 manifest.json 原文），带 sha256: 前缀；
 * - 签名对象为规范化载荷 JSON（键字典序、无空白），不再签 digest 原串。
 *
 * 作者：Sam（@sam）
 */
import { createHash, sign } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [packageDir, privateKeyPath, keyId] = process.argv.slice(2);
if (packageDir === undefined || privateKeyPath === undefined || keyId === undefined) {
  console.error('用法：node sign-plugin.mjs <包目录> <私钥PEM> <keyId>');
  process.exit(2);
}

async function collectFiles(root, relative = '') {
  const files = [];
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const relPath = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`包内不允许符号链接：${relPath}`);
    if (entry.isDirectory()) files.push(...(await collectFiles(root, relPath)));
    else if (entry.isFile()) files.push(relPath);
  }
  return files;
}

async function computeDigest(root, excluded) {
  const files = (await collectFiles(root))
    .filter((relPath) => !excluded.has(relPath))
    .sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
  const lines = [];
  for (const relPath of files) {
    const bytes = await readFile(path.join(root, relPath));
    const item = createHash('sha256')
      .update(Buffer.concat([Buffer.from(`${relPath}\0`, 'utf8'), bytes]))
      .digest('hex');
    lines.push(`${relPath}\0${item}\n`);
  }
  return createHash('sha256').update(lines.join(''), 'utf8').digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(',')}}`;
}

const manifestPath = path.join(packageDir, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
// 1) 先算 integrity（排除 manifest 自身，避免哈希自指）
const integrity = await computeDigest(packageDir, new Set(['manifest.json', 'signature.json']));
// 已一致时不重写 manifest：保留仓库里 prettier 定稿的字节，避免格式化与签名互相打架
if (manifest.integrity?.hash !== integrity) {
  manifest.integrity = { algorithm: 'sha256', hash: integrity };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

// 2) manifest 定稿后再算整包 digest 与 manifestHash
const digest = `sha256:${await computeDigest(packageDir, new Set(['signature.json']))}`;
const manifestHash = `sha256:${createHash('sha256')
  .update(await readFile(manifestPath))
  .digest('hex')}`;
const signedAt = new Date().toISOString();
const payload = canonicalJson({
  schemaVersion: 1,
  algorithm: 'ed25519',
  keyId,
  digest,
  manifestHash,
  signedAt,
});
const privateKey = await readFile(privateKeyPath, 'utf8');
const signature = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
await writeFile(
  path.join(packageDir, 'signature.json'),
  `${JSON.stringify({ schemaVersion: 1, algorithm: 'ed25519', keyId, digest, manifestHash, signedAt, signature }, null, 2)}\n`,
  'utf8',
);
const packageId = manifest.packageId ?? manifest.id;
console.log(JSON.stringify({ ok: true, packageId, digest, integrity, keyId }));
