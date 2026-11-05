// E8 真实 Electron 取证闸门（dev-only，不属产品代码、不进安装包、不参与任何门禁）。
// 目的：把预览出网闸门 B-2 复验里"只被建模、未在真实 Electron 实测"的三条断言做成可复现测量：
// M1 真实分区 webRequest 是否把 ws 握手投递给 onBeforeRequest；ws 星号斜杠过滤器是否被接受；
// M2 session.resolveHost 是否存在/返回什么；异步 callback（await 之后再取消）是否被 honoring；
// M3 闸门是否真的"挂上并起作用"（armed vs disarmed 的字节差是否可归因于闸门）。
// 作者：Sam（@sam）
// 头注释一律单行，避免块注释内含「星号紧跟斜号」提前终止注释导致语法错误（上一版挂起根因）。
/* eslint-disable no-undef, @typescript-eslint/no-require-imports, no-empty */
const { app, BrowserWindow, session } = require('electron');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const MODE = process.env.ASTER_E8_MODE || 'armed';
const LAN = process.env.ASTER_E8_LAN || '192.168.0.112';
const ART = __dirname;
const PREVIEW_PARTITION = 'aster-preview';
const SETTLE_MS = 3200;
const LOOPBACK_EXACT = new Set(['localhost', 'localhost.localdomain', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);
const REQUEST_TRANSPORT_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
const GATE_FILTERS = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

const PORTS = { page: 38001, wsbad: 38002, ssebad: 38003, fetchbad: 38004, imgbad: 38005, wsok: 38006, fetchok: 38007, wssbad: 38010, wssok: 38011 };
const PNG1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const counters = {};
const delivered = [];
const deniedRows = [];
const serverErrors = [];
const partial = { mode: MODE, electronVersion: process.versions.electron, chromeVersion: process.versions.chrome, fatal: null, errors: [], filterAccepted: null };

function bump(name, kind, bytes) {
  const c = counters[name] || (counters[name] = { connections: 0, requests: 0, bytes: 0 });
  if (kind === 'conn') c.connections += 1;
  if (kind === 'req') c.requests += 1;
  c.bytes += bytes || 0;
}
function decide(urlStr) {
  let parsed;
  try { parsed = new URL(urlStr); } catch { return { ok: false, host: '', protocol: '', reason: 'scheme' }; }
  const host = parsed.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (!REQUEST_TRANSPORT_PROTOCOLS.has(parsed.protocol) || host === '') return { ok: false, host, protocol: parsed.protocol, reason: 'scheme' };
  if (LOOPBACK_EXACT.has(host)) return { ok: true, host, protocol: parsed.protocol };
  return { ok: false, host, protocol: parsed.protocol, reason: 'host-not-allowlisted' };
}
function armGate(previewSession) {
  try {
    previewSession.webRequest.onBeforeRequest({ urls: GATE_FILTERS }, (details, callback) => {
      const d = decide(details.url);
      const emit = (cancel) => {
        delivered.push({ protocol: d.protocol, url: details.url, host: d.host, decision: cancel ? 'cancel' : 'allow', reason: d.reason || 'allowlisted' });
        if (cancel) deniedRows.push({ event: 'preview.egress_denied', reason: d.reason, host: d.host });
      };
      const delay = MODE === 'armed_async' ? 40 : 0;
      const act = () => { if (!d.ok) { emit(true); callback({ cancel: true }); } else { emit(false); callback({}); } };
      if (delay) setTimeout(act, delay); else act();
    });
    partial.filterAccepted = true;
  } catch (e) { partial.filterAccepted = false; partial.filterError = String((e && e.message) || e); }
}
function listenHttp(name, host, port, opts) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      bump(name, 'req', Buffer.byteLength((req.method || '') + (req.url || '')));
      req.socket.on('data', (b) => bump(name, 'bytes', b.length));
      if (opts.png) { res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' }); res.end(Buffer.from(PNG1x1, 'base64')); }
      else if (opts.sse) { res.writeHead(200, { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }); res.end('data: hi\n\n'); }
      else if (opts.page) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(fs.readFileSync(path.join(ART, 'page.html'))); }
      else { res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); res.end('ok'); }
    });
    server.on('connection', () => bump(name, 'conn', 0));
    server.on('error', (e) => { serverErrors.push({ name, code: String(e.code || e.message) }); resolve(false); });
    server.listen(port, host, () => resolve(true));
  });
}
function listenRawNet(name, host, port) {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      bump(name, 'conn', 0);
      sock.on('data', (b) => bump(name, 'bytes', b.length));
      setTimeout(() => { try { sock.destroy(); } catch {} }, 200);
    });
    server.on('error', (e) => { serverErrors.push({ name, code: String(e.code || e.message) }); resolve(false); });
    server.listen(port, host, () => resolve(true));
  });
}
async function probeResolveHost(previewSession) {
  const out = { exists: typeof previewSession.resolveHost, samples: [] };
  if (typeof previewSession.resolveHost !== 'function') return out;
  for (const h of [LAN, 'localhost', '127.0.0.1']) {
    try {
      const r = await Promise.race([previewSession.resolveHost(h), new Promise((_, rej) => setTimeout(() => rej(new Error('resolve-timeout')), 3000))]);
      out.samples.push({ host: h, endpoints: (((r && r.endpoints) || []).map((e) => e.address)) });
    } catch (e) { out.samples.push({ host: h, error: String((e && e.message) || e) }); }
  }
  return out;
}
function finish(code) {
  if (partial._done) return;
  partial._done = true;
  const histogram = {};
  for (const d of delivered) histogram[d.protocol] = (histogram[d.protocol] || 0) + 1;
  partial.gateArmed = MODE !== 'disarmed';
  partial.gateFilters = GATE_FILTERS;
  partial.deliveredCount = delivered.length;
  partial.protocolHistogram = histogram;
  partial.wsDelivered = delivered.filter((d) => d.protocol === 'ws:' || d.protocol === 'wss:');
  partial.deniedRows = deniedRows;
  partial.counters = counters;
  partial.serverErrors = serverErrors;
  partial.completed = code === 0;
  try { fs.writeFileSync(path.join(ART, 'out-' + MODE + '.json'), JSON.stringify(partial, null, 2)); } catch (e) { partial.errors.push('write:' + e.message); }
  process.stdout.write('E8DONE ' + MODE + ' delivered=' + delivered.length + ' wsDelivered=' + partial.wsDelivered.length + ' code=' + code + '\n');
  try { app.exit(code); } catch { process.exit(code); }
}
process.on('uncaughtException', (e) => { partial.errors.push('uncaught:' + String((e && e.stack) || e)); finish(6); });
process.on('unhandledRejection', (e) => { partial.errors.push('unhandledRejection:' + String((e && e.message) || e)); finish(7); });
const watchdog = setTimeout(() => { partial.errors.push('WATCHDOG_timeout'); finish(8); }, 28000);
watchdog.unref();

