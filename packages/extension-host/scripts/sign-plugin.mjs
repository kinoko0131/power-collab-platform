#!/usr/bin/env node
/**
 * 给目录型插件包生成 signature.json（仅测试/发布流水线使用）。
 *
 * 用法：node packages/extension-host/scripts/sign-plugin.mjs <插件目录> <私钥PEM> <keyId>
 *
 * 作者：Sam（@sam）
 */
import { createHash, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [pluginDir, privateKeyPath, keyId] = process.argv.slice(2);
if (pluginDir === undefined || privateKeyPath === undefined || keyId === undefined) {
  console.error('用法：node sign-plugin.mjs <插件目录> <私钥PEM> <keyId>');
  process.exit(2);
}

const manifestRaw = await readFile(path.join(pluginDir, 'manifest.json'));
const manifest = JSON.parse(manifestRaw.toString('utf8'));
const entryRaw = await readFile(path.join(pluginDir, manifest.entry));
const digest = `sha256:${createHash('sha256')
  .update(Buffer.concat([manifestRaw, Buffer.from('\n'), entryRaw]))
  .digest('hex')}`;
const privateKey = await readFile(privateKeyPath, 'utf8');
const signature = sign(null, Buffer.from(digest), privateKey).toString('base64');
await writeFile(
  path.join(pluginDir, 'signature.json'),
  `${JSON.stringify({ schemaVersion: 1, algorithm: 'ed25519', keyId, digest, signature }, null, 2)}\n`,
  'utf8',
);
console.log(JSON.stringify({ ok: true, packageId: manifest.packageId, digest, keyId }));
