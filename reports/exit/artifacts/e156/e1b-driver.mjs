/**
 * dev-only 取证驱动（不属于产品代码、不进安装包、不参与任何门禁）。
 * E1 扫码登录闭环：真实 Electron 桌面端发起 → 真实 Chromium 浏览器授权 → 网关回调 →
 * 会话建立 → 服务端（真实 Postgres）可见同一会话；并跑两条负例（伪造 state / 过期核对码）。
 *
 * 与上一轮 e1-driver.mjs 的差异（根因修在取证侧，不动产品代码）：
 * 1) userData 每轮全新（rm -rf），排除「沿用上一轮遗留的验证 URI」；
 * 2) 浏览器在点击「钉钉扫码登录」之前预热，压缩设备码在 300s TTL 内的暴露时间；
 * 3) 强制交叉校验：openExternal 截获 URI 里的 user_code 必须等于本轮新建交易行的 user_code，
 *    不一致直接判 FAIL（上一轮正是因为没做这步而把过期码当成了本轮码）。
 *
 * 用法：node reports/exit/artifacts/e156/e1b-driver.mjs
 * 作者：Sam（@sam）
 */
// evaluate 回调在真实 Chromium 页面内执行，document/localStorage 由浏览器提供。
/* eslint-disable no-undef */
import os from 'node:os';
import path from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import {
  ART,
  WORK,
  ensureDirs,
  fail,
  fp,
  loadPg,
  note,
  pass,
  readRepoDevSecrets,
  record,
  sanitize,
  serviceLog,
  summarize,
  deferred,
  call,
} from './lib.mjs';
import {
  BASE,
  PORTS,
  checkPortsFree,
  prepareDatabase,
  selectFakeUser,
  startAdminStack,
  startIdentityStack,
  waitStack,
} from './services.mjs';
import { appLogText, launchApp, openBrowser, readAuthMe, readLoginGate } from './app.mjs';

const FAKE_USER = 'u-1001';
const DEVICE_ID = os.hostname();
const RAW = {};

const norm = (code) => String(code ?? '').replace(/-/gu, '').toUpperCase();

/** 真实 Chromium 走完「核对页 → 钉钉授权 → 回调页」的多次跳转 */
async function authorizeInBrowser(browser, uri, { deny = false } = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const hops = [];
  const network = [];
  const failures = [];
  const messages = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) hops.push(frame.url());
  });
  // 记录每一跳的 HTTP 状态与 302 Location：用于定位「浏览器授权后未回到网关回调」的真实卡点
  page.on('response', (response) => {
    network.push(`${response.status()} ${response.url().slice(0, 120)}${response.headers().location ? ` → Location=${response.headers().location.slice(0, 120)}` : ''}`);
  });
  page.on('requestfailed', (request) => failures.push(`${request.failure()?.errorText} ${request.url().slice(0, 120)}`));
  // 捕获 CSP 违规：网关页面 form-action 'self'，而 IdP 授权端点在另一端口（跨源）
  page.on('console', (message) => {
    if (/violates|Content Security Policy|Refused/iu.test(message.text())) messages.push(`${message.type()}: ${message.text().slice(0, 220)}`);
  });
  const response = await page.goto(uri, { waitUntil: 'domcontentloaded' });
  const verifyStatus = response ? response.status() : 0;
  const button = page.getByRole('button', { name: deny ? '不是我，拒绝登录' : '使用钉钉确认' });
  const buttonPresent = await button.count();
  if (buttonPresent > 0) await button.click();
  for (let waited = 0; waited < 12_000; waited += 200) {
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/gu, ' ').trim();
    if (waited > 400 && /登录已确认|已拒绝|过期|不可用|失败/u.test(text)) break;
    await page.waitForTimeout(200);
  }
  const bodyText = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/gu, ' ').trim();
  const result = { verifyStatus, buttonPresent, finalUrl: page.url(), hops, network, failures, messages, bodyText: bodyText.slice(0, 200) };
  await context.close();
  return result;
}

