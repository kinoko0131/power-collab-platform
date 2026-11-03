/**
 * 文件入参链路回归（P0b 修复）：
 * 1) >512B 文件插件能读到全文，且 sha256 与原文一致；
 * 2) 新 invoke 读旧 relPath / 绝对路径一律 FILE-NOT-GRANTED；
 * 3) 50MB+1 在快照阶段按字节拒绝（FILE-REJECTED）；
 * 4) market.file.read 审计 ok/deny 各落一条，details 含 op/bytes/reason。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type AuditEvent, EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');
const PACKAGE_ID = 'pc.plugin.file-input';

const PLUGIN_SOURCE = `
const { createHash } = require('node:crypto');
module.exports = async function (ctx) {
  const file = ctx.input.file;
  switch (ctx.commandId) {
    case 'read-full': {
      const content = await ctx.fs.readFile(file.relPath);
      const viaProxy = await require('fs').promises.readFile(file.relPath);
      return {
        keys: Object.keys(file).sort(),
        relPath: file.relPath,
        text: content.toString('utf8'),
        bytes: content.byteLength,
        sha256: createHash('sha256').update(content).digest('hex'),
        proxyBytes: viaProxy.byteLength,
        hasAbsolutePath: 'path' in file || 'absolutePath' in file,
        hasPreview: 'preview' in file,
      };
    }
    case 'read-chunk': {
      const chunk = await ctx.fs.read(file.relPath, {
        offset: Number(ctx.input.offset),
        length: Number(ctx.input.length),
      });
      return { text: chunk.toString('utf8'), bytes: chunk.byteLength };
    }
    case 'read-old': {
      const content = await ctx.fs.read(ctx.input.oldRel);
      return { bytes: content.byteLength };
    }
    case 'read-absolute': {
      const content = await ctx.fs.readFile(ctx.input.absolutePath);
      return { bytes: content.byteLength };
    }
    default:
      return { ok: true };
  }
};
`;

const MANIFEST = {
  schemaVersion: 1,
  packageId: PACKAGE_ID,
  name: 'File Input Probe',
  version: '1.0.0',
  publisher: 'PowerCollab',
  summary: '回归专用：文件入参链路',
  entry: 'main.js',
  commands: ['read-full', 'read-chunk', 'read-old', 'read-absolute', 'noop'].map((id) => ({
    id,
    title: id,
    inputSchema: { type: 'object', properties: {}, required: [] },
  })),
};

let root = '';
let host: ExtensionHost;
let allowedRoot = '';
const auditEvents: AuditEvent[] = [];

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pc-file-input-test-'));
  const installRoot = path.join(root, 'plugins');
  const versionDir = path.join(installRoot, PACKAGE_ID, '1.0.0');
  await mkdir(versionDir, { recursive: true });
  await writeFile(path.join(versionDir, 'main.js'), PLUGIN_SOURCE);
  await writeFile(
    path.join(installRoot, 'installed.json'),
    JSON.stringify({
      schemaVersion: 1,
      installed: [
        {
          packageId: MANIFEST.packageId,
          version: MANIFEST.version,
          installedAt: new Date(0).toISOString(),
          digest: 'sha256:test',
          keyId: 'test',
          manifest: MANIFEST,
        },
      ],
    }),
  );
  allowedRoot = path.join(root, 'files');
  await mkdir(allowedRoot, { recursive: true });
  host = new ExtensionHost({
    installRoot,
    allowedFileRoots: [allowedRoot],
    trustedKeys: {},
    sandboxWorkerPath: WORKER_PATH,
    dataDirRoot: path.join(root, 'plugin-data'),
    auditSink: (event) => {
      auditEvents.push(event);
    },
  });
});

beforeEach(() => {
  auditEvents.length = 0;
});

afterAll(async () => {
  await host?.dispose();
  if (root !== '') await rm(root, { recursive: true, force: true });
});

describe('文件入参链路（>512B 全文）', () => {
  it('① 2000B 文件经 ctx.fs.readFile 读到全文，sha256 与原文一致且 input 不含绝对路径/preview', async () => {
    const text = 'A'.repeat(1999) + '\n';
    const filePath = path.join(allowedRoot, 'large-input.txt');
    await writeFile(filePath, text, 'utf8');
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'read-full',
      files: { file: filePath },
    });
    const probe = result.result as {
      keys: string[];
      relPath: string;
      text: string;
      bytes: number;
      sha256: string;
      proxyBytes: number;
      hasAbsolutePath: boolean;
      hasPreview: boolean;
    };
    expect(probe.bytes).toBe(2000);
    expect(probe.text).toBe(text);
    expect(probe.sha256).toBe(createHash('sha256').update(text).digest('hex'));
    // fs 代理同样按 relPath 命中本次授权
    expect(probe.proxyBytes).toBe(2000);
    // 插件侧只看到逻辑路径与摘要（spec/47 §3.4.6 FileInput）
    expect(probe.keys).toEqual(['mime', 'name', 'relPath', 'sha256', 'size']);
    expect(probe.hasAbsolutePath).toBe(false);
    expect(probe.hasPreview).toBe(false);
    expect(probe.relPath.startsWith(`inputs/${result.invokeId}/file/`)).toBe(true);
    expect(result.snapshot).toEqual({
      relPath: probe.relPath,
      bytes: 2000,
      sha256: probe.sha256,
    });
    // invoke 结束即删除 inputs/<invokeId>
    await expect(
      rm(path.join(root, 'plugin-data', PACKAGE_ID, '1.0.0', 'inputs', result.invokeId), {
        recursive: true,
      }),
    ).rejects.toThrow();
  });

  it('① 分片读取按 offset/length 返回指定窗口', async () => {
    const text = '0123456789'.repeat(100);
    const filePath = path.join(allowedRoot, 'chunk.txt');
    await writeFile(filePath, text, 'utf8');
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'read-chunk',
      files: { file: filePath },
      params: { offset: 500, length: 100 },
    });
    expect(result.result).toEqual({ text: text.slice(500, 600), bytes: 100 });
  });

  it('② 新 invoke 读旧 relPath 被拒（ASTER-MKT-FILE-NOT-GRANTED）且 deny 审计落库', async () => {
    const filePath = path.join(allowedRoot, 'old.txt');
    await writeFile(filePath, 'old-content', 'utf8');
    const first = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'read-full',
      files: { file: filePath },
    });
    const oldRelPath = (first.result as { relPath: string }).relPath;
    auditEvents.length = 0;

    let failure: unknown;
    try {
      await host.invoke({
        packageId: PACKAGE_ID,
        commandId: 'read-old',
        params: { oldRel: oldRelPath },
      });
    } catch (error: unknown) {
      failure = error;
    }
    expect((failure as { code?: string }).code).toBe(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED);
    const denyRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'deny',
    );
    expect(denyRows).toHaveLength(1);
    expect(denyRows[0]?.details).toMatchObject({
      op: 'read',
      bytes: 0,
      reason: 'fileNotGranted',
    });
  });

  it('② 绝对路径直读（含 /etc/hosts）被拒', async () => {
    let failure: unknown;
    try {
      await host.invoke({
        packageId: PACKAGE_ID,
        commandId: 'read-absolute',
        params: { absolutePath: '/etc/hosts' },
      });
    } catch (error: unknown) {
      failure = error;
    }
    expect((failure as { code?: string }).code).toBe(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED);
  });

  it('③ 50MB+1 字节文件在快照阶段被拒（FILE-REJECTED，reason=tooLarge）', async () => {
    const bigPath = path.join(allowedRoot, 'too-large.bin');
    // 稀疏文件即可满足 size 断言，避免真写 50MB
    const handle = await open(bigPath, 'w');
    await handle.truncate(50 * 1024 * 1024 + 1);
    await handle.close();

    let failure: unknown;
    try {
      await host.invoke({
        packageId: PACKAGE_ID,
        commandId: 'noop',
        files: { file: bigPath },
      });
    } catch (error: unknown) {
      failure = error;
    }
    expect((failure as { code?: string }).code).toBe(EXTENSION_HOST_ERROR.FILE_REJECTED);
    const denyRows = auditEvents.filter(
      (event) => event.action === 'market.file.snapshot' && event.result === 'deny',
    );
    expect(denyRows).toHaveLength(1);
    expect(denyRows[0]?.details).toMatchObject({
      reason: 'tooLarge',
      bytes: 50 * 1024 * 1024 + 1,
    });
  });
});

describe('market.file.read 审计', () => {
  it('④ 一次成功 invoke：snapshot allow 1 条、file.read ok 1 条、invoke ok 1 条', async () => {
    const filePath = path.join(allowedRoot, 'audit.txt');
    await writeFile(filePath, 'audit-content', 'utf8');
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'read-chunk',
      files: { file: filePath },
      params: { offset: 0, length: 13 },
    });
    const counts = auditEvents.reduce<Record<string, number>>((acc, event) => {
      const key = `${event.action}:${event.result}`;
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({
      'market.file.snapshot:allow': 1,
      'market.file.read:ok': 1,
      'market.invoke:ok': 1,
    });
    const readRow = auditEvents.find((event) => event.action === 'market.file.read');
    expect(readRow?.invokeId).toBe(result.invokeId);
    expect(readRow?.details).toMatchObject({
      op: 'read',
      bytes: 13,
      reason: 'ok',
    });
  });
});
