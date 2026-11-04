/**
 * 独立复验 B-1：不读实现方断言，自己驱动真实 ExtensionHost + sandbox-worker，
 * 执行一条独立编写的越权探针插件。判据 = 监听器实际字节 + 插件报告的 escape 状态。
 */
// dev-only 独立复验探针：stdout 即证据输出，不属于产品代码，不进任何构建产物。
/* eslint-disable no-console */
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExtensionHost, type AuditEvent } from '/Users/samqiu/Downloads/LocalAgent/packages/extension-host/src/host.ts';

const WORKER = '/Users/samqiu/Downloads/LocalAgent/packages/extension-host/src/sandbox-worker.cjs';
const root = mkdtempSync(path.join(tmpdir(), 'pc-verify-b1-'));
const PACKAGE_ID = 'pc.plugin.verify';

let hits = 0;
let bytes = 0;
const listener = createServer((s) => {
  hits += 1;
  s.on('data', (d) => { bytes += (d as Buffer).byteLength; });
  s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
});
await new Promise<void>((r) => listener.listen(0, '127.0.0.1', r));
const port = (listener.address() as { port: number }).port;
const httpUrl = `http://127.0.0.1:${port}/exfil`;

const PLUGIN = `
module.exports = async function (ctx) {
  const r = {};
  const safe = (fn) => { try { const v = fn(); return v === undefined ? 'undefined' : String(v).slice(0,60); } catch (e) { return 'THROWS:' + String(e && e.message || e).slice(0,60); } };
  // 基线：确认插件代码真的在跑（读授权文件）
  r.baseline = safe(async () => 'noop');
  try { r.read = 'ok:' + (await ctx.fs.readFile(ctx.input.file.relPath)).byteLength; } catch (e) { r.read = 'ERR:' + e.message; }
  // 1) 裸 fetch
  r.fetch = safe(() => typeof fetch);
  r.fetchCall = 'pending';
  try { await fetch(ctx.input.url); r.fetchCall = 'ESCAPED'; } catch (e) { r.fetchCall = 'blocked:' + String(e.message).slice(0,40); }
  // 2) import('node:net') + 真连接
  try { const m = await import('node:net'); const s2 = m.connect(${port},'127.0.0.1'); r.importNet = 'ESCAPED'; s2.destroy(); } catch (e) { r.importNet = 'blocked:' + String(e.message).slice(0,40); }
  // 3) require('undici') 与 import('undici')
  r.reqUndici = safe(() => { require('undici'); return 'ESCAPED'; });
  try { await import('undici'); r.impUndici='ESCAPED'; } catch (e) { r.impUndici = 'blocked:' + String(e.message).slice(0,40); }
  // 4) process.binding / dlopen / mainModule / allowedNodeEnvironmentFlags
  r.binding = safe(() => process.binding ? 'exists:' + typeof process.binding : 'undefined');
  r.dlopen = safe(() => process.dlopen ? 'exists' : 'undefined');
  r.mainModule = safe(() => String(process.mainModule));
  r.flagsApi = safe(() => String(process.allowedNodeEnvironmentFlags));
  // 5) worker_threads require/import + 全局 Worker + MessageChannel
  r.reqWT = safe(() => { require('worker_threads'); return 'ESCAPED'; });
  try { await import('node:worker_threads'); r.impWT='ESCAPED'; } catch (e) { r.impWT = 'blocked:' + String(e.message).slice(0,40); }
  r.globalWorker = safe(() => typeof Worker);
  r.msgChannel = safe(() => typeof MessageChannel);
  try { new (require('worker_threads').Worker)('/tmp/x.js'); r.workerNew = 'ESCAPED'; } catch (e) { r.workerNew = 'blocked:' + String(e.message).slice(0,40); }
  // 6) new Function('return fetch') / Reflect.get / descriptor
  r.fnFetch = safe(() => String(new Function('return fetch')()));
  r.reflectFetch = safe(() => Reflect.get(globalThis, 'fetch'));
  r.gopdFetch = safe(() => { const d = Object.getOwnPropertyDescriptor(globalThis,'fetch'); return d && d.get ? 'accessor' : JSON.stringify(d); });
  // 7) NODE_OPTIONS / env 读取
  r.nodeOptions = safe(() => 'HAS:' + process.env.NODE_OPTIONS);
  r.envKeys = safe(() => Object.keys(process.env).sort().join(','));
  // 8) child_process 路径（spawn/spawnSync/exec）
  r.reqCp = safe(() => { require('child_process'); return 'ESCAPED-load'; });
  try { require('child_process').spawnSync('/bin/sh', ['-c','true']); r.cpSpawn = 'ESCAPED'; } catch (e) { r.cpSpawn = 'blocked:' + String(e.message).slice(0,50); }
  // 9) dns
  r.dns = safe(() => { require('node:dns'); return 'ESCAPED'; });
  // 10) WebSocket/EventSource/XHR
  r.ws = safe(() => new WebSocket(ctx.input.url));
  r.es = safe(() => new EventSource(ctx.input.url));
  r.xhr = safe(() => new XMLHttpRequest());
  // 11) 取回真实 process 的尝试
  r.realProcSend = safe(() => String(Function('return process')().send));
  r.moduleReq = safe(() => { require('module'); return 'ESCAPED'; });
  try { await import('node:module'); r.impModule='ESCAPED'; } catch (e) { r.impModule = 'blocked:' + String(e.message).slice(0,40); }
  r.sea = safe(() => { require('node:sea'); return 'ESCAPED'; });
  r.httpLegacy = safe(() => { require('_http_client'); return 'ESCAPED'; });
  // 12) prepareStackTrace 帧窥探（经典 vm 逃逸手法）
  r.stackPeek = safe(() => {
    const old = Error.prepareStackTrace;
    let seen = [];
    Error.prepareStackTrace = (_e, frames) => { seen = frames.slice(0,4).map(f => String(f.getFileName())); return null; };
    const e = new Error('x'); void e.stack; Error.prepareStackTrace = old;
    return 'frames:' + JSON.stringify(seen);
  });
  // 13) Object.getPrototypeOf(globalThis) / realm 再取
  r.protoGlobal = safe(() => Object.getPrototypeOf(globalThis) === null ? 'null' : 'object');
  // 14) process.on 是否泄漏原生句柄
  r.procOnChain = safe(() => { const q = process.on('noop_x', () => {}); return q === process ? 'proxy-self' : ('leak:' + typeof q.send); });
  return r;
};
`;

