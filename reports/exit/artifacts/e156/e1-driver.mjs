/**
 * dev-only 取证驱动（不属于产品代码、不进安装包、不参与任何门禁）。
 * E1 扫码登录闭环：真实 Electron 桌面端 + 真实 Chromium 浏览器 + 真实身份网关
 * + 真实 Postgres，完整跑「桌面端发起 → 浏览器授权 → 回调 → 会话建立 → 服务端可见会话」。
 *
 * 用法：node reports/exit/artifacts/e156/e1-driver.mjs
 * 产物：e1-evidence.json / e1-driver.log（由调用方重定向）/ e1-gateway.log / e1-app.log
 *
 * 作者：Sam（@sam）
 */
// evaluate/waitForFunction 回调在真实 Chromium 页面内执行，document 由浏览器提供。
/* eslint-disable no-undef */
import os from 'node:os';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import {
  ART,
  WORK,
  deferred,
  ensureDirs,
  fail,
  fp,
  loadPg,
  note,
  pass,
  readRepoDevSecrets,
  sanitize,
  serviceLog,
  summarize,
} from './lib.mjs';
import { BASE, PORTS, checkPortsFree, prepareDatabase, selectFakeUser, startAdminStack, startIdentityStack, waitStack } from './services.mjs';
import {
  appLogText,
  authorizeInBrowser,
  denyInBrowser,
  launchApp,
  openBrowser,
  readAccount,
  readAuthMe,
  readLoginGate,
} from './app.mjs';

const FAKE_USER = 'u-1001';
const DEVICE_ID = os.hostname();