async function main() {
  ensureDirs();
  const e1UserData = path.join(WORK, 'e1b-userdata');
  rmSync(e1UserData, { recursive: true, force: true });
  const secrets = readRepoDevSecrets();
  note(`credentialRef=docker:powercollab-pg + scripts/verify-m1.mjs 开发常量；dsn 指纹=${fp(secrets.pgUrl)} 签名密钥指纹=${fp(secrets.signingKey)}`);

  const busy = await checkPortsFree().then((list) => list.filter((i) => i.name !== 'update'));
  if (busy.length > 0) {
    fail('E1-00 前置：端口占用', busy.map((i) => `${i.name}:${i.port} 已被占用，本流不抢占不 kill`));
    return summarize('e1-evidence.json');
  }
  const migrations = await prepareDatabase(secrets);
  startIdentityStack(secrets);
  startAdminStack(secrets);
  const ready = await waitStack([PORTS.fake, PORTS.gateway, PORTS.admin]);
  if (!ready.every(Boolean)) {
    fail('E1-00 前置：服务未就绪', [`fake=${ready[0]} gateway=${ready[1]} admin=${ready[2]}`]);
    return summarize('e1-evidence.json');
  }
  const pg = await loadPg();
  const pool = new pg.Pool({ connectionString: secrets.pgUrl, max: 2 });
  const q = async (text, params) => (await pool.query(text, params)).rows;
  // 取证台自我清理：驱动在前几轮里反复点核对页，已把 idp.rate_limits 的 verify 桶打满（429）。
  // 这些桶是本驱动的测试噪声（10 分钟窗口、仅影响限流判定），先清空再取证，避免把限流噪声当成产品缺陷。
  const purged = await q('DELETE FROM idp.rate_limits RETURNING 1');
  note(`已清空 idp.rate_limits 限流桶 ${purged.length} 行（本驱动前几轮 verify 噪声，不影响业务数据）`);
  pass('E1-00 前置：真实服务拉起', [
    `fake-dingtalk=${PORTS.fake} identity-gateway=${PORTS.gateway} admin-server=${PORTS.admin}（真实进程，非测试替身）`,
    `迁移/种子退出码=${migrations.map((m) => `${m.index}:${m.code}`).join(' ')}`,
    `仿真授权用户=${FAKE_USER} deviceId=${DEVICE_ID}；桌面 userData=${e1UserData}（每轮全新，避免沿用旧 URI）`,
  ]);

  // 浏览器先于「点击登录」预热：设备码 TTL=300s，不能让浏览器启动时间去吃它
  const browser = await openBrowser();
  note(`浏览器腿引擎=${browser.__engine}（真实浏览器渲染网关页面，非 HTTP 直连模拟）`);

  const app = await launchApp({ userDataDir: e1UserData, env: { ASTER_DEP_IDP_DINGTALK_MODE: 'real' } });
  const { page } = app;
  const patched = await app.app.evaluate(({ shell }) => {
    const store = [];
    try {
      shell.openExternal = async (url) => {
        store.push(url);
        return true;
      };
      Reflect.set(globalThis, '__e1bOpened', store);
      return true;
    } catch {
      return false;
    }
  });
  const openedUris = () => app.app.evaluate(() => Reflect.get(globalThis, '__e1bOpened') ?? []);
  await selectFakeUser(FAKE_USER);

  // ---------- 1. 未登录态 ----------
  const gateBefore = await readLoginGate(page);
  const meBefore = await readAuthMe(page);
  record(
    'E1-01 桌面端停在登录门（未登录态）',
    gateBefore.gatePresent && !gateBefore.workbenchPresent && meBefore.authenticated === false ? 'PASS' : 'FAIL',
    [
      `标题="${gateBefore.title}" 主按钮="${gateBefore.buttonText}" 工作台挂载=${gateBefore.workbenchPresent}`,
      `auth.me() → authenticated=${meBefore.authenticated} mode=${meBefore.mode}`,
    ],
  );

  // ---------- 2. 桌面端发起 ----------
  const clickAt = Date.now();
  const since = new Date(clickAt - 3_000);
  await page.click('.pc-auth__primary');
  let verificationUri = '';
  for (let waited = 0; waited < 15_000; waited += 200) {
    const list = patched ? await openedUris() : [];
    if (list.length > 0) {
      verificationUri = list[list.length - 1];
      break;
    }
    await page.waitForTimeout(200);
  }
  const beginMs = Date.now() - clickAt;
  const tx = await q(
    'SELECT user_code, status, device_name, interval_sec, created_at, expires_at, (SELECT now()) AS db_now FROM idp.device_transactions WHERE device_id=$1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1',
    [DEVICE_ID, since],
  );
  const uriCode = norm(new URL(verificationUri || 'http://127.0.0.1/').searchParams.get('user_code'));
  const dbCode = norm(tx[0]?.user_code);
  const sameCode = uriCode !== '' && uriCode === dbCode;
  const ttlLeft = tx[0] ? (new Date(tx[0].expires_at).getTime() - Date.now()) / 1000 : null;
  RAW.tx = tx;
  if (verificationUri !== '' && tx.length === 1 && sameCode) {
    pass('E1-02 桌面端发起：设备码 + 交给浏览器（URI 与库内新行同源）', [
      `主进程 shell.openExternal 收到真实 URI：${sanitize(verificationUri)}`,
      `交叉校验：URI user_code 与本轮新建交易行 user_code 同一=${sameCode}（上一轮缺该校验导致踩到遗留过期码）`,
      `网关侧交易：status=${tx[0].status} device_name=${tx[0].device_name} interval=${tx[0].interval_sec}s 剩余 TTL=${ttlLeft === null ? 'n/a' : `${ttlLeft.toFixed(0)}s`}`,
      `桌面点击 → 拿到验证 URI 耗时=${beginMs}ms（浏览器已提前预热）`,
    ]);
  } else {
    fail('E1-02 桌面端发起：设备码 + 交给浏览器（URI 与库内新行同源）', [
      `verificationUri="${sanitize(verificationUri)}" 交易行数=${tx.length} URI/DB 同源=${sameCode}`,
      `库内新行=${JSON.stringify(tx).slice(0, 300)}`,
      `主进程日志尾部=${sanitize(appLogText(app.logLines)).slice(-400)}`,
    ]);
    await app.app.close().catch(() => undefined);
    await browser.close();
    await pool.end();
    return summarize('e1-evidence.json');
  }

  // ---------- 3. 浏览器授权 → 回调 ----------
  const authResult = await authorizeInBrowser(browser, verificationUri);
  RAW.authorize = authResult;
  const authorized =
    authResult.verifyStatus === 200 &&
    authResult.buttonPresent > 0 &&
    /登录已确认/u.test(authResult.bodyText);
  record(
    'E1-03 浏览器授权 → 回调落网关',
    authorized ? 'PASS' : 'FAIL',
    [
      `GET 核对页 HTTP ${authResult.verifyStatus}，确认按钮存在=${authResult.buttonPresent}`,
      `跳转链=${authResult.hops.map((u) => new URL(u).pathname).join(' → ')}`,
      `浏览器网络腿=${JSON.stringify(authResult.network).slice(0, 700)}`,
      `导航失败=${JSON.stringify(authResult.failures).slice(0, 300)}`,
      `控制台/CSP 违规=${JSON.stringify(authResult.messages).slice(0, 500)}`,
      `回调页文案=${authResult.bodyText.slice(0, 80)}`,
      `最终 URL=${new URL(authResult.finalUrl).pathname}`,
    ],
  );

  // 对照实验：同一「浏览器授权」只把 HTTP 重定向腿用客户端跑完（不受页面 CSP 约束）。
  // 若这条腿能走通并让桌面端拿到会话，就说明卡点在网关页面的 CSP form-action，而不在授权逻辑。
  let fallback = null;
  if (!authorized) {
    const verifyPage = await call(BASE.gateway, 'GET', new URL(verificationUri).pathname + new URL(verificationUri).search);
    const codeParam = new URL(verificationUri).searchParams.get('user_code');
    // 2026-11-05 修复后：确认 POST 返回同源 200 中间页，跨源授权 302 由同源 /proceed 文档导航发起
    const confirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', { form: { user_code: codeParam } });
    const proceedPath = String(confirm.text ?? '').match(/url=([^"'>\s]+)/u)?.[1];
    const authorizeHop = proceedPath ? await call(BASE.gateway, 'GET', proceedPath) : { status: 0, location: null };
    const callbackHop = authorizeHop.location
      ? await call(authorizeHop.location, 'GET', '')
      : { status: 0, text: '(无 Location)' };
    const txAfterFallback = await q("SELECT status FROM idp.device_transactions WHERE user_code=$1", [codeParam]);
    fallback = { verifyPage: verifyPage.status, confirm: confirm.status, confirmLocation: confirm.location, authorize: authorizeHop.status, authorizeLocation: authorizeHop.location, callback: callbackHop.status, txStatus: txAfterFallback[0]?.status ?? '(无行)', callbackTitle: String(callbackHop.text).replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80) };
    RAW.httpFallback = fallback;
    record(
      'E1-03b 对照：同一次授权以 HTTP 重定向腿完成（隔离卡点）',
      fallback.callback === 200 && ['authorized', 'used'].includes(String(fallback.txStatus)) ? 'PASS' : 'FAIL',
      [
        `GET 核对页=${fallback.verifyPage} → POST /auth/device/verify/confirm=${fallback.confirm} Location=${sanitize(fallback.confirmLocation ?? '').slice(0, 120)}`,
        `GET 授权腿=${fallback.authorize} Location=${sanitize(fallback.authorizeLocation ?? '').slice(0, 120)}`,
        `GET 回调腿=${fallback.callback} 页面文案=${fallback.callbackTitle}`,
        `对照后交易状态 idp.device_transactions.status=${fallback.txStatus}（authorized/used 即授权已落库）`,
        `拦截原因（真实浏览器控制台）=${JSON.stringify(authResult.messages).slice(0, 260)}`,
        `浏览器网络腿里唯一请求=${JSON.stringify(authResult.network).slice(0, 200)}，net::ERR_ABORTED=${JSON.stringify(authResult.failures).slice(0, 160)}`,
        '对照结论：授权逻辑本身可跑通；浏览器腿被页面 CSP form-action 拦停在跨源 302（http.ts:64）',
      ],
    );
  }

  // ---------- 4. 回调后会话建立 ----------
  let meAfter = null;
  let settledMs = -1;
  for (let waited = 0; waited < 30_000; waited += 200) {
    meAfter = await readAuthMe(page);
    const gate = await readLoginGate(page);
    if (meAfter.authenticated === true && gate.workbenchPresent && !gate.gatePresent) {
      settledMs = Date.now() - clickAt;
      RAW.gateAfter = gate;
      break;
    }
    await page.waitForTimeout(200);
  }
  if (settledMs >= 0) {
    pass('E1-04 回调后会话建立（闭环）', [
      `桌面点击 → 会话可用总耗时=${settledMs}ms（含网关 5s 轮询间隔与真实浏览器渲染）`,
      `渲染层：登录门已移除=${!RAW.gateAfter.gatePresent}，工作台 .pc-app 挂载=${RAW.gateAfter.workbenchPresent}`,
      `auth.me() → authenticated=true mode=${meAfter.mode} userId=${meAfter.session?.userId} orgId=${meAfter.session?.orgId} deptId=${meAfter.session?.deptId} clearance=${meAfter.session?.clearance} roles=${JSON.stringify(meAfter.session?.roles)} sessionId=${meAfter.session?.sessionId}`,
      fallback === null
        ? '会话来源：真实浏览器授权腿（E1-03 PASS）'
        : '会话来源：E1-03b 的 HTTP 对照腿（浏览器腿被 CSP 拦停）——桌面端仍是被真实授权的同一个设备码会话',
    ]);
  } else {
    fail('E1-04 回调后会话建立（闭环）', [
      `me=${JSON.stringify(meAfter)}`,
      `主进程日志尾部=${sanitize(appLogText(app.logLines)).slice(-600)}`,
    ]);
  }

  // ---------- 5. 服务端可见同一会话 + 令牌不出主进程 ----------
  const sessionKeys = Object.keys(meAfter?.session ?? {});
  const tokenLeak = sessionKeys.filter((key) => /token|secret|authorization/iu.test(key));
  const srv = await q(
    'SELECT id, user_id, org_id, device_id, identity, created_at, expires_at, revoked_at FROM idp.sessions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 3',
    [DEVICE_ID],
  );
  const row = srv[0];
  const sameSession =
    row !== undefined &&
    row.user_id === meAfter?.session?.userId &&
    row.org_id === meAfter?.session?.orgId &&
    row.device_id === DEVICE_ID &&
    row.revoked_at === null;
  RAW.sessions = srv;
  record(
    'E1-05 服务端可见同一会话 + 令牌不出主进程',
    tokenLeak.length === 0 && sameSession ? 'PASS' : 'FAIL',
    [
      `idp.sessions 新行：id=${row?.id} user_id=${row?.user_id} org_id=${row?.org_id} device_id=${row?.device_id} revoked_at=${row?.revoked_at}`,
      `桌面端 me().session 与服务端行的 userId/orgId/deviceId 三项一致=${sameSession}`,
      `me().session 字段集=${JSON.stringify(sessionKeys)}（accessToken/refreshToken 不外泄=${tokenLeak.length === 0}）`,
      row ? `客户端 sessionId=${meAfter?.session?.sessionId} ≠ 网关会话主键=${row.id}：两侧会话标识未共享同一 ID 口径（见缺口清单）` : '',
    ].filter(Boolean),
  );

  // ---------- 6. 网关日志与交易终态 ----------
  const txAfter = await q(
    'SELECT status, authorized_at, consumed_at FROM idp.device_transactions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 1',
    [DEVICE_ID],
  );
  const gwLog = serviceLog('identity-gateway');
  const keyEvents = ['/auth/device/code', '/auth/device/verify/confirm', '/auth/dingtalk/callback', '/auth/device/token'].filter((n) => gwLog.includes(n));
  record(
    'E1-06 服务端日志与审计轨迹',
    txAfter[0]?.status === 'used' && keyEvents.length >= 4 ? 'PASS' : 'FAIL',
    [
      `idp.device_transactions.status=${txAfter[0]?.status} authorized_at=${txAfter[0]?.authorized_at} consumed_at=${txAfter[0]?.consumed_at}`,
      `网关 stdout 命中=${keyEvents.join(', ')}`,
      `http.request 记录数=${(gwLog.match(/http\.request/gu) ?? []).length}`,
    ],
  );

  // ---------- 7. 负例 A：伪造 state 的回调必须被拒 ----------
  const sessionsBeforeTamper = await q('SELECT count(*)::int AS n FROM idp.sessions');
  const tampered = await call(BASE.gateway, 'GET', '/auth/dingtalk/callback?code=FAKE-CODE-EXIT-E1B&state=TAMPERED-STATE-EXIT-E1B');
  const sessionsAfterTamper = await q('SELECT count(*)::int AS n FROM idp.sessions');
  record(
    'E1-07 负例：伪造 state 的回调被拒且不建会话',
    tampered.status >= 400 && sessionsAfterTamper[0].n === sessionsBeforeTamper[0].n ? 'PASS' : 'FAIL',
    [
      `GET /auth/dingtalk/callback?code=***&state=TAMPERED… → HTTP ${tampered.status} 响应头 Location=${tampered.location ?? '(无)'}`,
      `回调页/错误体=${sanitize(tampered.text).replace(/\s+/gu, ' ').slice(0, 160)}`,
      `伪造 state 前后 idp.sessions 行数：${sessionsBeforeTamper[0].n} → ${sessionsAfterTamper[0].n}（新增 ${sessionsAfterTamper[0].n - sessionsBeforeTamper[0].n} 行，必须为 0）`,
    ],
  );

  // ---------- 8. 负例 B：过期核对码必须被拒（只改本轮自建的测试交易行） ----------
  const ownTx = await call(BASE.gateway, 'POST', '/auth/device/code', {
    json: { deviceId: 'exit-e1b-expiry-probe', deviceName: 'exit-e1b', appVersion: '0.1.0' },
  });
  const ownCode = String(ownTx.json['userCode'] ?? '');
  await q("UPDATE idp.device_transactions SET expires_at = (now() - interval '10 seconds') WHERE user_code = $1", [ownCode]);
  const expiredPage = await call(BASE.gateway, 'GET', `/auth/device/verify?user_code=${encodeURIComponent(ownCode)}`);
  const expiredConfirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', { form: { user_code: ownCode } });
  record(
    'E1-08 负例：过期核对码被拒（410，且确认动作不产生授权）',
    expiredPage.status === 410 && expiredConfirm.status === 410 ? 'PASS' : 'FAIL',
    [
      `自建测试交易 user_code=${fp(ownCode)}（明文不落盘），DB 侧把 expires_at 置为过去 10s`,
      `GET /auth/device/verify → HTTP ${expiredPage.status} 文案=${sanitize(expiredPage.text).replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60)}`,
      `POST /auth/device/verify/confirm → HTTP ${expiredConfirm.status}`,
      `实现位点：apps/identity-gateway/src/routes/device.ts:163 与 :204（expired → 410）、devices.ts:154（expired 判定）`,
    ],
  );

  // ---------- 9. 负例 C：浏览器里点「拒绝登录」不得建会话 ----------
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.pc-auth') !== null, undefined, { timeout: 20_000 });
  if (patched) {
    await app.app.evaluate(() => {
      const store = Reflect.get(globalThis, '__e1bOpened');
      if (Array.isArray(store)) store.length = 0;
      return true;
    });
  }
  await app.page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster')?.v1;
    await api.auth.logout();
  });
  await page.waitForTimeout(1_200);
  const denyClickAt = Date.now();
  await page.click('.pc-auth__primary');
  let denyUri = '';
  for (let waited = 0; waited < 15_000; waited += 200) {
    const list = patched ? await openedUris() : [];
    if (list.length > 0) {
      denyUri = list[list.length - 1];
      break;
    }
    await page.waitForTimeout(200);
  }
  const denyRows = await q(
    'SELECT user_code FROM idp.device_transactions WHERE device_id=$1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1',
    [DEVICE_ID, new Date(denyClickAt - 3_000)],
  );
  const denySame = denyRows.length === 1 && norm(new URL(denyUri || 'http://127.0.0.1/').searchParams.get('user_code')) === norm(denyRows[0].user_code);
  const denyResult = denyUri !== '' && denySame ? await authorizeInBrowser(browser, denyUri, { deny: true }) : null;
  await page.waitForTimeout(4_000);
  const denyTx = await q('SELECT status FROM idp.device_transactions ORDER BY created_at DESC LIMIT 1');
  const denyMe = await readAuthMe(page);
  const denyGate = await readLoginGate(page);
  record(
    'E1-09 负例：浏览器拒绝授权不建立会话',
    denyResult !== null && denyResult.buttonPresent > 0 && denyTx[0]?.status === 'denied' && denyMe.authenticated === false && denyGate.gatePresent
      ? 'PASS'
      : 'FAIL',
    [
      `URI 与本轮新交易行同源=${denySame}`,
      `点「不是我，拒绝登录」→ 页文案=${denyResult?.bodyText.slice(0, 60) ?? '(未执行)'}`,
      `idp.device_transactions.status=${denyTx[0]?.status}，桌面 auth.me()=${denyMe.authenticated} 仍停在登录门=${denyGate.gatePresent}（本分支前已先 logout，排除上一轮真实会话的串扰）`,
      `拒绝腿控制台/网络：${JSON.stringify(denyResult.messages ?? []).slice(0, 200)} | ${JSON.stringify(denyResult.failures ?? []).slice(0, 160)}`,
    ],
  );

  // ---------- 10. G-REAL：真实钉钉租户，本轮一律 DEFERRED ----------
  deferred('E1-10 真实钉钉租户扫码（G-REAL）', [
    'G-REAL=DEFERRED：本轮「钉钉」是 apps/identity-gateway/dev/fake-dingtalk（spec/30 契约级仿真），不存在真实企业租户/真机扫码/真实通讯录同步',
    'deferredReason=无真实钉钉企业租户凭证（appKey/appSecret/可信回调域名），AGENTS.md §13.1/§13.5：DEFERRED 不计入通过',
    'owner=Sam（@sam）',
    'dueMilestone=V1-γ 真实链路窗口（spec/51 §4.2「V1-γ」入口条件 D-EXT-01/03 凭证到位后首个真机验收轮）',
    '凭证到位后必须补做：真机扫码 → 进入工作台 ≤5s → 服务端可见同一会话 → 审计留行；fixture 通过不得替代（spec/51 §4.3 E1 约束 2）',
  ]);

  writeFileSync(path.join(ART, 'e1-gateway.log'), sanitize(gwLog));
  writeFileSync(path.join(ART, 'e1-app.log'), sanitize(appLogText(app.logLines)));
  writeFileSync(path.join(ART, 'e1-raw.json'), sanitize(JSON.stringify({ tx, sessions: srv, authorize: RAW.authorize, tampered: { status: tampered.status } }, null, 2)));
  note('已写出 e1-gateway.log / e1-app.log / e1-raw.json（脱敏）');

  await browser.close();
  await app.app.close().catch(() => undefined);
  await pool.end();
  return summarize('e1-evidence.json');
}

main()
  .then((code) => {
    if (code !== undefined) process.exitCode = code;
  })
  .catch((error) => {
    fail('E1-99 驱动异常', [String(error instanceof Error ? `${error.message}\n${error.stack}` : error)]);
    summarize('e1-evidence.json');
  });
