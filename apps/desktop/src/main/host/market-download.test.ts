/**
 * market.download 真链路验收（spec/57 §6）。
 *
 * 真实链路：本地 HTTP 目录 → 流式下载落盘 → sha256 比对 → 解包 →
 * ExtensionHost 验签 → 原子替换；失败路径不触碰现有安装。
 *
 * 作者：Sam（@sam）
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ExtensionHost,
  buildSignaturePayload,
  computeContentIntegrity,
  computeManifestHash,
  computePackageDigest,
  type AuditEvent,
  type SignatureFile,
} from '@aster/extension-host';
import { createMarketHost } from './market-host.js';

const WORKER_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../packages/extension-host/src/sandbox-worker.cjs',
);
const PACKAGE_ID = 'pc.plugin.download';
const KEY_ID = 'download-key';
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const SIGNED_AT = '2026-11-04T00:00:00Z';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();

interface Fixture {
  readonly root: string;
  readonly host: ExtensionHost;
  readonly server: Server;
  readonly gatewayBaseUrl: string;
  readonly downloadRoot: string;
  readonly auditEvents: AuditEvent[];
  readonly setArtifact: (bytes: Buffer) => void;
  /** 下发字节与声明摘要分离：用于构造"包体被换、声明未变" */
  readonly serveBytesWithDeclaredSha: (bytes: Buffer, declaredSha: string) => void;
  readonly setArtifactUrl: (url: string) => void;
}

const fixtures: Fixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
    await fixture.host.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

async function writePluginPackage(dir: string, version: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'main.js'),
    `module.exports = async () => ({ version: '${version}' });\n`,
  );
  const hash = await computeContentIntegrity(dir);
  await writeFile(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      packageId: PACKAGE_ID,
      name: 'Download Probe',
      version,
      publisher: 'PowerCollab',
      summary: `下载链路验收 ${version}`,
      entry: 'main.js',
      commands: [
        { id: 'verify', title: 'verify', inputSchema: { type: 'object', properties: {} } },
      ],
      integrity: { algorithm: 'sha256', hash },
    }),
  );
  const digest = await computePackageDigest(dir);
  const manifestHash = await computeManifestHash(dir);
  const payload = {
    schemaVersion: 1 as const,
    algorithm: 'ed25519' as const,
    keyId: KEY_ID,
    digest,
    manifestHash,
    signedAt: SIGNED_AT,
  };
  const signatureFile: SignatureFile = {
    ...payload,
    signature: sign(
      null,
      Buffer.from(buildSignaturePayload(payload), 'utf8'),
      PRIVATE_PEM,
    ).toString('base64'),
  };
  await writeFile(path.join(dir, 'signature.json'), JSON.stringify(signatureFile));
}

/** 包体 = JSON + base64 文件表；测试与生产走同一个 unpackBundle */
async function bundleOf(dir: string): Promise<Buffer> {
  const files: Record<string, string> = {};
  for (const name of ['manifest.json', 'main.js', 'signature.json']) {
    files[name] = (await readFile(path.join(dir, name))).toString('base64');
  }
  return Buffer.from(JSON.stringify({ schemaVersion: 1, files }));
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function setup(): Promise<Fixture> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'aster-market-download-')));
  const auditEvents: AuditEvent[] = [];
  const host = new ExtensionHost({
    installRoot: path.join(root, 'plugins'),
    allowedFileRoots: [root],
    trustedKeys: { [KEY_ID]: PUBLIC_PEM },
    sandboxWorkerPath: WORKER_PATH,
    dataDirRoot: path.join(root, 'plugin-data'),
    invokeTimeoutMs: 1_200,
    auditSink: (event) => {
      auditEvents.push(event);
    },
  });

  const state: { bytes: Buffer; sha256: string; url: string | null } = {
    bytes: Buffer.from(''),
    sha256: '',
    url: null,
  };

  const server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (request.method === 'GET' && url === '/market/plugins') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          items: [
            {
              id: PACKAGE_ID,
              name: 'Download Probe',
              version: '2.0.0',
              summary: '下载链路验收',
              kind: 'plugin',
              artifact: { url: state.url ?? '/packages/pkg.astpack', sha256: state.sha256 },
            },
          ],
        }),
      );
      return;
    }
    if (request.method === 'GET' && url === '/market/skills') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ items: [] }));
      return;
    }
    if (request.method === 'GET' && url === '/packages/pkg.astpack') {
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(state.bytes.byteLength),
      });
      response.end(state.bytes);
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const gatewayBaseUrl = `http://127.0.0.1:${port}`;

  const fixture: Fixture = {
    root,
    host,
    server,
    gatewayBaseUrl,
    downloadRoot: path.join(root, 'downloads'),
    auditEvents,
    setArtifact: (bytes) => {
      state.bytes = bytes;
      state.sha256 = sha256Of(bytes);
      state.url = null;
    },
    serveBytesWithDeclaredSha: (bytes, declaredSha) => {
      state.bytes = bytes;
      state.sha256 = declaredSha;
    },
    setArtifactUrl: (url) => {
      state.url = url;
    },
  };
  fixtures.push(fixture);
  return fixture;
}

