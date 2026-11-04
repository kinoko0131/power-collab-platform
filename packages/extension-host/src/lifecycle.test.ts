/**
 * 市场生命周期回归：卸载真删目录/清启停/审计留痕；更新成功替换版本；更新失败旧版本逐字节不变。
 *
 * 用真实 ExtensionHost + 真实 Ed25519 签名包，不 mock 文件系统与验签链路。
 *
 * 作者：Sam（@sam）
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';
import {
  buildSignaturePayload,
  computeContentIntegrity,
  computeManifestHash,
  computePackageDigest,
  type AuditEvent,
  type SignatureFile,
} from './index.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');
const PACKAGE_ID = 'pc.plugin.lifecycle';
const KEY_ID = 'lifecycle-key';
const SIGNED_AT = '2026-11-04T00:00:00Z';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();

const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(cleanup.map((dir) => rm(dir, { recursive: true, force: true })));
  cleanup.length = 0;
});

async function makeRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  cleanup.push(root);
  return root;
}

/** 生成一个完整签名插件包；tamper=true 时改写入口文件但不改签名（制造完整性/摘要不符） */
async function writePluginPackage(
  dir: string,
  version: string,
  options: { readonly tamper?: boolean } = {},
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'main.js'),
    `module.exports = async () => ({ version: '${version}' });\n`,
  );
  const hash = await computeContentIntegrity(dir);
  const manifest = {
    schemaVersion: 1,
    packageId: PACKAGE_ID,
    name: 'Lifecycle Probe',
    version,
    publisher: 'PowerCollab',
    summary: `生命周期回归 ${version}`,
    entry: 'main.js',
    commands: [{ id: 'verify', title: 'verify', inputSchema: { type: 'object', properties: {} } }],
    integrity: { algorithm: 'sha256', hash },
  };
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  if (options.tamper === true) {
    // 先算签名，再改内容：签名仍有效，但实算 digest/integrity 与声明值不符
    const digest = await computePackageDigest(dir);
    const manifestHash = await computeManifestHash(dir);
    await writeFile(
      path.join(dir, 'signature.json'),
      JSON.stringify(signedFile(digest, manifestHash)),
    );
    await writeFile(
      path.join(dir, 'main.js'),
      'module.exports = async () => ({ tampered: true });\n',
    );
    return;
  }
  const digest = await computePackageDigest(dir);
  const manifestHash = await computeManifestHash(dir);
  await writeFile(
    path.join(dir, 'signature.json'),
    JSON.stringify(signedFile(digest, manifestHash)),
  );
}

function signedFile(digest: string, manifestHash: string): SignatureFile {
  const payload = {
    schemaVersion: 1 as const,
    algorithm: 'ed25519' as const,
    keyId: KEY_ID,
    digest,
    manifestHash,
    signedAt: SIGNED_AT,
  };
  return {
    schemaVersion: 1,
    algorithm: 'ed25519',
    keyId: KEY_ID,
    digest,
    manifestHash,
    signedAt: SIGNED_AT,
    signature: sign(
      null,
      Buffer.from(buildSignaturePayload(payload), 'utf8'),
      PRIVATE_PEM,
    ).toString('base64'),
  };
}

async function makeHost(root: string, events: AuditEvent[]): Promise<ExtensionHost> {
  return new ExtensionHost({
    installRoot: path.join(root, 'plugins'),
    allowedFileRoots: [root],
    trustedKeys: { [KEY_ID]: PUBLIC_PEM },
    sandboxWorkerPath: WORKER_PATH,
    dataDirRoot: path.join(root, 'plugin-data'),
    invokeTimeoutMs: 1_200,
    auditSink: (event) => {
      events.push(event);
    },
  });
}

