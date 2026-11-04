/**
 * dev-only 取证探针（不属于产品代码、不进安装包、不参与任何门禁）。
 * 目的：定位 E1 缺口 3「桌面 aster.v1.account.get → ASTER-INTERNAL」的归属侧。
 * 做法：用真实设备码流程拿到 access token（与桌面拿到的同一类凭证），
 * 再分别按桌面代码的拼法（base + '/me'）与契约拼法（base + '/api/v1' + '/me'）打 admin-server。
 * 产物：e1c-account-probe.json（脱敏，只落指纹与状态码）。
 *
 * 用法：node reports/exit/artifacts/e156/e1c-account-probe.mjs
 * 作者：Sam（@sam）
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { ART, call, ensureDirs, fp, killAll, loadPg, note, readRepoDevSecrets } from './lib.mjs';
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

const OUT = [];
const RAW = {};

function line(text) {
  OUT.push(text);
  process.stdout.write(`      ${text}\n`);
}

async function deviceFlow(userId) {
  await selectFakeUser(userId);
  const created = await call(BASE.gateway, 'POST', '/auth/device/code', {
    json: { deviceId: `probe-${userId}`, deviceName: 'E1c 探针', appVersion: '0.1.0' },
  });
  if (created.status !== 200) throw new Error(`设备码创建失败：${created.status}`);
  const deviceCode = String(created.json['deviceCode']);
  const userCode = String(created.json['userCode']);
  const confirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', {
    form: { user_code: userCode },
  });
  const proceedPath = String(confirm.text).match(/url=([^"'>\s]+)/u)?.[1];
  if (confirm.status !== 200 || proceedPath === undefined) {
    throw new Error(`确认腿未受理：${confirm.status}`);
  }
  const proceed = await call(BASE.gateway, 'GET', proceedPath);
  // proceed/fake 的 Location 均为绝对 URL：lib.call 是 base+route 直拼，所以这里 base 传空串
  const authorize = await call('', 'GET', proceed.location ?? '');
  const callback = await call('', 'GET', authorize.location ?? '');
  if (callback.status !== 200) throw new Error(`回调未成功：${callback.status}`);
  const polled = await call(BASE.gateway, 'POST', '/auth/device/token', { json: { deviceCode } });
  const tokens = polled.json['tokens'];
  if (polled.status !== 200 || tokens === undefined) {
    throw new Error(`轮询未授权：${polled.status}`);
  }
  return { accessToken: String(tokens['accessToken']), body: polled.json };
}

async function main() {
  ensureDirs();
  const busy = await checkPortsFree();
  if (busy.length > 0) {
    process.stdout.write(`端口被占用，直接阻断（不抢占）：${JSON.stringify(busy)}\n`);
    process.exitCode = 2;
    return;
  }
  const secrets = readRepoDevSecrets();
  const migrations = await prepareDatabase(secrets);
  note(`迁移/种子退出码=${migrations.map((m) => `${m.index}:${m.code}`).join(' ')}`);
  startIdentityStack(secrets);
  startAdminStack(secrets);
  await waitStack([PORTS.fake, PORTS.gateway, PORTS.admin]);

  const login = await deviceFlow('u-1001');
  const gatewaySessionId = login.body['sessionId'];
  line(
    `设备码流程取到 access token（指纹=${fp(login.accessToken, 8)}），网关下发 sessionId=${gatewaySessionId}`,
  );
  RAW.gatewayTokenKeys = Object.keys(login.body);

  // 网关侧自证：同一 token 复核会话，sessionId 口径与令牌响应一致
  const gwSession = await call(BASE.gateway, 'GET', '/auth/session', { bearer: login.accessToken });
  line(
    `GET ${BASE.gateway}/auth/session（Bearer 复核）→ HTTP ${gwSession.status} sessionId=${gwSession.json['session']?.['sessionId'] ?? gwSession.json['sessionId']}`,
  );
  RAW.gatewaySession = { status: gwSession.status, keys: Object.keys(gwSession.json) };

  // 桌面端现状的拼法：account-host.ts:42 用 `${adminBaseUrl}/me`，而 adminBaseUrl 不含 /api/v1
  const asDesktop = await call(BASE.admin, 'GET', '/me', { bearer: login.accessToken });
  line(
    `按桌面拼法 GET ${BASE.admin}/me（Bearer）→ HTTP ${asDesktop.status} 响应=${JSON.stringify(asDesktop.json).slice(0, 140)}`,
  );
  RAW.desktopStyle = {
    status: asDesktop.status,
    code: asDesktop.json['code'],
    message: asDesktop.json['message'],
  };

  // 契约拼法：与 market-audit.ts:113、admin-console DEFAULT_BASE_URL 一致（带 /api/v1）
  const withPrefix = await call(BASE.admin, 'GET', '/api/v1/me', { bearer: login.accessToken });
  const me = withPrefix.json;
  line(
    `按契约拼法 GET ${BASE.admin}/api/v1/me（Bearer，桌面同一 access token）→ HTTP ${withPrefix.status} 错误码=${me?.['code']} 文案=${me?.['message'] ?? JSON.stringify(Object.keys(me ?? {}))}`,
  );
  RAW.prefixed = {
    status: withPrefix.status,
    code: me?.['code'],
    message: me?.['message'],
    bodyKeys: Object.keys(me ?? {}),
    userId: me?.['user']?.['userId'],
  };

  // 对照 A：同端点用后台自己的 Cookie 会话（u-super 在 public.member 里存在）→ 应 200
  const devLogin = await fetch(`${BASE.admin}/api/v1/auth/dev/session?as=u-super`, {
    redirect: 'manual',
  });
  const cookie = (devLogin.headers.getSetCookie?.()[0] ?? devLogin.headers.get('set-cookie') ?? '')
    .split(';')[0]
    .trim();
  const cookieMe = await call(BASE.admin, 'GET', '/api/v1/me', { headers: { cookie } });
  line(
    `对照 A：同端点带后台 Cookie（u-super，HTTP ${devLogin.status} 发 Cookie）→ HTTP ${cookieMe.status} userId=${cookieMe.json?.['user']?.['userId']} 角色=${JSON.stringify(cookieMe.json?.['user']?.['roles'])}`,
  );
  RAW.cookieControl = {
    devLoginStatus: devLogin.status,
    status: cookieMe.status,
    userId: cookieMe.json?.['user']?.['userId'],
    roles: cookieMe.json?.['user']?.['roles'],
  };

  // 对照 B：桌面用户在后台成员表里到底存不存在（身份域与后台成员域是否同一份主数据）
  const pg = await loadPg();
  const pool = new pg.Pool({ connectionString: secrets.pgUrl, max: 1 });
  const memberRow = await pool.query('SELECT count(*)::int AS n FROM public.member WHERE user_id=$1', [
    login.body['user']?.['userId'] ?? 'u-1001',
  ]);
  const idpRow = await pool.query("SELECT count(*)::int AS n FROM idp.members WHERE user_id=$1", [
    login.body['user']?.['userId'] ?? 'u-1001',
  ]);
  await pool.end();
  line(
    `对照 B：桌面用户 ${login.body['user']?.['userId']} 在 public.member=${memberRow.rows[0].n} 行、在 idp.members=${idpRow.rows[0].n} 行（后台成员主数据与身份目录不同源）`,
  );
  RAW.domainCheck = {
    userId: login.body['user']?.['userId'],
    inPublicMember: memberRow.rows[0].n,
    inIdpMembers: idpRow.rows[0].n,
  };

  const noCredential = await call(BASE.admin, 'GET', '/api/v1/me');
  line(`反例：无凭证的同端点 → HTTP ${noCredential.status} 错误码=${noCredential.json?.['code']}`);
  RAW.noCredential = { status: noCredential.status, code: noCredential.json?.['code'] };

  const clientPrefixBug = asDesktop.status === 404;
  const memberDomainGap = withPrefix.status === 401 && cookieMe.status === 200;
  line(
    `定位结论：①桌面 URL 缺 /api/v1 前缀 → ${clientPrefixBug ? '成立（404 NOT_FOUND，即 account-host.ts:55 的 ASTER-INTERNAL 来源）' : '不成立'}；②修好前缀后仍 401 → ${memberDomainGap ? '成立（后台成员主数据不含身份目录用户，属产品缺口，需决策）' : '不成立'}`,
  );
  RAW.verdict = {
    desktopStyleStatus: asDesktop.status,
    prefixedBearerStatus: withPrefix.status,
    cookieControlStatus: cookieMe.status,
    noCredentialStatus: noCredential.status,
    clientPrefixBug,
    memberDomainGap,
  };
  writeFileSync(path.join(ART, 'e1c-account-probe.json'), `${JSON.stringify(RAW, null, 2)}\n`, 'utf8');
  process.stdout.write(
    `\n探针结论 clientPrefixBug=${clientPrefixBug} memberDomainGap=${memberDomainGap}（原始件已脱敏落 e1c-account-probe.json）\n`,
  );
  process.exitCode = clientPrefixBug && withPrefix.status > 0 ? 0 : 1;
}

main()
  .catch((error) => {
    process.stdout.write(`探针异常：${String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(() => killAll());
