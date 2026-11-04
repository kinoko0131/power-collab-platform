/**
 * dev-only 取证驱动（不属于产品代码、不进安装包、不参与任何门禁）。
 * E5 更新提示（仅提示，不强制）：真实 Electron 桌面端 + 真实 mock 更新源（scripts/mock-update-server.mjs:4319）
 * 逐条以执行取证：(a) 有新版本时出现可关闭提示且零下载零安装；(b) 源不可达不阻断启动；(c) 信任链口径如实 DEFERRED。
 *
 * 用法：node reports/exit/artifacts/e156/e5-driver.mjs
 * 作者：Sam（@sam）
 */
// evaluate 回调在真实 Chromium 页面内执行，document/localStorage 由浏览器提供。
/* eslint-disable no-undef */
import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import {
  ART,
  ROOT,
  WORK,
  ensureDirs,
  fail,
  note,
  pass,
  readRepoDevSecrets,
  record,
  deferred,
  sanitize,
  startService,
  summarize,
  waitPort,
  loadPg,
  call,
  fp,
} from './lib.mjs';
import { BASE, PORTS, checkPortsFree, prepareDatabase, selectFakeUser, startAdminStack, startIdentityStack, waitStack } from './services.mjs';
import { appLogText, launchApp, openBrowser, readAuthMe, readLoginGate } from './app.mjs';

const APP_VERSION = JSON.parse(readFileSync(path.join(ROOT, 'apps/desktop/package.json'), 'utf8')).version;
const PROFILE = 'stable-normal';
const MOCK_PORT = PORTS.update;
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;
const DEVICE_ID = os.hostname();
const norm = (code) => String(code ?? '').replace(/-/gu, '').toUpperCase();
const RAW = {};

function dirSnapshot(dir) {
  if (!existsSync(dir)) return { exists: false, files: [], bytes: 0 };
  const files = [];
  const walk = (current, rel = '') => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = rel === '' ? entry.name : `${rel}/${entry.name}`;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, next);
      else files.push(next);
    }
  };
  walk(dir);
  return { exists: true, files, bytes: files.length };
}