describe('ExtensionHost 市场生命周期', () => {
  it('卸载删包目录与数据目录、清启停状态并写审计', async () => {
    const root = await makeRoot('pc-lifecycle-uninstall-');
    const events: AuditEvent[] = [];
    const host = await makeHost(root, events);
    const source = path.join(root, 'source-1.0.0');
    await writePluginPackage(source, '1.0.0');
    const installed = await host.install(source);
    expect(installed.version).toBe('1.0.0');

    const versionDir = path.join(root, 'plugins', PACKAGE_ID, '1.0.0');
    await expect(stat(versionDir)).resolves.toBeTruthy();
    // 制造一条文件快照：卸载后整个数据目录必须消失
    const snapshotDir = path.join(root, 'plugin-data', PACKAGE_ID, '1.0.0', 'inputs', 'run-1');
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(path.join(snapshotDir, 'file'), 'sample');

    await host.setEnabled(PACKAGE_ID, false);
    await expect(host.invoke({ packageId: PACKAGE_ID, commandId: 'verify' })).rejects.toMatchObject(
      {
        code: EXTENSION_HOST_ERROR.DISABLED,
      },
    );

    const result = await host.uninstall(PACKAGE_ID);
    expect(result.removedVersions).toEqual(['1.0.0']);
    expect(result.dataDirRemoved).toBe(true);
    await expect(stat(versionDir)).rejects.toThrow();
    await expect(stat(path.join(root, 'plugin-data', PACKAGE_ID))).rejects.toThrow();
    // 启停状态被清除：重新安装后默认启用
    await host.install(source);
    await expect(host.isEnabled(PACKAGE_ID)).resolves.toBe(true);

    const uninstallEvent = events.find((event) => event.action === 'market.uninstall');
    expect(uninstallEvent).toMatchObject({ result: 'allow', packageId: PACKAGE_ID });
    expect(uninstallEvent?.details).toMatchObject({
      removedVersions: ['1.0.0'],
      dataDirRemoved: true,
    });
    expect(
      events.some(
        (event) =>
          event.action === 'market.setEnabled' &&
          event.result === 'allow' &&
          event.details?.['enabled'] === false,
      ),
    ).toBe(true);
  });

  it('更新成功替换版本目录并保留用户数据目录', async () => {
    const root = await makeRoot('pc-lifecycle-update-');
    const events: AuditEvent[] = [];
    const host = await makeHost(root, events);
    const v1 = path.join(root, 'source-1.0.0');
    const v2 = path.join(root, 'source-1.1.0');
    await writePluginPackage(v1, '1.0.0');
    await writePluginPackage(v2, '1.1.0');
    await host.install(v1);

    const configPath = path.join(root, 'plugin-data', PACKAGE_ID, '1.0.0', 'work', 'config.json');
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, '{"user":true}');

    const result = await host.update(PACKAGE_ID, v2);
    expect(result).toMatchObject({ fromVersion: '1.0.0', toVersion: '1.1.0', updated: true });
    await expect(stat(path.join(root, 'plugins', PACKAGE_ID, '1.0.0'))).rejects.toThrow();
    await expect(
      readFile(path.join(root, 'plugins', PACKAGE_ID, '1.1.0', 'main.js'), 'utf8'),
    ).resolves.toContain("'1.1.0'");
    // 用户配置不随更新迁移，原样留在数据目录
    await expect(readFile(configPath, 'utf8')).resolves.toBe('{"user":true}');
    expect(
      events.some((event) => event.action === 'market.update' && event.result === 'allow'),
    ).toBe(true);
  });

  it('更新失败时旧版本目录与记账逐字节不变', async () => {
    const root = await makeRoot('pc-lifecycle-fail-');
    const events: AuditEvent[] = [];
    const host = await makeHost(root, events);
    const v1 = path.join(root, 'source-1.0.0');
    await writePluginPackage(v1, '1.0.0');
    await host.install(v1);

    const oldManifestBytes = await readFile(
      path.join(root, 'plugins', PACKAGE_ID, '1.0.0', 'manifest.json'),
    );
    const oldEntryBytes = await readFile(
      path.join(root, 'plugins', PACKAGE_ID, '1.0.0', 'main.js'),
    );
    const oldSignatureBytes = await readFile(
      path.join(root, 'plugins', PACKAGE_ID, '1.0.0', 'signature.json'),
    );
    const oldInstalledBytes = await readFile(path.join(root, 'plugins', 'installed.json'));

    const tampered = path.join(root, 'source-2.0.0');
    await writePluginPackage(tampered, '2.0.0', { tamper: true });
    await expect(host.update(PACKAGE_ID, tampered)).rejects.toMatchObject({
      code: 'ASTER-MKT-INTEGRITY-MISMATCH',
    });

    // 失败发生在复制之前：旧版本全部文件与 installed.json 字节完全一致
    expect(
      await readFile(path.join(root, 'plugins', PACKAGE_ID, '1.0.0', 'manifest.json')),
    ).toEqual(oldManifestBytes);
    expect(await readFile(path.join(root, 'plugins', PACKAGE_ID, '1.0.0', 'main.js'))).toEqual(
      oldEntryBytes,
    );
    expect(
      await readFile(path.join(root, 'plugins', PACKAGE_ID, '1.0.0', 'signature.json')),
    ).toEqual(oldSignatureBytes);
    expect(await readFile(path.join(root, 'plugins', 'installed.json'))).toEqual(oldInstalledBytes);
    await expect(stat(path.join(root, 'plugins', PACKAGE_ID, '2.0.0'))).rejects.toThrow();
    expect(host).toBeDefined();
  });
});