function marketFor(fixture: Fixture) {
  return createMarketHost({
    gatewayBaseUrl: fixture.gatewayBaseUrl,
    tokenProvider: () => 'test-token',
    extensionHost: fixture.host,
    catalogSourceDir: path.join(fixture.root, 'unused-catalog'),
    timeoutMs: 3_000,
    downloadRoot: fixture.downloadRoot,
  });
}

describe('market.download 真实下载安装', () => {
  it('本地 HTTP 目录 → 流式下载 → sha256 校验 → 验签安装并替换旧版本', async () => {
    const fixture = await setup();
    const v1 = path.join(fixture.root, 'source-1.0.0');
    const v2 = path.join(fixture.root, 'source-2.0.0');
    await writePluginPackage(v1, '1.0.0');
    await writePluginPackage(v2, '2.0.0');
    await fixture.host.install(v1);

    const configPath = path.join(
      fixture.root,
      'plugin-data',
      PACKAGE_ID,
      '1.0.0',
      'work',
      'config.json',
    );
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, '{"user":true}');

    const bundle = await bundleOf(v2);
    fixture.setArtifact(bundle);

    const result = await marketFor(fixture).download(
      { traceId: TRACE_ID, packageId: PACKAGE_ID },
      new AbortController().signal,
    );
    expect(result.version).toBe('2.0.0');
    expect(result.bytes).toBe(bundle.byteLength);
    expect(result.artifactSha256).toBe(sha256Of(bundle));
    expect(result.digest).toMatch(/[0-9a-f]{64}/u);
    expect(result.keyId).toBe(KEY_ID);
    expect(result.alreadyInstalled).toBe(false);

    // 原子替换：旧版本目录消失、新版本可执行入口就位
    await expect(stat(path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0'))).rejects.toThrow();
    await expect(
      readFile(path.join(fixture.root, 'plugins', PACKAGE_ID, '2.0.0', 'main.js'), 'utf8'),
    ).resolves.toContain("'2.0.0'");
    // 用户配置保留
    await expect(readFile(configPath, 'utf8')).resolves.toBe('{"user":true}');
    expect(
      fixture.auditEvents.some(
        (event) => event.action === 'market.update' && event.result === 'allow',
      ),
    ).toBe(true);
    // 临时下载目录必须清干净
    await expect(readdir(fixture.downloadRoot)).resolves.toEqual([]);
  });

  it('篡改包体：sha256 不符即拒绝，旧版本逐字节不变', async () => {
    const fixture = await setup();
    const v1 = path.join(fixture.root, 'source-1.0.0');
    const v2 = path.join(fixture.root, 'source-2.0.0');
    await writePluginPackage(v1, '1.0.0');
    await writePluginPackage(v2, '2.0.0');
    await fixture.host.install(v1);

    const oldManifest = await readFile(
      path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0', 'manifest.json'),
    );
    const oldEntry = await readFile(
      path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0', 'main.js'),
    );
    const oldSignature = await readFile(
      path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0', 'signature.json'),
    );
    const oldInstalled = await readFile(path.join(fixture.root, 'plugins', 'installed.json'));

    // 目录声明的 sha256 指向原始包体，服务端实际下发的却是被篡改字节
    const genuine = await bundleOf(v2);
    const tampered = Buffer.from(genuine);
    tampered[tampered.byteLength - 1] = tampered[tampered.byteLength - 1] === 0x31 ? 0x32 : 0x31;
    fixture.serveBytesWithDeclaredSha(tampered, sha256Of(genuine));

    await expect(
      marketFor(fixture).download(
        { traceId: TRACE_ID, packageId: PACKAGE_ID },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'ASTER-MKT-INTEGRITY-MISMATCH' });

    // 校验失败发生在验签/安装之前：旧版本与记账逐字节不变，无新版本目录
    expect(
      await readFile(path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0', 'manifest.json')),
    ).toEqual(oldManifest);
    expect(
      await readFile(path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0', 'main.js')),
    ).toEqual(oldEntry);
    expect(
      await readFile(path.join(fixture.root, 'plugins', PACKAGE_ID, '1.0.0', 'signature.json')),
    ).toEqual(oldSignature);
    expect(await readFile(path.join(fixture.root, 'plugins', 'installed.json'))).toEqual(
      oldInstalled,
    );
    await expect(stat(path.join(fixture.root, 'plugins', PACKAGE_ID, '2.0.0'))).rejects.toThrow();
    await expect(readdir(fixture.downloadRoot)).resolves.toEqual([]);
  });

  it('下载地址跨域：拒绝本次下载，现有安装不变', async () => {
    const fixture = await setup();
    const v1 = path.join(fixture.root, 'source-1.0.0');
    await writePluginPackage(v1, '1.0.0');
    await fixture.host.install(v1);
    fixture.setArtifact(await bundleOf(v1));
    fixture.setArtifactUrl('http://evil.example/pkg.astpack');

    await expect(
      marketFor(fixture).download(
        { traceId: TRACE_ID, packageId: PACKAGE_ID },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'ASTER-MKT-INSTALL-FAILED' });
    expect((await fixture.host.list()).map((item) => item.version)).toEqual(['1.0.0']);
  });
});
