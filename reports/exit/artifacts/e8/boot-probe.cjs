// dev-only Electron 取证探针（与 main.cjs 同批，不进产品、不参与功能门禁）。
// 宿主为 Electron 主进程 CommonJS：require/process/console/setTimeout 等由 Node 运行时提供，
// 门禁 lint 只按 Node ESM 注入全局，故按 e156 取证驱动既有先例在文件内声明（理由见上）。
// BrowserWindow 保留在解构清单中与 main.cjs 的 require 行逐字对齐；第 8 行 typeof 恒真为探针
// 采样写法，判定结果由第 10 行实际注册验证兜底，不改其行为。
/* eslint-disable no-undef, @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-vars, no-constant-binary-expression */
const { app, BrowserWindow, session } = require('electron');
const wd = setTimeout(() => { console.log('BOOTWATCHDOG_FIRED_hung'); app.exit(9); }, 12000);
const log = (...a) => process.stdout.write('BOOT ' + a.join(' ') + '\n');
app.whenReady().then(() => {
  log('ready electron=' + process.versions.electron, 'chrome=' + process.versions.chrome, 'platform=' + process.platform);
  const s = session.fromPartition('aster-preview');
  log('hasResolveHost=' + (typeof s.resolveHost));
  log('hasWebRequest=' + (typeof s.webRequest && typeof s.webRequest.onBeforeRequest));
  let regOk = false, regErr = '';
  try { s.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => cb({})); regOk = true; }
  catch (e) { regErr = String(e && e.message); }
  log('wsFilterRegisterAccepted=' + regOk, 'err=' + regErr);
  clearTimeout(wd);
  app.exit(0);
}).catch((e) => { log('WHENREADY_CATCH ' + (e && e.message)); clearTimeout(wd); app.exit(8); });
