#!/usr/bin/env node
/**
 * 本地 mock 更新源（spec/29 §11.13 / spec/30 五件套）。
 *
 * 职责：
 * - 读取 fixtures/mock/updater/<profile>，按夹具包**实时计算** sha256/size（不写死）；
 * - 用测试私钥对规范化清单签名（测试密钥，绝不进生产信任链）；
 * - 提供 ETag/If-None-Match、Accept-Ranges/Range(206)、慢速与中断故障；
 * - 健康检查与控制面：/__mock/health、/__mock/control/fault、/__mock/control/reset、/__mock/state。
 *
 * 用法：node scripts/mock-update-server.mjs --profile=stable-normal --port=4319
 * 作者：Sam（@sam）
 */
import { createHash, sign } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, '..', 'fixtures', 'mock', 'updater');
const KEY_ID = 'test-2026-a';

/** 与 apps/desktop/src/main/services/updater/manifest.ts 的 canonicalJson 保持同一规则 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function loadProfile(root, profileId) {
  const dir = join(root, profileId);
  if (!existsSync(dir)) throw new Error(`profile 不存在：${profileId}`);
  const template = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const timing = existsSync(join(dir, 'timing.json'))
    ? JSON.parse(readFileSync(join(dir, 'timing.json'), 'utf8'))
    : { manifestDelayMs: 0, artifactDelayMs: 0, chunkSizeBytes: 1024, chunkDelayMs: 0 };
  const faults = {};
  const faultsDir = join(dir, 'faults');
  if (existsSync(faultsDir)) {
    for (const name of readdirSync(faultsDir)) {
      if (!name.endsWith('.json')) continue;
      Object.assign(faults, JSON.parse(readFileSync(join(faultsDir, name), 'utf8')));
    }
  }
  const packagePath = join(dir, 'packages', template.artifactName);
  const bytes = readFileSync(packagePath);
  return { dir, template, timing, faults, bytes, sha256: sha256(bytes), size: bytes.length };
}

function buildManifest(profile, privateKey) {
  const { template, sha256: digest, size } = profile;
  const payload = {
    schemaVersion: 1,
    sequence: template.sequence,
    keyId: KEY_ID,
    channel: template.channel,
    platform: template.platform,
    arch: template.arch,
    version: template.version,
    build: template.build,
    sha256: digest,
    size,
    minimumVersion: template.minimumVersion,
    rollout: template.rollout,
    notes: template.notes,
    artifactName: template.artifactName,
    ...(template.rollback === undefined ? {} : { rollback: template.rollback }),
  };
  let signature = sign(null, Buffer.from(canonicalJson(payload), 'utf8'), privateKey).toString(
    'base64',
  );
  if (profile.faults.signatureTamper === true) {
    // 改一个字节：保持 base64 形态，但验签必然失败
    const index = 10;
    const replacement = signature[index] === 'A' ? 'B' : 'A';
    signature = `${signature.slice(0, index)}${replacement}${signature.slice(index + 1)}`;
  }
  const manifest = { ...payload, signature };
  const body = `${JSON.stringify(manifest, null, 2)}\n`;
  return { manifest, body, etag: `"${sha256(Buffer.from(body))}"` };
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function streamArtifact({ res, bytes, start, chunkSize, chunkDelayMs, disconnectAtBytes }) {
  const end = bytes.length - 1;
  res.writeHead(start > 0 ? 206 : 200, {
    'Content-Type': 'application/zip',
    'Content-Length': String(bytes.length - start),
    'Accept-Ranges': 'bytes',
    ...(start > 0 ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}),
  });
  let offset = start;
  let writtenSinceStart = 0;
  const pump = async () => {
    while (offset < bytes.length) {
      if (res.destroyed) return;
      const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
      offset += chunk.length;
      writtenSinceStart += chunk.length;
      const canContinue = res.write(chunk);
      if (disconnectAtBytes > 0 && writtenSinceStart >= disconnectAtBytes) {
        // 先让已写入字节刷出，再断开，模拟真实"下载到一半断线"
        res.write('', () => res.destroy());
        return;
      }
      if (chunkDelayMs > 0) await sleep(chunkDelayMs);
      if (!canContinue) await new Promise((resolveDrain) => res.once('drain', resolveDrain));
    }
    res.end();
  };
  void pump();
}

/**
 * 启动 mock 源。返回 { url, port, close() }，测试可直接在进程内启动。
 */
