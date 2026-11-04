/**
 * 默认打包链路 → 宿主安装的回归测试（作者：Sam，@sam）。
 *
 * 覆盖三件事：
 *   1. 26 个内容资产全部用默认打包脚本产出，并走 host.install（signature.ts 验签 → 登记）；
 *   2. 打包产物的签名能被 signature.ts 的规范化实现验过（与打包器共用同一实现）；
 *   3. manifest 的 summary / classification 类型或取值不合约时，安装必须拒绝且错误可读。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ExtensionHost } from './host.js';
import { readSignature, verifyPackageSignature } from './signature.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ASSET_ROOT = path.join(ROOT, 'docs', 'market-content', 'v1');
const PACK = path.join(ROOT, 'scripts', 'market-content', 'pack.mjs');
const KEY_ID = 'pc-market-pack-test';
const KEY_DIR = path.join(os.tmpdir(), 'pc-market-pack-keys');

function collectAssets(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      found.push(...collectAssets(full));
    } else if (name === 'market-item.json') {
      found.push(path.dirname(full));
    }
  }
  return found.sort();
}

function pack(assetDir: string, outDir: string): void {
  const result = spawnSync(
    process.execPath,
    [PACK, assetDir, '--out', outDir, '--self-trust', '--verify'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`打包失败 ${assetDir}\n${result.stdout}${result.stderr}`);
  }
}

function makeHost(trustedKeys: Record<string, string>): { host: ExtensionHost; root: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-install-'));
  const host = new ExtensionHost({
    installRoot: path.join(root, 'plugins'),
    skillInstallRoot: path.join(root, 'skills'),
    allowedFileRoots: [],
    trustedKeys,
  });
  return { host, root };
}

describe('market content default chain', () => {
  it('26/26：默认打包 + signature.ts 验签 + host.install 登记', async () => {
    const assets = collectAssets(ASSET_ROOT);
    expect(assets).toHaveLength(26);

    const outRoot = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-all-'));
    const packed = assets.map((assetDir, index) => {
      const outDir = path.join(outRoot, `${index}-${path.basename(assetDir)}`);
      pack(assetDir, outDir);
      return outDir;
    });

    const publicPem = readFileSync(path.join(KEY_DIR, 'ed25519.pub'), 'utf8');
    const trustedKeys = { [KEY_ID]: publicPem };

    // 每一份产物都先按 signature.ts 的规范化实现单独验签，再走安装
    for (const dir of packed) {
      const signature = await readSignature(dir);
      expect(signature.keyId).toBe(KEY_ID);
      expect(verifyPackageSignature(signature, trustedKeys)).toBe(true);
    }

    const { host } = makeHost(trustedKeys);
    const failures: string[] = [];
    for (const dir of packed) {
      try {
        const result = await host.install(dir);
        expect(result.alreadyInstalled).toBe(false);
      } catch (error: unknown) {
        failures.push(`${path.basename(dir)}: ${(error as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
    expect(await host.list()).toHaveLength(26);
  });

  it('manifest.summary 写成裸字符串 → 安装拒绝且错误可读', async () => {
    const asset = collectAssets(path.join(ASSET_ROOT, 'official-doc')).find((dir) =>
      dir.endsWith('pc.skill.official-doc.draft'),
    );
    expect(asset).toBeDefined();
    const outRoot = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-bad-'));
    pack(asset as string, outRoot);
    const manifestFile = path.join(outRoot, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
    manifest['summary'] = '裸字符串不是双语对象';
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const publicPem = readFileSync(path.join(KEY_DIR, 'ed25519.pub'), 'utf8');
    const { host } = makeHost({ [KEY_ID]: publicPem });
    await expect(host.install(outRoot)).rejects.toThrow(/summary/u);
  });

  it('manifest.classification=internal → 安装拒绝且错误可读', async () => {
    const asset = collectAssets(path.join(ASSET_ROOT, 'official-doc')).find((dir) =>
      dir.endsWith('pc.skill.official-doc.review'),
    );
    expect(asset).toBeDefined();
    const outRoot = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-bad-class-'));
    pack(asset as string, outRoot);
    const manifestFile = path.join(outRoot, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
    manifest['classification'] = 'internal';
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const publicPem = readFileSync(path.join(KEY_DIR, 'ed25519.pub'), 'utf8');
    const { host } = makeHost({ [KEY_ID]: publicPem });
    await expect(host.install(outRoot)).rejects.toThrow(/classification/u);
  });
});