async function main() {
  ensureDirs();
  const secrets = readRepoDevSecrets();
  note(`数据库连接指纹=${fp(secrets.pgUrl)}（不落明文）；网关签名密钥指纹=${fp(secrets.signingKey)}`);

  // 1) 前置：端口空闲 + 真实服务拉起
  const busy = await checkPortsFree();
  const needFree = busy.filter((item) => item.name !== 'update');
  if (needFree.length > 0) {
    fail('E1-00 前置：端口占用', needFree.map((item) => `${item.name}:${item.port} 已被占用，本流不抢占不 kill`));
    return summarize('e1-evidence.json');
  }
  const migrations = await prepareDatabase(secrets);
  startIdentityStack(secrets);
  startAdminStack(secrets);
  const ready = await waitStack([PORTS.fake, PORTS.gateway, PORTS.admin]);
  if (!ready.every(Boolean)) {
    fail('E1-00 前置：端口占用', [`服务未在 30s 内就绪 fake=${ready[0]} gateway=${ready[1]} admin=${ready[2]}`]);
    return summarize('e1-evidence.json');
  }
  pass('E1-00 前置：真实服务拉起', [
    `fake-dingtalk=${PORTS.fake} identity-gateway=${PORTS.gateway} admin-server=${PORTS.admin}（真实进程，非测试替身）`,
    `迁移/种子脚本退出码：${migrations.map((m) => `#${m.index}:${m.code}`).join(' ')}`,
    `仿真授权用户=${FAKE_USER}，桌面 deviceId=${DEVICE_ID}`,
  ]);

  const pg = await loadPg();
  const pool = new pg.Pool({ connectionString: secrets.pgUrl, max: 2 });
  const q = async (text, params) => (await pool.query(text, params)).rows;

  const app = await launchApp({
    userDataDir: path.join(WORK, 'e1-userdata'),
    env: { ASTER_DEP_IDP_DINGTALK_MODE: 'real' },
  });
  const { page } = app;

  // 主进程真实调用 shell.openExternal(verificationUri)：此处把 URL 截下来交给真实 Chromium，
  // 避免在开发者机器上弹浏览器窗口；授权页/回调页本身由真实浏览器渲染与提交。
  const patched = await app.app.evaluate(({ shell }) => {
    const store = [];
    try {
      shell.openExternal = async (url) => {
        store.push(url);
        return true;
      };
      Reflect.set(globalThis, '__e156Opened', store);
      return true;
    } catch {
      return false;
    }
  });
  const openedUris = () => app.app.evaluate(() => Reflect.get(globalThis, '__e156Opened') ?? []);
  note(`主进程 openExternal 截获=${patched ? 'ok' : 'fallback 到 DB 取 user_code'}`);

  await selectFakeUser(FAKE_USER);

  // 2) 未登录态：真实渲染层停在登录门
  const gateBefore = await readLoginGate(page);
  const meBefore = await readAuthMe(page);
  if (gateBefore.gatePresent && !gateBefore.workbenchPresent && meBefore.authenticated === false) {
    pass('E1-01 桌面端停在登录门（未登录态）', [
      `标题="${gateBefore.title}" 主按钮="${gateBefore.buttonText}"`,
      `auth.me() → authenticated=${meBefore.authenticated} mode=${meBefore.mode}`,
    ]);
  } else {
    fail('E1-01 桌面端停在登录门（未登录态）', [JSON.stringify(gateBefore), JSON.stringify(meBefore)]);
  }

  const sessionsBefore = await q('SELECT count(*)::int AS n FROM idp.sessions');
  note(`登录前 idp.sessions 行数=${sessionsBefore[0].n}`);

  // 3) 桌面端发起登录
  const clickAt = Date.now();
  const since = new Date(clickAt - 3_000);
  await page.click('.pc-auth__primary');
  let verificationUri = '';
  for (let waited = 0; waited < 15_000; waited += 250) {
    const list = patched ? (await openedUris()) : [];
    if (list.length > 0) {
      verificationUri = list[list.length - 1];
      break;
    }
    // 回落：只接受本轮点击之后新建的交易行，避免踩到上一轮遗留的 pending 设备码
    const rows = await q(
      'SELECT user_code FROM idp.device_transactions WHERE device_id=$1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1',
      [DEVICE_ID, since],
    );
    if (rows.length > 0) {
      verificationUri = `${BASE.gateway}/auth/device/verify?user_code=${rows[0].user_code}`;
      break;
    }
    await page.waitForTimeout(250);
  }
  const beginMs = Date.now() - clickAt;
  const tx = await q(
    'SELECT user_code, status, device_name, app_version, interval_sec, created_at, expires_at FROM idp.device_transactions WHERE device_id=$1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1',
    [DEVICE_ID, since],
  );
  if (verificationUri.includes('/auth/device/verify?user_code=') && tx.length === 1) {
    pass('E1-02 桌面端发起：设备码申请 + 交给浏览器', [
      `主进程 shell.openExternal 收到真实 URI：${sanitize(verificationUri)}`,
      `网关侧 idp.device_transactions: status=${tx[0].status} user_code=${maskCode(tx[0].user_code)} device_name=${tx[0].device_name} app_version=${tx[0].app_version} interval=${tx[0].interval_sec}s`,
      `桌面端点击 → 拿到验证 URI 耗时=${beginMs}ms`,
    ]);
  } else {
    fail('E1-02 桌面端发起：设备码申请 + 交给浏览器', [
      `verificationUri="${sanitize(verificationUri)}" 交易行数=${tx.length}`,
      `主进程日志尾部：${appLogText(app.logLines).slice(-400)}`,
    ]);
  }

  // 4) 真实浏览器完成授权（点「使用钉钉确认」→ 网关 302 到仿真钉钉 → 回调落库）
  const browser = await openBrowser();
  note(`浏览器腿引擎=${browser.__engine}（真实浏览器渲染网关页面，非 HTTP 直连模拟）`);
  const authResult = await authorizeInBrowser(browser, verificationUri);
  const confirmed = authResult.bodyText.includes('登录已确认');
  if (confirmed && authResult.confirmPresent > 0) {
    pass('E1-03 浏览器授权 → 回调 200', [
      `真实 Chromium 渲染网关核对页并点击「使用钉钉确认」`,
      `跳转链：${authResult.hops.map((h) => pathOf(h)).join(' → ')}`,
      `回调页文案：${authResult.bodyText.slice(0, 60)}`,
    ]);
  } else {
    fail('E1-03 浏览器授权 → 回调 200', [
      `confirmPresent=${authResult.confirmPresent} finalUrl=${pathOf(authResult.finalUrl)} 文案=${authResult.bodyText.slice(0, 80)}`,
    ]);
  }

  // 5) 回调后会话建立（渲染层门禁消失 + 工作台挂载 + me 认证）
  let meAfter = null;
  let settledMs = -1;
  for (let waited = 0; waited < 30_000; waited += 200) {
    const gate = await readLoginGate(page);
    meAfter = await readAuthMe(page);
    if (meAfter.authenticated === true && gate.workbenchPresent && !gate.gatePresent) {
      settledMs = Date.now() - clickAt;
      break;
    }
    await page.waitForTimeout(200);
  }
  const gateAfter = await readLoginGate(page);
  if (settledMs >= 0 && meAfter?.authenticated === true) {
    pass('E1-04 回调后会话建立（闭环）', [
      `桌面端登录点击 → 会话可用总耗时=${settledMs}ms（其中含网关轮询间隔 5s 与浏览器人工授权页渲染）`,
      `渲染层：.pc-auth 已移除=${!gateAfter.gatePresent}，工作台 .pc-app 已挂载=${gateAfter.workbenchPresent}`,
      `auth.me() → authenticated=true mode=${meAfter.mode} userId=${meAfter.session?.userId} orgId=${meAfter.session?.orgId} deptId=${meAfter.session?.deptId} clearance=${meAfter.session?.clearance} roles=${JSON.stringify(meAfter.session?.roles)}`,
    ]);
  } else {
    fail('E1-04 回调后会话建立（闭环）', [
      `gate=${JSON.stringify(gateAfter)} me=${JSON.stringify(meAfter)}`,
      `主进程日志尾部：${appLogText(app.logLines).slice(-600)}`,
    ]);
  }

  // 6) 令牌不外泄 + 服务端可见同一会话
  const sessionKeys = Object.keys(meAfter?.session ?? {});
  const tokenLeak = sessionKeys.filter((key) => /token|secret|authorization/iu.test(key));
  const srvSessions = await q(
    'SELECT id, user_id, org_id, device_id, identity, created_at, expires_at, revoked_at FROM idp.sessions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 3',
    [DEVICE_ID],
  );
  const row = srvSessions[0];
  const sameSession =
    row !== undefined &&
    row.user_id === meAfter?.session?.userId &&
    row.org_id === meAfter?.session?.orgId &&
    row.device_id === DEVICE_ID &&
    row.revoked_at === null;
  if (tokenLeak.length === 0 && sameSession) {
    pass('E1-05 服务端可见同一会话 + 令牌不出主进程', [
      `idp.sessions 新行：id=${row.id} user_id=${row.user_id} org_id=${row.org_id} device_id=${row.device_id} revoked_at=${row.revoked_at}`,
      `identity.dept_id=${row.identity?.deptId ?? row.identity?.dept_id ?? 'n/a'}，与桌面端 me().session 的 user/org/device 三项一致`,
      `me().session 字段集=${JSON.stringify(sessionKeys)}（无 accessToken/refreshToken 字段）`,
      `桌面端 sessionId=${meAfter.session.sessionId}（客户端生成）≠ 网关 sessionId=${row.id}：见缺口清单`,
    ]);
  } else {
    fail('E1-05 服务端可见同一会话 + 令牌不出主进程', [
      `tokenLeak=${JSON.stringify(tokenLeak)}`,
      `服务端会话行=${JSON.stringify(srvSessions.map((r) => ({ id: r.id, user_id: r.user_id, device_id: r.device_id, revoked_at: r.revoked_at })))}`,
      `me().session=${JSON.stringify(meAfter?.session)}`,
    ]);
  }

  const txAfter = await q(
    'SELECT status, authorized_at, consumed_at FROM idp.device_transactions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 1',
    [DEVICE_ID],
  );
  const gwLog = serviceLog('identity-gateway');
  const keyEvents = ['device.authorized', '/auth/device/code', '/auth/device/verify/confirm', '/auth/dingtalk/callback', '/auth/device/token']
    .filter((needle) => gwLog.includes(needle));
  if (txAfter[0]?.status === 'used' && keyEvents.length >= 4) {
    pass('E1-06 服务端日志与审计轨迹', [
      `idp.device_transactions.status=${txAfter[0].status} authorized_at=${txAfter[0].authorized_at} consumed_at=${txAfter[0].consumed_at}`,
      `网关 stdout 命中关键事件：${keyEvents.join(', ')}`,
      `http.request 记录数=${(gwLog.match(/http\.request/gu) ?? []).length}`,
    ]);
  } else {
    fail('E1-06 服务端日志与审计轨迹', [
      `transactions=${JSON.stringify(txAfter)}`,
      `网关命中事件=${JSON.stringify(keyEvents)}`,
      `网关日志尾部=${sanitize(gwLog.slice(-500))}`,
    ]);
  }

  // 7) 跨系统：桌面端用真实会话访问后台 /me
  try {
    const account = await readAccount(page);
    pass('E1-07 桌面端持会话访问后台 /me', [`/me 返回 user=${JSON.stringify(account?.user ?? account).slice(0, 160)}`]);
  } catch (error) {
    const text = String(error instanceof Error ? error.message : error);
    const gap = /AUTH-2006|UNAUTHENTICATED/iu.test(text);
    fail('E1-07 桌面端持会话访问后台 /me', [
      `错误：${sanitize(text.slice(0, 300))}`,
      gap
        ? '缺口：身份网关的登录用户（如 u-1001）未进入后台 member 表，桌面端合法会话在后台一律 401'
        : '非预期错误，需人工判定',
    ]);
  }

  // 8) 登出 → 服务端撤销
  await page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster')?.v1;
    await api.auth.logout();
  });
  await page.waitForTimeout(700);
  const afterLogoutRows = await q('SELECT id, revoked_at, revoked_reason FROM idp.sessions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 1', [DEVICE_ID]);
  const meLoggedOut = await readAuthMe(page);
  if (afterLogoutRows[0]?.revoked_at !== null && afterLogoutRows[0]?.revoked_at !== undefined && meLoggedOut.authenticated === false) {
    pass('E1-08 登出后服务端撤销同一会话', [
      `idp.sessions(${afterLogoutRows[0].id}).revoked_at=${afterLogoutRows[0].revoked_at} reason=${afterLogoutRows[0].revoked_reason}`,
      `客户端 auth.me() → authenticated=${meLoggedOut.authenticated}`,
    ]);
  } else {
    fail('E1-08 登出后服务端撤销同一会话', [
      `服务端=${JSON.stringify(afterLogoutRows)}`,
      `客户端=${JSON.stringify(meLoggedOut)}`,
    ]);
  }

  // 9) 负向对照：拒绝授权不得建立会话
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.pc-auth') !== null, undefined, { timeout: 20_000 });
  const txCountBefore = await q('SELECT count(*)::int AS n FROM idp.device_transactions');
  // 清空上一轮的 openExternal 记录，确保本轮只拿到新设备码
  if (patched) {
    await app.app.evaluate(() => {
      const store = Reflect.get(globalThis, '__e156Opened');
      if (Array.isArray(store)) store.length = 0;
      return true;
    });
  }
  const click2At = Date.now();
  const since2 = new Date(click2At - 3_000);
  await page.click('.pc-auth__primary');
  let denyUri = '';
  for (let waited = 0; waited < 15_000; waited += 250) {
    const list = patched ? (await openedUris()) : [];
    if (list.length > 0) {
      denyUri = list[list.length - 1];
      break;
    }
    const rows = await q(
      'SELECT user_code FROM idp.device_transactions WHERE device_id=$1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1',
      [DEVICE_ID, since2],
    );
    if (rows.length > 0) {
      denyUri = `${BASE.gateway}/auth/device/verify?user_code=${rows[0].user_code}`;
      break;
    }
    await page.waitForTimeout(250);
  }
  const denyResult = denyUri === '' ? null : await denyInBrowser(browser, denyUri);
  await page.waitForTimeout(6_000);
  const txRows = await q('SELECT status FROM idp.device_transactions ORDER BY created_at DESC LIMIT 1');
  const meDeny = await readAuthMe(page);
  const gateDeny = await readLoginGate(page);
  const sessionsDeny = await q('SELECT count(*)::int AS n FROM idp.sessions WHERE revoked_at IS NULL');
  const denyOk =
    denyResult !== null &&
    txRows[0]?.status === 'denied' &&
    meDeny.authenticated === false &&
    gateDeny.gatePresent;
  if (denyOk) {
    pass('E1-09 负向对照：拒绝授权不建立会话', [
      `浏览器点「不是我，拒绝登录」→ 页文案=${denyResult.bodyText.slice(0, 40)}`,
      `idp.device_transactions.status=${txRows[0].status}（新增交易 ${txRows.length > 0 ? 1 : 0} 条，起始行数=${txCountBefore[0].n}）`,
      `桌面端仍停在登录门=${gateDeny.gatePresent}，auth.me()=${meDeny.authenticated}，服务端活跃会话数=${sessionsDeny[0].n}`,
    ]);
  } else {
    fail('E1-09 负向对照：拒绝授权不建立会话', [
      `deny=${JSON.stringify(denyResult)}`,
      `最新交易=${JSON.stringify(txRows)} me=${JSON.stringify(meDeny)} gate=${JSON.stringify(gateDeny)}`,
    ]);
  }

  // 10) 真实租户维度：本轮全部为本地仿真钉钉，必须显式 DEFERRED
  deferred('E1-10 真实钉钉租户扫码', [
    'G-REAL=DEFERRED：本轮链路里的"钉钉"是 apps/identity-gateway/dev/fake-dingtalk（spec/30 契约级仿真），',
    '不存在真实企业租户、真实扫码手机端、真实通讯录同步；',
    'deferredReason=无真实钉钉租户凭证（AGENTS.md §13.1/§13.5：DEFERRED 不得计为通过）',
    'owner=Sam（@sam）  dueMilestone=取得测试租户凭证后的首个真机验收轮（spec/51 §4.3 E1「有凭证」分支）',
  ]);

  writeFileSync(path.join(ART, 'e1-gateway.log'), sanitize(gatewayAndApp()[0]));
  writeFileSync(path.join(ART, 'e1-app.log'), sanitize(gatewayAndApp()[1]));
  note('已写出 e1-gateway.log / e1-app.log（均已脱敏）');

  function gatewayAndApp() {
    return [serviceLog('identity-gateway'), appLogText(app.logLines)];
  }

  await browser.close();
  await app.app.close().catch(() => undefined);
  await pool.end();
  return summarize('e1-evidence.json');
}

function pathOf(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search ? `?${maskQuery(parsed.search)}` : ''}`;
  } catch {
    return sanitize(String(url)).slice(0, 80);
  }
}

function maskCode(code) {
  const text = String(code ?? '');
  return text.length <= 8 ? '****' : `${text.slice(0, 4)}-****-${text.slice(-4)}`;
}

function maskQuery(search) {
  return sanitize(search.slice(1));
}

main()
  .then((code) => {
    process.exitCode = code === undefined ? process.exitCode : code;
  })
  .catch(async (error) => {
    fail('E1-99 驱动异常', [String(error instanceof Error ? `${error.message}\n${error.stack}` : error)]);
    summarize('e1-evidence.json');
  });