/** 真实桌面端登录（与 E1 同一链路：桌面发起 → 真实浏览器授权 → 回调） */
async function loginThroughApp({ app, page, browser }) {
  if (app.patched) {
    await app.app.evaluate(() => {
      const store = Reflect.get(globalThis, '__e5Opened');
      if (Array.isArray(store)) store.length = 0;
      return true;
    });
  }
  const clickAt = Date.now();
  const since = new Date(clickAt - 3_000);
  await page.click('.pc-auth__primary');
  let uri = '';
  for (let waited = 0; waited < 15_000; waited += 200) {
    const list = app.patched ? await app.app.evaluate(() => Reflect.get(globalThis, '__e5Opened') ?? []) : [];
    if (list.length > 0) {
      uri = list[list.length - 1];
      break;
    }
    await page.waitForTimeout(200);
  }
  const rows = await app.q(
    'SELECT user_code FROM idp.device_transactions WHERE device_id=$1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1',
    [DEVICE_ID, since],
  );
  const same = rows.length === 1 && norm(new URL(uri || 'http://127.0.0.1/').searchParams.get('user_code')) === norm(rows[0].user_code);
  if (uri === '' || !same) return { ok: false, reason: `URI 同源=${same} uri=${sanitize(uri).slice(0, 90)}` };
  const context = await browser.newContext();
  const bpage = await context.newPage();
  await bpage.goto(uri, { waitUntil: 'domcontentloaded' });
  const button = bpage.getByRole('button', { name: '使用钉钉确认' });
  const present = await button.count();
  if (present > 0) await button.click();
  await bpage.waitForTimeout(3_000);
  let text = (await bpage.locator('body').innerText().catch(() => '')).replace(/\s+/gu, ' ').trim();
  // 浏览器腿若仍未走完（例如页面改版或限流），用同一 user_code 走 HTTP 重定向腿兜底：
  // 2026-11-05 修复后确认腿是同源 200 中间页，跨源 302 由同源 /proceed 文档导航发出，
  // 兜底腿必须跟着这两跳走，不能再去读 confirm 的 Location（那里已不再有 Location）。
  let leg = 'browser';
  if (!/登录已确认/u.test(text)) {
    const codeParam = new URL(uri).searchParams.get('user_code');
    const confirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', { form: { user_code: codeParam } });
    const proceedPath = String(confirm.text).match(/url=([^"'>\s]+)/u)?.[1];
    const proceed = proceedPath ? await call(BASE.gateway, 'GET', proceedPath) : { status: 0, location: null };
    const hop1 = proceed.location ? await call('', 'GET', proceed.location) : { status: 0, location: null };
    const hop2 = hop1.location ? await call('', 'GET', hop1.location) : { status: 0, text: '' };
    leg = 'http-fallback';
    text = `HTTP 对照腿 confirm=${confirm.status} proceed=${proceed.status} authorize=${hop1.status} callback=${hop2.status} ${String(hop2.text).replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40)}`;
  }
  await context.close();
  let me = null;
  for (let waited = 0; waited < 30_000; waited += 250) {
    me = await readAuthMe(page);
    if (me.authenticated === true) break;
    await page.waitForTimeout(250);
  }
  return { ok: me?.authenticated === true, browserText: text.slice(0, 60), leg, ms: Date.now() - clickAt, me };
}

async function main() {
  ensureDirs();
  const secrets = readRepoDevSecrets();
  note(`credentialRef=docker:powercollab-pg；dsn 指纹=${fp(secrets.pgUrl)}`);
  const busy = await checkPortsFree();
  const conflict = busy.filter((item) => item.name !== 'update');
  if (conflict.length > 0 || busy.some((item) => item.name === 'update')) {
    fail('E5-00 前置：端口占用', busy.map((item) => `${item.name}:${item.port} 已被占用，本流不抢占不 kill → 直接阻断`));
    return summarize('e5-evidence.json');
  }
  const migrations = await prepareDatabase(secrets);
  startIdentityStack(secrets);
  startAdminStack(secrets);
  const stackReady = await waitStack([PORTS.fake, PORTS.gateway, PORTS.admin]);
  if (!stackReady.every(Boolean)) {
    fail('E5-00 前置：身份栈未就绪', [`fake=${stackReady[0]} gateway=${stackReady[1]} admin=${stackReady[2]}`]);
    return summarize('e5-evidence.json');
  }
  startService('mock-updater', 'node', ['scripts/mock-update-server.mjs', `--profile=${PROFILE}`, `--port=${MOCK_PORT}`], {}, ROOT);
  const mockReady = await waitPort(MOCK_PORT, 20_000);
  const health = await call(MOCK_BASE, 'GET', '/__mock/health');
  const served = await call(MOCK_BASE, 'GET', '/stable/manifest.json');
  const servedVersion = String(served.json?.version ?? '');
  RAW.mock = { health: health.json, manifest: served.json };
  if (!mockReady || served.status !== 200 || servedVersion === '') {
    fail('E5-00 前置：mock 更新源', [`health=${health.status} manifest=${served.status} body=${sanitize(served.text).slice(0, 160)}`]);
    return summarize('e5-evidence.json');
  }
  pass('E5-00 前置：真实服务 + 真实 mock 更新源', [
    `identity-gateway :${PORTS.gateway} / admin :${PORTS.admin} / mock-updater :${MOCK_PORT}（scripts/mock-update-server.mjs，profile=${PROFILE}），迁移种子退出码=${migrations.map((m) => `${m.index}:${m.code}`).join(' ')}`,
    `源侧清单版本=${servedVersion}，桌面端 package.json version=${APP_VERSION} → 源比桌面新=${servedVersion !== APP_VERSION}`,
    `清单键=${Object.keys(served.json ?? {}).join(',')}；签名 keyId=${served.json?.keyId ?? served.json?.signature?.keyId ?? '(清单内无 keyId 字段)'}，sha256=${String(served.json?.sha256 ?? '').slice(0, 16)}…`,
  ]);

  const pg = await loadPg();
  const pool = new pg.Pool({ connectionString: secrets.pgUrl, max: 2 });
  const q = async (text, params) => (await pool.query(text, params)).rows;

  // ---------- A. 有新版本 → 可关闭提示；零下载零安装 ----------
  const browser = await openBrowser();
  const userData = path.join(WORK, 'e5-userdata');
  rmSync(userData, { recursive: true, force: true });
  const appData = await launchApp({ userDataDir: userData, env: { ASTER_DEP_IDP_DINGTALK_MODE: 'real' } });
  const app = appData;
  app.patched = await app.app.evaluate(({ shell }) => {
    const store = [];
    try {
      shell.openExternal = async (url) => {
        store.push(url);
        return true;
      };
      Reflect.set(globalThis, '__e5Opened', store);
      return true;
    } catch {
      return false;
    }
  });
  app.q = q;
  await selectFakeUser('u-1001');

  const updaterDirBefore = dirSnapshot(path.join(userData, 'updater'));
  const checkResult = await app.page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster')?.v1;
    if (api?.update === undefined) return { bridge: false };
    const check = await api.update.check({ manual: true });
    const status = await api.update.status();
    return { bridge: true, check, status };
  });
  RAW.ipc = checkResult;
  const statusValue = checkResult.status?.value ?? checkResult.status;
  const checkValue = checkResult.check?.value ?? checkResult.check;
  if (!checkResult.bridge) {
    fail('E5-01 桌面端读到「有新版」（preload update 通道）', [
      '渲染层 window.aster.v1.update 不存在：主进程未把更新通道交给 preload（main/index.ts:612-621 条件为 updater===null）',
    ]);
  } else {
    const newer = JSON.stringify(checkValue).includes(servedVersion) || JSON.stringify(statusValue).includes(servedVersion);
    record(
      'E5-01 桌面端读到「有新版」（preload update 通道）',
      newer ? 'PASS' : 'FAIL',
      [
        `aster.v1.update.check({manual:true}) → ${sanitize(JSON.stringify(checkValue)).slice(0, 380)}`,
        `aster.v1.update.status() → ${sanitize(JSON.stringify(statusValue)).slice(0, 300)}`,
        `返回体含源侧版本 ${servedVersion}=${newer}（桌面当前 ${APP_VERSION}）`,
      ],
    );
  }

  const login = await loginThroughApp({ app, page: app.page, browser });
  RAW.login = login;
  if (!login.ok) {
    fail('E5-02 进入工作台（更新提示挂载前置）', [`桌面登录链路未完成：${login.reason ?? login.browserText ?? ''}；me=${JSON.stringify(login.me ?? {}).slice(0, 200)}`]);
  } else {
    await app.page.waitForTimeout(3_000);
    const overlay = await app.page.evaluate(() => {
      const el = document.querySelector('.pc-update');
      const close = document.querySelector('.pc-update__close');
      const action = document.querySelector('.pc-update__action');
      return {
        present: el !== null,
        title: el?.querySelector('.pc-update__title')?.textContent ?? null,
        body: el?.querySelector('.pc-update__body')?.textContent ?? null,
        closePresent: close !== null,
        actionText: action?.textContent ?? null,
        workbench: document.querySelector('.pc-app') !== null,
      };
    });
    RAW.overlay = overlay;
    record(
      'E5-02 有新版本时出现更新提示',
      overlay.present && overlay.workbench ? 'PASS' : 'FAIL',
      [
        `登录耗时=${login.ms}ms；登录腿=${login.leg === 'browser' ? '真实浏览器授权腿（E1 CSP 修复后不再被拦停）' : 'HTTP 对照腿兜底（浏览器腿未完成，须回查 E1）'}；实况="${login.browserText}"`,
        `.pc-update 存在=${overlay.present} 标题="${overlay.title}" 正文="${overlay.body}"`,
        `主按钮="${overlay.actionText}" 关闭按钮存在=${overlay.closePresent}`,
      ],
    );

    // 可关闭性：点关闭 → 提示消失且写入「跳过该版本」
    let dismiss = { clicked: false };
    if (overlay.closePresent) {
      await app.page.click('.pc-update__close');
      await app.page.waitForTimeout(1_200);
      dismiss = await app.page.evaluate(() => {
        const el = document.querySelector('.pc-update');
        const marker = document.querySelector('.pc-update__marker');
        const style = el ? window.getComputedStyle(el) : null;
        return {
          clicked: true,
          // 产品的隐藏契约是 element.hidden + 抑制角标（update-overlay.ts:145-146），不是把节点摘掉
          inDom: el !== null,
          hiddenAttr: el?.hidden ?? null,
          display: style?.display ?? null,
          visibility: style?.visibility ?? null,
          offsetVisible: el !== null && el.offsetParent !== null && el.hidden !== true,
          markerBack: marker !== null && marker.hidden !== true,
          phase: el?.dataset?.['phase'] ?? null,
          skippedKey: Object.keys(localStorage).filter((k) => /update/iu.test(k)).map((k) => `${k}=${localStorage.getItem(k)}`),
        };
      });
      dismiss.gone = dismiss.hiddenAttr === true || dismiss.display === 'none' || dismiss.offsetVisible === false;
    }
    RAW.dismiss = dismiss;
    const statusAfterDismiss = await app.page.evaluate(async () => {
      const api = Reflect.get(globalThis, 'aster')?.v1;
      return JSON.parse(JSON.stringify(await api.update.status()));
    });
    record(
      'E5-03 提示可关闭（关闭后不再强制出现，且不进入下载）',
      dismiss.clicked && dismiss.gone ? 'PASS' : 'FAIL',
      [
        `点击 .pc-update__close 后：卡片仍在 DOM=${dismiss.inDom}，hidden 属性=${dismiss.hiddenAttr}，display=${dismiss.display}，视觉可见=${dismiss.offsetVisible}，phase=${dismiss.phase} → 判定「已关闭」=${dismiss.gone}`,
        `抑制角标 .pc-update__marker 回现=${dismiss.markerBack}（产品的关闭语义=隐藏卡片+留角标，见 update-overlay.ts:145-146）`,
        `跳过版本记录（localStorage）=${JSON.stringify(dismiss.skippedKey)}`,
        `关闭后 update.status() → ${sanitize(JSON.stringify(statusAfterDismiss)).slice(0, 260)}`,
      ],
    );

    // 零下载/零安装：主进程 IPC 通道调用计数 + 更新工作目录
    await app.page.waitForTimeout(6_000);
    const log = appLogText(app.logLines);
    const downloadCalls = (log.match(/aster\.v1\.update\.download/giu) ?? []).length;
    const installCalls = (log.match(/aster\.v1\.update\.install/giu) ?? []).length;
    const updaterDirAfter = dirSnapshot(path.join(userData, 'updater'));
    const artifactLike = updaterDirAfter.files.filter((f) => /\.(zip|dmg|pkg|appimage|exe|blockmap)$/iu.test(f));
    record(
      'E5-04 无静默下载 / 无静默安装',
      downloadCalls === 0 && installCalls === 0 && artifactLike.length === 0 ? 'PASS' : 'FAIL',
      [
        `主进程日志中 aster.v1.update.download 调用次数=${downloadCalls}，aster.v1.update.install 调用次数=${installCalls}（渲染层未点过这两个按钮）`,
        `更新工作目录 <userData>/updater：启动前存在=${updaterDirBefore.exists}，取证后存在=${updaterDirAfter.exists} 文件数=${updaterDirAfter.files.length}`,
        `安装包类产物=${JSON.stringify(artifactLike)}`,
        `目录内容=${JSON.stringify(updaterDirAfter.files).slice(0, 300)}`,
      ],
    );
  }

  const appPidAlive = app.app.process().exitCode === null;
  record('E5-05 提示与关闭全程未影响应用存活', appPidAlive ? 'PASS' : 'FAIL', [
    `桌面端主进程存活=${appPidAlive}（更新链路不产生退出/重启）`,
  ]);
  await app.app.close().catch(() => undefined);

  // ---------- B. 更新源不可达：启动不阻断 ----------
  const deadPort = 4399;
  const manifestPath = path.join(ROOT, 'config/external-deps.manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = manifest.deps.find((dep) => dep.depId === 'updater');
  const repoBaseUrl = entry.baseUrl;
  entry.baseUrl = `http://127.0.0.1:${deadPort}`;
  const unreachableCopy = path.join(WORK, 'external-deps.unreachable.json');
  writeFileSync(unreachableCopy, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const launchAt = Date.now();
  let blocked = null;
  try {
    const app2 = await launchApp({ userDataDir: path.join(WORK, 'e5-userdata2'), env: { ASTER_EXTERNAL_DEPS_PATH: unreachableCopy } });
    const loginGate = await readLoginGate(app2.page);
    const aliveFor = Date.now() - launchAt;
    const log2 = appLogText(app2.logLines);
    blocked = {
      ok: loginGate.gatePresent || loginGate.workbenchPresent,
      aliveFor,
      started: /app\.start/u.test(log2),
      windowReady: /window\.ready|window\.created|ipc\.result/u.test(log2),
      gate: loginGate,
      updaterErrors: (log2.match(/updater[^\n]{0,120}/giu) ?? []).slice(0, 3),
    };
    RAW.unreachable = { started: blocked.started, windowReady: blocked.windowReady, gate: loginGate, aliveFor, updaterErrors: blocked.updaterErrors };
    await app2.app.close().catch(() => undefined);
  } catch (error) {
    blocked = { ok: false, error: String(error instanceof Error ? error.message : error).slice(0, 200) };
    RAW.unreachable = { error: blocked.error };
  }
  record(
    'E5-06 更新源不可达时启动不阻断',
    blocked.ok ? 'PASS' : 'FAIL',
    [
      `把更新源指向 ${deadPort}（无监听进程）：副本清单 ${unreachableCopy} 经 ASTER_EXTERNAL_DEPS_PATH 注入（仓库 config 未改）`,
      `启动 → 首屏可交互耗时=${blocked.aliveFor}ms（判定阈值 20000ms），界面渲染=${JSON.stringify(blocked.gate ?? {}).slice(0, 160)}`,
      `主进程日志含 app.start=${blocked.started} / 窗口就绪=${blocked.windowReady}`,
      `updater 相关日志=${JSON.stringify(blocked.updaterErrors ?? blocked.error).slice(0, 300)}`,
    ],
  );

  // ---------- C. 信任链口径 ----------
  const keyringRepo = path.join(ROOT, 'config', String(entry.keyring ?? 'resources/update-keyring.json'));
  const keyringExists = existsSync(keyringRepo);
  let keyringContent = null;
  if (keyringExists) {
    try {
      keyringContent = JSON.parse(readFileSync(keyringRepo, 'utf8'));
    } catch {
      keyringContent = 'unparseable';
    }
  }
  deferred('E5-07 Ed25519 信任链（G-REAL）', [
    `清单 updater 条目（仓库原值）：modes=${JSON.stringify(entry.modes)}，baseUrl=${repoBaseUrl}，本轮注入的不可达副本=${deadPort}（仓库 config 未改）`,
    `publish=${JSON.stringify(entry.publish)}，keyring 引用=${entry.keyring} → 解析路径 ${keyringRepo} 是否存在=${keyringExists}`,
    keyringContent === null ? '仓库内无生产公钥文件：生产公钥「由发布流水线注入」，当前不参与构建' : `keyring 内容键=${JSON.stringify(Object.keys(keyringContent ?? {})).slice(0, 120)}`,
    'DEFERRED 内容：更新源仍是 localhost dev/mock 源，Ed25519 校验未接内网 generic 生产源（spec/51 C-6 同口径）；mock 源用的是测试私钥（scripts/mock-update-server.mjs KEY_ID），不得进生产信任链',
    'deferredReason=无内网更新服务器与生产签名私钥/公钥分发（AGENTS.md §13.1、§13.5：DEFERRED 不计通过）',
    'owner=Sam（@sam）  dueMilestone=V1-γ（spec/51 §4.2「真实更新提示」）；凭证/内网源到位后必须重跑 G-REAL：真实 generic 源清单 + Ed25519 验签、坏签名拒绝、断点续传与安装包实测',
  ]);

  writeFileSync(path.join(ART, 'e5-raw.json'), sanitize(JSON.stringify(RAW, null, 2)));
  writeFileSync(path.join(ART, 'e5-app.log'), sanitize(appLogText(app.logLines)).slice(-24_000));
  writeFileSync(path.join(ART, 'e5-mock-manifest.json'), sanitize(JSON.stringify(RAW.mock, null, 2)));
  note('已写出 e5-raw.json / e5-app.log / e5-mock-manifest.json（脱敏）');
  await browser.close();
  await pool.end();
  return summarize('e5-evidence.json');
}

main()
  .then((code) => {
    if (code !== undefined) process.exitCode = code;
  })
  .catch((error) => {
    fail('E5-99 驱动异常', [String(error instanceof Error ? `${error.message}\n${error.stack}` : error)]);
    summarize('e5-evidence.json');
  });