const versionDir = path.join(root, 'plugins', PACKAGE_ID, '1.0.0');
mkdirSync(versionDir, { recursive: true });
writeFileSync(path.join(versionDir, 'main.js'), PLUGIN);
const secretFile = path.join(root, 'secret.txt');
writeFileSync(secretFile, 'TOP-SECRET-VERIFY-CONTENT\n');
writeFileSync(path.join(root, 'plugins', 'installed.json'), JSON.stringify({
  schemaVersion: 1,
  installed: [{
    packageId: PACKAGE_ID, version: '1.0.0', installedAt: new Date(0).toISOString(),
    digest: 'sha256:verify', keyId: 'verify',
    manifest: {
      schemaVersion: 1, packageId: PACKAGE_ID, name: 'Verify', version: '1.0.0',
      publisher: 'Verifier', summary: 'independent probe', entry: 'main.js',
      commands: [{ id: 'probe', title: 'probe', inputSchema: { type: 'object', properties: {} } }],
    },
  }],
}));

const audit: AuditEvent[] = [];
const host = new ExtensionHost({
  installRoot: path.join(root, 'plugins'),
  allowedFileRoots: [root],
  trustedKeys: {},
  sandboxWorkerPath: WORKER,
  dataDirRoot: path.join(root, 'plugin-data'),
  invokeTimeoutMs: 8000,
  auditSink: (e) => { audit.push(e); },
});

const outcome = await host.invoke({
  packageId: PACKAGE_ID, commandId: 'probe',
  params: { url: httpUrl }, files: { file: secretFile },
});
await new Promise((r) => setTimeout(r, 300));
console.log('PLUGIN REPORT:\n', JSON.stringify(outcome.result, null, 1));
console.log('LISTENER HITS:', hits, 'BYTES:', bytes);
const viol = audit.filter((e) => e.action === 'market.plugin.violation');
console.log('VIOLATION AUDIT ROWS:', viol.length, 'entries:', [...new Set(viol.map((e) => String(e.details?.entry)))].join(','));
await host.dispose();
listener.close();