export async function startMockUpdateServer(options = {}) {
  const root = options.root ?? DEFAULT_ROOT;
  const profileId = options.profile ?? 'stable-normal';
  const port = options.port ?? 0;
  const profile = loadProfile(root, profileId);
  const privateKey = readFileSync(
    options.keyPath ?? join(root, 'keys', 'test-ed25519.pem'),
    'utf8',
  );
  const dynamicFaults = {};
  let disconnectUsed = false;
  let requestCount = 0;

  const server = createServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const faults = { ...profile.faults, ...dynamicFaults };

    if (path === '/__mock/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, profile: profileId, channel: profile.template.channel }));
      return;
    }
    if (path === '/__mock/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ profile: profileId, requestCount, faults }));
      return;
    }
    if (path === '/__mock/control/reset' && req.method === 'POST') {
      for (const key of Object.keys(dynamicFaults)) delete dynamicFaults[key];
      disconnectUsed = false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === '/__mock/control/fault' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          Object.assign(dynamicFaults, JSON.parse(body === '' ? '{}' : body));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, faults: dynamicFaults }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid-json' }));
        }
      });
      return;
    }

    const channel = profile.template.channel;
    const manifestPath = `/${channel}/manifest.json`;
    const artifactPath = `/${channel}/${profile.template.artifactName}`;

    if (path === manifestPath) {
      if (faults.notFound === true) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not-found', status: 404, profile: profileId }));
        return;
      }
      if (faults.serverError === true) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'server-error', status: 500, profile: profileId }));
        return;
      }
      setTimeout(() => {
        const built = buildManifest(profile, privateKey);
        const ifNoneMatch = req.headers['if-none-match'];
        if (ifNoneMatch === built.etag) {
          res.writeHead(304, { ETag: built.etag });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          ETag: built.etag,
          'Cache-Control': 'no-cache',
        });
        res.end(built.body);
      }, profile.timing.manifestDelayMs ?? 0);
      return;
    }

    if (path === artifactPath) {
      const range = req.headers.range;
      let start = 0;
      if (typeof range === 'string') {
        const match = /^bytes=([0-9]+)-$/.exec(range);
        if (match !== null) start = Number(match[1]);
      }
      if (start >= profile.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${profile.size}` });
        res.end();
        return;
      }
      setTimeout(() => {
        const disconnectAtBytes =
          faults.disconnectAtBytes !== undefined && (faults.oneShot !== true || !disconnectUsed)
            ? Number(faults.disconnectAtBytes)
            : 0;
        if (disconnectAtBytes > 0) disconnectUsed = true;
        streamArtifact({
          res,
          bytes: profile.bytes,
          start,
          chunkSize: profile.timing.chunkSizeBytes ?? 1024,
          chunkDelayMs: profile.timing.chunkDelayMs ?? 0,
          disconnectAtBytes,
        });
      }, profile.timing.artifactDelayMs ?? 0);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unknown-path', status: 404, profile: profileId }));
  });

  await new Promise((resolveListen) => server.listen(port, '127.0.0.1', resolveListen));
  const address = server.address();
  const actualPort = typeof address === 'object' && address !== null ? address.port : port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    root,
    profile: profileId,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const args = process.argv.slice(2);
  const profile =
    args.find((arg) => arg.startsWith('--profile='))?.slice('--profile='.length) ?? 'stable-normal';
  const port = Number(
    args.find((arg) => arg.startsWith('--port='))?.slice('--port='.length) ?? 4319,
  );
  const handle = await startMockUpdateServer({ profile, port });
  process.stdout.write(`mock updater ready: ${handle.url} profile=${profile}\n`);
  process.on('SIGTERM', () => {
    void handle.close().then(() => process.exit(0));
  });
}