app.whenReady().then(async () => {
  const previewSession = session.fromPartition(PREVIEW_PARTITION);
  try { previewSession.setPermissionRequestHandler((wc, p, cb) => cb(false)); } catch (e) { partial.errors.push('permHandler:' + e.message); }

  await listenHttp('page', '127.0.0.1', PORTS.page, { page: true });
  await listenHttp('ssebad', LAN, PORTS.ssebad, { sse: true });
  await listenHttp('fetchbad', LAN, PORTS.fetchbad, {});
  await listenHttp('imgbad', LAN, PORTS.imgbad, { png: true });
  await listenHttp('fetchok', '127.0.0.1', PORTS.fetchok, {});
  await listenRawNet('wsbad', LAN, PORTS.wsbad);
  await listenRawNet('wsok', '127.0.0.1', PORTS.wsok);
  await listenRawNet('wssbad', LAN, PORTS.wssbad);
  await listenRawNet('wssok', '127.0.0.1', PORTS.wssok);

  if (MODE !== 'disarmed') armGate(previewSession);
  partial.resolveHostInfo = await probeResolveHost(previewSession);

  // 统一用「同分区顶层窗口」承载 guest：与产品一样落在 session.fromPartition('aster-preview')
  // 的 webRequest 闸门之下；三态对称、避免 webview attach 抖动带来的计数不对称。
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { partition: PREVIEW_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: false } });
  try { await win.loadURL('http://127.0.0.1:' + PORTS.page + '/'); } catch (e) { partial.errors.push('load:' + e.message); }
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  partial.pageDocConnections = counters.page ? counters.page.connections : 0;
  partial.pageDocRequests = counters.page ? counters.page.requests : 0;
  finish(0);
}).catch((e) => { partial.fatal = String((e && e.stack) || e); finish(5); });

app.on('window-all-closed', () => { /* headless 不自动退出，交由 finish 的 app.exit */ });
