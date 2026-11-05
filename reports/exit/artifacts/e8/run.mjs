// E8 驱动：用真实 Electron 35.7.5 依次跑 disarmed / armed / armed_async 三态（各独立进程，
// 闸门运行中不可卸载），每态产出 out-<mode>.json 并汇总。dev-only，不进任何门禁。
// 作者：Sam（@sam）
// 每态带 35s 看门狗强杀，绝不把调用方挂住；缺 out 文件也能出表。
/* eslint-disable no-undef */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ART = path.dirname(fileURLToPath(import.meta.url));
const ROOT = '/Users/samqiu/Downloads/LocalAgent';
const requireFromDesktop = createRequire(path.join(ROOT, 'apps/desktop/package.json'));
const electronPath = requireFromDesktop('electron');
const mainEntry = path.join(ART, 'main.cjs');

function lanIp() {
  const ifx = os.networkInterfaces();
  for (const k of Object.keys(ifx)) {
    for (const a of ifx[k] || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return '192.168.0.112';
}
const LAN = process.env.ASTER_E8_LAN || lanIp();

function runMode(mode) {
  return new Promise((resolve) => {
    const udd = path.join(os.tmpdir(), 'powercollab-e8-' + mode);
    const child = spawn(electronPath, ['--user-data-dir=' + udd, mainEntry], {
      cwd: ROOT,
      env: { ...process.env, ASTER_E8_MODE: mode, ASTER_E8_LAN: LAN, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    let killed = false;
    const wd = setTimeout(() => { killed = true; try { child.kill('SIGKILL'); } catch { /* 进程可能已自然退出，吞错继续取证 */ } }, 35000);
    child.on('close', (code) => {
      clearTimeout(wd);
      writeFileSync(path.join(ART, 'run-' + mode + '.log'), 'exit=' + code + ' watchdogKilled=' + killed + '\nSTDOUT:\n' + out + '\nSTDERR:\n' + err + '\n');
      resolve({ code, killed, out, err: err.split('\n').slice(0, 20).join('\n') });
    });
  });
}

const modes = ['disarmed', 'armed', 'armed_async'];
const results = {};
for (const m of modes) {
  const r = await runMode(m);
  const file = path.join(ART, 'out-' + m + '.json');
  results[m] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { missing: true, runResult: r };
  if (results[m].missing) results[m].runResult = { code: r.code, killed: r.killed, stderrHead: r.err };
  await new Promise((res) => setTimeout(res, 800));
}

writeFileSync(path.join(ART, 'measured.json'), JSON.stringify({ LAN, results }, null, 2));

const c = (m, name) => (results[m] && results[m].counters && results[m].counters[name] ? results[m].counters[name].connections : 0);
const b = (m, name) => (results[m] && results[m].counters && results[m].counters[name] ? results[m].counters[name].bytes : 0);
const wsDeliv = (m) => (results[m] && results[m].wsDelivered ? results[m].wsDelivered.length : 'NA');
const pageDoc = (m) => (results[m] && results[m].pageDocRequests != null ? results[m].pageDocRequests : 'NA');

console.log('');
console.log('===== E8 真实 Electron 测量汇总（LAN 非白名单主机=' + LAN + '）=====');
console.log('electron = ' + (results.armed && results.armed.electronVersion ? results.armed.electronVersion : 'NA'));
console.log('filterAccepted(armed) = ' + (results.armed && results.armed.filterAccepted) + ' err = ' + (results.armed && results.armed.filterError ? results.armed.filterError : ''));
console.log('pageDocRequests disarmed/armed/async = ' + pageDoc('disarmed') + '/' + pageDoc('armed') + '/' + pageDoc('armed_async'));
console.log('resolveHost exists(armed) = ' + (results.armed && results.armed.resolveHostInfo ? results.armed.resolveHostInfo.exists : 'NA'));
console.log('resolveHost samples(armed) = ' + JSON.stringify(results.armed && results.armed.resolveHostInfo ? results.armed.resolveHostInfo.samples : null));
console.log('');
console.log('协议/探针 (主机)              | DISARMED conn/bytes | ARMED conn/bytes | ARMED_ASYNC conn/bytes');
const rows = [
  ['WebSocket (ws 非白名单LAN)', 'wsbad'],
  ['WebSocket (ws 白名单127.0.0.1)', 'wsok'],
  ['WSS  (wss 非白名单LAN)', 'wssbad'],
  ['WSS  (wss 白名单127.0.0.1)', 'wssok'],
  ['EventSource (http 非白名单LAN)', 'ssebad'],
  ['fetch (http 非白名单LAN)', 'fetchbad'],
  ['fetch (http 白名单127.0.0.1)', 'fetchok'],
  ['img (http 非白名单LAN)', 'imgbad'],
];
for (const [label, key] of rows) {
  console.log(
    label.padEnd(30) + ' | ' +
      (String(c('disarmed', key)) + '/' + String(b('disarmed', key))).padEnd(18) + ' | ' +
      (String(c('armed', key)) + '/' + String(b('armed', key))).padEnd(17) + ' | ' +
      (String(c('armed_async', key)) + '/' + String(b('armed_async', key))),
  );
}
console.log('');
console.log('进入闸门 listener 的 URL（webRequest 是否被投递 ws）：');
for (const m of modes) {
  const hist = results[m] && results[m].protocolHistogram ? JSON.stringify(results[m].protocolHistogram) : '{}';
  console.log('  ' + m + ': deliveredTotal=' + (results[m] && results[m].deliveredCount != null ? results[m].deliveredCount : 'NA') + '  wsDelivered=' + wsDeliv(m) + '  hist=' + hist);
}
console.log('');
console.log('armed deniedRows = ' + JSON.stringify((results.armed && results.armed.deniedRows) || []));
console.log('armed_async deniedRows = ' + JSON.stringify((results.armed_async && results.armed_async.deniedRows) || []));
console.log('汇总已写入 measured.json');
