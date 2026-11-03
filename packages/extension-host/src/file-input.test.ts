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
const { Readable } = require('node:stream');
let abandoned = null;
let abandonedStream = null;
let held = null;
let heldStream = null;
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
    case 'sync-deny': {
      let code = null;
      let message = '';
      try {
        require('fs').readFileSync('/etc/hosts');
      } catch (error) {
        code = error.code ?? null;
        message = error.message;
      }
      return { code, message };
    }
    case 'stream-full': {
      const stream = require('fs').createReadStream(file.relPath);
      const chunks = [];
      await new Promise((resolve, reject) => {
        stream.on('data', (chunk) => chunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', resolve);
      });
      const buffer = Buffer.concat(chunks);
      return {
        bytes: buffer.byteLength,
        chunks: chunks.length,
        sha256: createHash('sha256').update(buffer).digest('hex'),
        realStream: stream instanceof Readable,
        pipeable: typeof stream.pipe === 'function',
      };
    }
    case 'stream-absolute': {
      const stream = require('fs').createReadStream('/etc/hosts');
      let code = null;
      let message = '';
      try {
        await new Promise((resolve, reject) => {
          stream.on('data', () => undefined);
          stream.on('error', reject);
          stream.on('end', resolve);
        });
      } catch (error) {
        code = error.code ?? null;
        message = error.message;
      }
      return { code, message, realStream: stream instanceof Readable };
    }
    case 'stream-abandon': {
      const stream = require('fs').createReadStream(file.relPath);
      abandonedStream = stream;
      abandoned = null;
      stream.on('error', (error) => {
        abandoned = { code: error.code ?? null, message: error.message };
      });
      // 先让本 invoke 返回（main 随即撤销授权），100ms 后才真正开始读取：
      // 后续读取必须报错，不能静默截断
      setTimeout(() => {
        if (abandonedStream !== null) {
          stream.on('data', () => undefined);
          stream.resume();
        }
      }, 100);
      return { started: true, relPath: file.relPath };
    }
    case 'stream-status': {
      return { abandoned };
    }
    case 'stream-no-await': {
      // 不消费、不 await：越权必须让 invoke 失败，而不是返回 ok
      require('fs').createReadStream('/etc/hosts');
      return { ok: true };
    }
    case 'write-no-await': {
      // 不 await 的写调用：必须 reject 生效（unhandled rejection），而不是 ok:true
      require('fs').writeFile('/etc/hosts', 'x');
      return { ok: true };
    }
    case 'exists-out': {
      return {
        outside: require('fs').existsSync('/etc/hosts'),
        inScope: file === undefined ? null : require('fs').existsSync(file.relPath),
      };
    }
    case 'read-callback': {
      // 回调式 fs.readFile(path, cb)：1.5s 内 cb 必须真被调用，且 err-first 语义正确
      let called = 0;
      let errCode = null;
      let bytes = 0;
      let sha256 = null;
      let returned = 'value';
      await new Promise((resolve) => {
        const ret = require('fs').readFile(file.relPath, (error, data) => {
          called += 1;
          if (error !== null && error !== undefined) {
            errCode = error.code ?? 'unknown';
            resolve();
            return;
          }
          bytes = data.byteLength;
          sha256 = createHash('sha256').update(data).digest('hex');
          resolve();
        });
        if (ret === undefined) returned = 'undefined';
        setTimeout(resolve, 1500);
      });
      return { called, errCode, bytes, sha256, returned };
    }
    case 'stream-utf8': {
      // encoding 必须真实生效：'data' 帧应为字符串，且跨 1MB 边界的多字节字符不得截断
      const stream = require('fs').createReadStream(file.relPath, { encoding: 'utf8' });
      const chunks = [];
      const types = [];
      await new Promise((resolve, reject) => {
        stream.on('data', (chunk) => {
          types.push(typeof chunk);
          chunks.push(chunk);
        });
        stream.on('error', reject);
        stream.on('end', resolve);
      });
      const text = chunks.map((chunk) => String(chunk)).join('');
      return {
        types,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: createHash('sha256').update(text).digest('hex'),
      };
    }
    case 'stream-hold': {
      // 保持流存活：本 invoke 返回后 150ms 再开始读，此时 worker 已在跑下一个 invoke
      const stream = require('fs').createReadStream(file.relPath);
      heldStream = stream;
      held = { code: null, message: '', readStarted: false };
      stream.on('error', (error) => {
        held = { code: error.code ?? null, message: error.message, readStarted: true };
      });
      setTimeout(() => {
        if (heldStream === null || stream.destroyed) return;
        held.readStarted = true;
        stream.on('data', () => undefined);
        stream.resume();
      }, 150);
      return { started: true };
    }
    case 'stream-hold-status': {
      return { held };
    }
    case 'sleep-hold': {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { slept: true };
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
  commands: [
    'read-full',
    'read-chunk',
    'read-old',
    'read-absolute',
    'sync-deny',
    'stream-full',
    'stream-absolute',
    'stream-abandon',
    'stream-status',
    'stream-no-await',
    'write-no-await',
    'exists-out',
    'read-callback',
    'stream-utf8',
    'stream-hold',
    'stream-hold-status',
    'sleep-hold',
    'noop',
  ].map((id) => ({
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

/** 确定性字节序列：用于 ≥1MB 分帧读写校验 */
function makePayload(size: number): Buffer {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index += 1) buffer[index] = (index * 31 + 7) % 251;
  return buffer;
}

describe('代理面与审计面一致性（同步 API / 流式读取）', () => {
  it('① readFileSync 越权 → 明确错误 + deny 审计（op=readFileSync, reason=syncApiUnsupported）', async () => {
    const result = await host.invoke({ packageId: PACKAGE_ID, commandId: 'sync-deny' });
    const probe = result.result as { code: string | null; message: string };
    // 不允许"方法不存在"的无声拒绝：必须是可识别错误码
    expect(probe.code).toBe(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED);
    expect(probe.message).toContain('readFileSync');
    const denyRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'deny',
    );
    expect(denyRows).toHaveLength(1);
    expect(denyRows[0]?.invokeId).toBe(result.invokeId);
    expect(denyRows[0]?.details).toMatchObject({
      op: 'readFileSync',
      bytes: 0,
      reason: 'syncApiUnsupported',
    });
  });

  it('② createReadStream 授权内读 ≥1MB：按 1MB 分帧，拼回内容 sha256 与原文一致', async () => {
    const payload = makePayload(1536 * 1024);
    const filePath = path.join(allowedRoot, 'stream-big.bin');
    await writeFile(filePath, payload);
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'stream-full',
      files: { file: filePath },
    });
    const probe = result.result as {
      bytes: number;
      chunks: number;
      sha256: string;
      realStream: boolean;
      pipeable: boolean;
    };
    expect(probe.bytes).toBe(payload.byteLength);
    expect(probe.sha256).toBe(createHash('sha256').update(payload).digest('hex'));
    // 1MB + 512KB 两帧：证明流按 ≤1MB 分帧而不是一次性整读
    expect(probe.chunks).toBe(2);
    // 返回的必须是真 Readable，不是"看起来成功"的占位对象
    expect(probe.realStream).toBe(true);
    expect(probe.pipeable).toBe(true);
    const okRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'ok',
    );
    expect(okRows).toHaveLength(2);
    expect(okRows[0]?.details).toMatchObject({
      op: 'createReadStream',
      bytes: 1024 * 1024,
      reason: 'ok',
    });
    expect(okRows[1]?.details).toMatchObject({
      op: 'createReadStream',
      bytes: 512 * 1024,
      reason: 'ok',
    });
  });

  it('③ createReadStream 越权 → error 事件 + deny 审计', async () => {
    const result = await host.invoke({ packageId: PACKAGE_ID, commandId: 'stream-absolute' });
    const probe = result.result as { code: string | null; message: string; realStream: boolean };
    expect(probe.realStream).toBe(true);
    expect(probe.code).toBe(EXTENSION_HOST_ERROR.FILE_NOT_GRANTED);
    const denyRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'deny',
    );
    expect(denyRows).toHaveLength(1);
    expect(denyRows[0]?.details).toMatchObject({
      op: 'createReadStream',
      bytes: 0,
      reason: 'fileNotGranted',
    });
  });

  it('④ 流跨 invoke 存活：invoke 结束后再读 → error 结束（deny 审计 reason=invokeRevoked）', async () => {
    const filePath = path.join(allowedRoot, 'abandon.bin');
    // 必须 >1MB：创建的即时预读会取走第 1 帧，撤销后再读才会命中 broker 拒绝
    await writeFile(filePath, makePayload(2 * 1024 * 1024));
    const first = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'stream-abandon',
      files: { file: filePath },
    });
    expect((first.result as { started: boolean }).started).toBe(true);

    // invoke 返回即撤销授权；此时流的下一次读取必须失败
    let abandoned: { code: string | null; message: string } | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = await host.invoke({ packageId: PACKAGE_ID, commandId: 'stream-status' });
      const current = (
        probe.result as { abandoned: { code: string | null; message: string } | null }
      ).abandoned;
      if (current !== null) {
        abandoned = current;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(abandoned?.code).toBe(EXTENSION_HOST_ERROR.HOST_START_REJECTED);
    const denyRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'deny',
    );
    expect(
      denyRows.some((event) => {
        const details = event.details as { op?: string; reason?: string } | undefined;
        return details?.op === 'createReadStream' && details.reason === 'invokeRevoked';
      }),
    ).toBe(true);
  });

  it('⑤ existsSync 越界返回 false 且落 deny 审计；授权内命中返回 true 并落 ok 审计', async () => {
    const filePath = path.join(allowedRoot, 'exists.txt');
    await writeFile(filePath, 'exists', 'utf8');
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'exists-out',
      files: { file: filePath },
    });
    expect(result.result).toEqual({ outside: false, inScope: true });
    const rows = auditEvents.filter((event) => event.action === 'market.file.read');
    expect(rows.map((event) => event.result)).toEqual(['deny', 'ok']);
    expect(rows[0]?.details).toMatchObject({
      op: 'existsSync',
      bytes: 0,
      reason: 'fileNotGranted',
    });
    expect(rows[1]?.details).toMatchObject({ op: 'existsSync', bytes: 0, reason: 'ok' });
  });

  it('⑦ 回调式 fs.readFile(path, cb)：cb 在 1.5s 内真被调用，err-first 回填且返回 undefined', async () => {
    const payload = makePayload(700);
    const filePath = path.join(allowedRoot, 'callback.bin');
    await writeFile(filePath, payload);
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'read-callback',
      files: { file: filePath },
    });
    const probe = result.result as {
      called: number;
      errCode: string | null;
      bytes: number;
      sha256: string | null;
      returned: string;
    };
    // 不允许"Promise 成功 + callback 静默不触发"
    expect(probe.called).toBe(1);
    expect(probe.errCode).toBeNull();
    expect(probe.bytes).toBe(payload.byteLength);
    expect(probe.sha256).toBe(createHash('sha256').update(payload).digest('hex'));
    // 回调式调用的返回值为 undefined（与原生 fs 一致）
    expect(probe.returned).toBe('undefined');
    const okRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'ok',
    );
    expect(okRows).toHaveLength(1);
    expect(okRows[0]?.details).toMatchObject({ op: 'readFile', reason: 'ok' });
  });

  it('⑧ createReadStream({encoding:"utf8"})：帧为字符串，跨 1MB 边界的多字节字符不被截断', async () => {
    // 第 1MB 帧末尾正好切开一个三字节汉字（1048575..1048577）
    const prefix = 'a'.repeat(1024 * 1024 - 1);
    const text = prefix + '中文测试'.repeat(80);
    const filePath = path.join(allowedRoot, 'utf8.bin');
    await writeFile(filePath, text, 'utf8');
    const result = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'stream-utf8',
      files: { file: filePath },
    });
    const probe = result.result as { types: string[]; bytes: number; sha256: string };
    // encoding 被忽略时会拿到 Buffer（typeof === 'object'）
    expect(probe.types.every((type) => type === 'string')).toBe(true);
    expect(probe.types.length).toBe(2);
    expect(probe.bytes).toBe(Buffer.byteLength(text, 'utf8'));
    expect(probe.sha256).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });

  it('⑨ 流跨 invoke 的迟到读：reason 必须是 invokeRevoked，不得落 fileNotGranted', async () => {
    await writeFile(path.join(allowedRoot, 'hold.bin'), makePayload(2 * 1024 * 1024));
    const first = await host.invoke({
      packageId: PACKAGE_ID,
      commandId: 'stream-hold',
      files: { file: path.join(allowedRoot, 'hold.bin') },
    });
    expect((first.result as { started: boolean }).started).toBe(true);
    // 新 invoke 占住 worker：旧流 150ms 后的读请求会落在新 invoke 运行期间
    await host.invoke({ packageId: PACKAGE_ID, commandId: 'sleep-hold' });

    let held: { code: string | null; message: string; readStarted: boolean } | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = await host.invoke({ packageId: PACKAGE_ID, commandId: 'stream-hold-status' });
      const current = (
        probe.result as {
          held: { code: string | null; message: string; readStarted: boolean } | null;
        }
      ).held;
      if (current !== null && current.code !== null) {
        held = current;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(held?.code).toBe(EXTENSION_HOST_ERROR.HOST_START_REJECTED);

    const streamDenies = auditEvents.filter((event) => {
      const details = event.details as { op?: string } | undefined;
      return (
        event.action === 'market.file.read' &&
        event.result === 'deny' &&
        details?.op === 'createReadStream'
      );
    });
    // 归因根因：旧实现把迟到请求借给新 invoke，reason 退化成 fileNotGranted
    expect(
      streamDenies.some(
        (event) => (event.details as { reason?: string }).reason === 'invokeRevoked',
      ),
    ).toBe(true);
    expect(
      streamDenies.every(
        (event) => (event.details as { reason?: string }).reason === 'invokeRevoked',
      ),
    ).toBe(true);
    expect(streamDenies.some((event) => event.invokeId === first.invokeId)).toBe(true);
  });

  it('⑥ 未 await 的代理调用不得返回 ok：越权流 / 写操作都以 invoke 失败收场', async () => {
    await expect(
      host.invoke({ packageId: PACKAGE_ID, commandId: 'stream-no-await' }),
    ).rejects.toThrow();
    await expect(
      host.invoke({ packageId: PACKAGE_ID, commandId: 'write-no-await' }),
    ).rejects.toThrow();

    const denyRows = auditEvents.filter(
      (event) => event.action === 'market.file.read' && event.result === 'deny',
    );
    expect(denyRows.map((event) => (event.details as { op?: string }).op)).toEqual([
      'createReadStream',
      'writeFile',
    ]);
  });
});
