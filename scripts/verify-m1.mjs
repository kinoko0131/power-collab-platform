#!/usr/bin/env node
/**
 * M1 一键验证（本地真 Postgres + 假钉钉 + 身份网关 + 管理服务端 + 扩展宿主）。
 *
 * 只做"证据采集"：每一步打印 PASS/FAIL 与命令、退出码、关键日志行；
 * 不打印"验收通过"这类结论，最终判定由独立审阅方给出。
 *
 * 作者：Sam（@sam）
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const WORK = path.join(tmpdir(), 'powercollab-m1');
const PORTS = { gateway: 8792, fake: 4320, admin: 8788 };
const BASE = {
  gateway: `http://127.0.0.1:${PORTS.gateway}`,
  fake: `http://127.0.0.1:${PORTS.fake}`,
  admin: `http://127.0.0.1:${PORTS.admin}`,
};
const PG_URL =
  process.env['M1_DATABASE_URL'] ?? 'postgresql://power:power_dev_pw@127.0.0.1:55440/powercollab';

const results = [];
const skipped = [];
const children = [];
let summarized = false;

/** 提前返回的分支也必须输出证据汇总，否则"缺步骤"会被误读成"未执行" */
function summarize() {
  if (summarized) return;
  summarized = true;
  const failed = results.filter((item) => !item.ok);
  const passed = results.length - failed.length;
  process.stdout.write(
    `\nM1 证据汇总：${passed} PASS / ${skipped.length} SKIP / ${failed.length} FAIL（共 ${results.length + skipped.length} 段）\n`,
  );
  if (skipped.length > 0) {
    const reasons = [...new Set(skipped.map((item) => item.reason))].join('；');
    process.stdout.write(
      `已跳过 ${skipped.length} 段（原因：${reasons}）：${skipped.map((item) => item.name).join('、')}\n`,
    );
  }
  process.exitCode = failed.length === 0 ? 0 : 1;
}

function record(name, ok, evidence) {
  results.push({ name, ok, evidence });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}\n`);
  for (const line of evidence) process.stdout.write(`      ${line}\n`);
}

/** SKIP 单独计数，绝不并入 PASS：环境不具备时错误码不应由代码逻辑承担 */
function skip(name, reason, evidence) {
  skipped.push({ name, reason });
  process.stdout.write(`SKIP  ${name} — SKIP (no display)\n`);
  for (const line of evidence) process.stdout.write(`      ${line}\n`);
}

/**
 * 无显示环境判定（第一性原理：Electron 建窗必须有图形会话）。
 * CI 变量、远程 SSH、Linux 无 DISPLAY/WAYLAND_DISPLAY、macOS 非 Aqua 管理域均视为 headless。
 */
function detectDisplay() {
  if (process.env['CI'] === 'true' || process.env['CI'] === '1') {
    return { available: false, reason: 'CI 环境（无交互桌面会话）' };
  }
  if (process.env['SSH_CONNECTION'] !== undefined && process.env['SSH_CONNECTION'] !== '') {
    return { available: false, reason: '远程 SSH 会话（无本地图形会话）' };
  }
  if (process.platform === 'linux') {
    if (process.env['DISPLAY'] === undefined && process.env['WAYLAND_DISPLAY'] === undefined) {
      return { available: false, reason: '无 DISPLAY/WAYLAND_DISPLAY（无窗口服务器）' };
    }
    return { available: true, reason: '' };
  }
  if (process.platform === 'darwin') {
    // macOS 图形登录会话落在 Aqua 管理域；Background/System 即无 GUI
    try {
      const manager = execFileSync('launchctl', ['managername'], { encoding: 'utf8' }).trim();
      if (manager !== 'Aqua') {
        return {
          available: false,
          reason: `macOS launchctl managername=${manager || '(空)'}（无图形会话）`,
        };
      }
    } catch {
      return { available: false, reason: 'macOS 无法读取 launchctl managername（无图形会话）' };
    }
  }
  return { available: true, reason: '' };
}

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function startService(name, command, args, env, cwd = ROOT) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdoutText = '';
  child.stderrText = '';
  child.stdout.on('data', (chunk) => (child.stdoutText += chunk));
  child.stderr.on('data', (chunk) => (child.stderrText += chunk));
  child.on('error', (error) => (child.stderrText += `${error.message}\n`));
  children.push({ name, child });
  return child;
}

function waitPort(port, timeoutMs = 20_000) {
  const started = Date.now();
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = createConnection({ port, host: '127.0.0.1' });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) resolve(false);
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function killAll() {
  for (const { child } of children) {
    if (child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // 进程可能已退出
      }
    }
  }
}

async function call(base, method, route, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  let body;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  if (options.form !== undefined) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(options.form).toString();
  }
  if (options.cookie !== undefined) headers['cookie'] = options.cookie;
  if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
  const response = await fetch(`${base}${route}`, { method, headers, body, redirect: 'manual' });
  const text = await response.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = {};
  }
  return {
    status: response.status,
    location: response.headers.get('location'),
    setCookie: response.headers.get('set-cookie'),
    json,
    text,
  };
}

async function login(fakeUserId) {
  await call(BASE.fake, 'POST', '/__fake/user', { json: { userId: fakeUserId } });
  const created = await call(BASE.gateway, 'POST', '/auth/device/code', {
    json: { deviceId: `m1-device-${fakeUserId}`, deviceName: 'M1 验证设备', appVersion: '0.1.0' },
  });
  const deviceCode = String(created.json['deviceCode'] ?? '');
  const userCode = String(created.json['userCode'] ?? '');
  const verifyPage = await call(
    BASE.gateway,
    'GET',
    `/auth/device/verify?user_code=${encodeURIComponent(userCode.toLowerCase())}`,
  );
  const confirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', {
    form: { user_code: userCode },
  });
  // 确认腿是同源 200 中间页（页面 CSP form-action 'self' 禁止表单链跨源 302），
  // 授权跳转由同源 /proceed 端点发起；这里按页面自身给出的目标续接，而不是猜路径。
  const proceedPath = confirm.text.match(/url=([^"'>\s]+)/u)?.[1] ?? null;
  const proceed =
    confirm.status !== 200 || proceedPath === null
      ? { status: confirm.status, location: null }
      : await call(BASE.gateway, 'GET', proceedPath);
  const authorize =
    proceed.location === null || proceed.location === undefined
      ? { status: 0, location: null }
      : await call(proceed.location, 'GET', '');
  const callback =
    authorize.location === null
      ? { status: 0, location: null, text: '' }
      : await call(authorize.location, 'GET', '');
  const polled = await call(BASE.gateway, 'POST', '/auth/device/token', { json: { deviceCode } });
  return {
    verifyStatus: verifyPage.status,
    confirmStatus: confirm.status,
    proceedPath,
    proceedStatus: proceed.status,
    authorizeStatus: authorize.status,
    callbackStatus: callback.status,
    pollStatus: polled.status,
    accessToken: String(polled.json['tokens']?.['accessToken'] ?? ''),
    userId: String(polled.json['user']?.['userId'] ?? ''),
    orgId: String(polled.json['orgId'] ?? ''),
    userCode,
  };
}

/** 审计链创世前驱：与 admin-server domain/audit-chain.ts 保持逐字一致 */
const GENESIS_HASH = '0'.repeat(64);

/**
 * 重算审计链哈希（只读校验，不写入）。
 * 字段顺序即算法：任何顺序调整都必须同步 admin-server 的 canonical()。
 */
function computeAuditHash(prevHash, row) {
  const canonical = JSON.stringify([
    row.eventId,
    row.at,
    row.actorId,
    row.actorName,
    row.actorRole,
    row.orgId,
    row.action,
    row.actionLabel,
    row.targetType,
    row.targetId,
    row.targetLabel,
    row.result,
    row.detail,
    row.traceId,
  ]);
  return createHash('sha256').update(prevHash).update('\u001e').update(canonical).digest('hex');
}

/** 按 seq 升序校验整条链：prevHash 连续且每条 hash 可重算 */
function verifyAuditChain(rows) {
  let previous = GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== previous) return false;
    if (computeAuditHash(previous, row) !== row.hash) return false;
    previous = row.hash;
  }
  return true;
}

/** 直接读 DB 断言产品路径落库；不经过后台补记接口 */
async function readAuditRows() {
  const requireFromAdmin = createRequire(import.meta.url);
  const pgPath = requireFromAdmin.resolve('pg', {
    paths: [path.join(ROOT, 'apps/admin-server')],
  });
  const pg = requireFromAdmin(pgPath);
  const pool = new pg.Pool({ connectionString: PG_URL });
  try {
    const result = await pool.query(`SELECT seq, event_id AS "eventId", at,
      actor_id AS "actorId", actor_name AS "actorName", actor_role AS "actorRole",
      org_id AS "orgId", action, action_label AS "actionLabel", target_type AS "targetType",
      target_id AS "targetId", target_label AS "targetLabel", result, detail,
      trace_id AS "traceId", prev_hash AS "prevHash", hash
      FROM audit_event ORDER BY seq ASC`);
    return result.rows;
  } finally {
    await pool.end();
  }
}

async function main() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });

  // 1) 桌面端与扩展宿主构建
  const desktopBuild = await run('pnpm', ['build:desktop'], { env: { ASTER_ENV: 'development' } });
  const mainFile = path.join(ROOT, 'apps/desktop/dist/main/index.cjs');
  const desktopMain = existsSync(mainFile)
    ? mainFile
    : path.join(ROOT, 'apps/desktop/dist/main/index.js');
  record('1. 桌面端三层构建', desktopBuild.code === 0 && existsSync(desktopMain), [
    `$ pnpm build:desktop -> exit ${desktopBuild.code}`,
    `main 产物: ${path.relative(ROOT, desktopMain)} (${existsSync(desktopMain) ? '存在' : '缺失'})`,
    ...desktopBuild.stderr
      .split('\n')
      .filter((line) => line.trim() !== '')
      .slice(-3),
  ]);

  // 2) 数据库迁移与种子
  const gatewayEnv = {
    ASTER_ENV: 'development',
    ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
    IDP_DATABASE_URL: PG_URL,
    IDP_TOKEN_SIGNING_KEY: 'local-dev-signing-key-0123456789abcdef',
    IDP_PUBLIC_BASE_URL: BASE.gateway,
    IDP_PORT: String(PORTS.gateway),
    IDP_HOST: '127.0.0.1',
    IDP_DINGTALK_AUTH_BASE_URL: BASE.fake,
    IDP_DINGTALK_API_BASE_URL: BASE.fake,
    IDP_DINGTALK_CORP_BASE_URL: BASE.fake,
    FAKE_DINGTALK_PORT: String(PORTS.fake),
  };
  const gatewayMigrate = await run(
    'pnpm',
    ['--filter', '@powercollab/identity-gateway', 'migrate'],
    {
      env: gatewayEnv,
    },
  );
  const gatewaySeed = await run(
    'pnpm',
    ['--filter', '@powercollab/identity-gateway', 'seed:demo'],
    {
      env: gatewayEnv,
    },
  );
  const adminMigrate = await run('pnpm', ['--filter', '@powercollab/admin-server', 'migrate'], {
    env: { DATABASE_URL: PG_URL },
  });
  // 种子非严格幂等：已有会话时会撞外键；开发库上允许"已有数据"路径
  const adminSeed = await run('pnpm', ['--filter', '@powercollab/admin-server', 'seed'], {
    env: { DATABASE_URL: PG_URL, NODE_ENV: 'development' },
  });
  record('2. 真 Postgres 迁移与种子', gatewayMigrate.code === 0 && adminMigrate.code === 0, [
    `$ identity-gateway migrate -> exit ${gatewayMigrate.code}`,
    `$ identity-gateway seed:demo -> exit ${gatewaySeed.code}`,
    `$ admin-server migrate -> exit ${adminMigrate.code}`,
    `$ admin-server seed -> exit ${adminSeed.code}${adminSeed.code === 0 ? '' : '（开发库已有会话，按已有种子继续）'}`,
    `PG: ${PG_URL.replace(/\/\/[^@]+@/u, '//***@')}`,
    ...gatewayMigrate.stderr
      .split('\n')
      .filter((line) => line.trim() !== '')
      .slice(-2),
  ]);

  // 3) 拉起假钉钉 + 网关 + 管理端
  const gatewayDir = path.join(ROOT, 'apps/identity-gateway');
  startService(
    'fake-dingtalk',
    'node',
    ['--import', './src/ts-resolve.mjs', 'dev/fake-dingtalk/server.ts'],
    gatewayEnv,
    gatewayDir,
  );
  startService(
    'identity-gateway',
    'pnpm',
    ['--filter', '@powercollab/identity-gateway', 'start'],
    gatewayEnv,
  );
  startService('admin-server', 'pnpm', ['--filter', '@powercollab/admin-server', 'start'], {
    DATABASE_URL: PG_URL,
    NODE_ENV: 'development',
    ADMIN_SERVER_PORT: String(PORTS.admin),
    ADMIN_DEV_LOGIN: '1',
    ADMIN_DEV_LOGIN_USERS: 'u-super,u-aud,u-user',
    // 市场审计上报端点向网关复核桌面端 access token
    IDP_GATEWAY_BASE_URL: BASE.gateway,
  });
  const fakeReady = await waitPort(PORTS.fake);
  const gatewayReady = await waitPort(PORTS.gateway);
  const adminReady = await waitPort(PORTS.admin);
  record('3. 三个本地服务可达', fakeReady && gatewayReady && adminReady, [
    `fake-dingtalk :${PORTS.fake} -> ${fakeReady ? 'reachable' : 'timeout'}`,
    `identity-gateway :${PORTS.gateway} -> ${gatewayReady ? 'reachable' : 'timeout'}`,
    `admin-server :${PORTS.admin} -> ${adminReady ? 'reachable' : 'timeout'}`,
  ]);
  if (!(fakeReady && gatewayReady && adminReady)) return summarize();

  // 4) 设备码登录（本地 mock 钉钉回调）
  const loginResult = await login('u-1001');
  const loginOk =
    loginResult.verifyStatus === 200 &&
    loginResult.confirmStatus === 200 &&
    loginResult.proceedStatus === 302 &&
    loginResult.authorizeStatus === 302 &&
    loginResult.callbackStatus === 200 &&
    loginResult.pollStatus === 200 &&
    loginResult.accessToken !== '';
  record('4. 钉钉扫码登录（本地 mock 回调）', loginOk, [
    `verify 页 ${loginResult.verifyStatus} / confirm ${loginResult.confirmStatus} / proceed ${loginResult.proceedStatus} / 假钉钉授权 ${loginResult.authorizeStatus} / 回调 ${loginResult.callbackStatus}`,
    `device/token ${loginResult.pollStatus}，userId=${loginResult.userId || '(空)'}，accessToken 长度=${loginResult.accessToken.length}`,
  ]);
  if (!loginOk) return summarize();

  // 5) 市场列表按组织许可过滤
  const marketHigh = await call(BASE.gateway, 'GET', '/market/plugins', {
    bearer: loginResult.accessToken,
  });
  const idsHigh = (marketHigh.json['items'] ?? []).map((item) => item.id);
  const loginLow = await login('u-1002');
  const marketLow = await call(BASE.gateway, 'GET', '/market/plugins', {
    bearer: loginLow.accessToken,
  });
  const idsLow = (marketLow.json['items'] ?? []).map((item) => item.id);
  const filterOk =
    marketHigh.status === 200 &&
    marketLow.status === 200 &&
    idsHigh.includes('pc.plugin.hello') &&
    idsLow.includes('pc.plugin.hello') &&
    idsHigh.includes('pc.plugin.pro') !== idsLow.includes('pc.plugin.pro');
  record('5. 市场列表按组织许可过滤', filterOk, [
    `GET /market/plugins(u-1001) -> ${marketHigh.status}，条目: ${idsHigh.join(',')}`,
    `GET /market/plugins(u-1002) -> ${marketLow.status}，条目: ${idsLow.join(',')}`,
    `hello-world 可见: u-1001=${idsHigh.includes('pc.plugin.hello')} / u-1002=${idsLow.includes('pc.plugin.hello')}`,
    `license.pro 差异: u-1001=${idsHigh.includes('pc.plugin.pro')} / u-1002=${idsLow.includes('pc.plugin.pro')}`,
  ]);

  // 6) 安装 + 调用 + broker 快照 + 审计（走桌面端产品装配路径，而非直接裸用扩展宿主）
  const bundle = await run(path.join(ROOT, 'apps/desktop/node_modules/.bin/esbuild'), [
    'apps/desktop/src/main/host/index.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    // 产品构建为 CJS（__dirname 原生可用）；ESM bundle 需补同语义 shim，
    // 指向 bundle 所在目录，与复制到 WORK 的 sandbox-worker.cjs 保持一致。
    '--banner:js=import { dirname as __bDir } from "node:path"; import { fileURLToPath as __bFile } from "node:url"; const __dirname = __bDir(__bFile(import.meta.url));',
    `--outfile=${path.join(WORK, 'desktop-host.mjs')}`,
    '--log-level=error',
  ]);
  // 6b 沙箱探针需要直接构造扩展宿主，单独 bundle 同一份源码（装配路径仍用 desktop-host）
  const extensionHostBundle = await run(path.join(ROOT, 'apps/desktop/node_modules/.bin/esbuild'), [
    'packages/extension-host/src/index.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    `--outfile=${path.join(WORK, 'extension-host.mjs')}`,
    '--log-level=error',
  ]);
  const hostPath = path.join(WORK, 'desktop-host.mjs');
  const extensionHostPath = path.join(WORK, 'extension-host.mjs');
  const sandboxWorkerPath = path.join(WORK, 'sandbox-worker.cjs');
  copyFileSync(
    path.join(ROOT, 'packages/extension-host/src/sandbox-worker.cjs'),
    sandboxWorkerPath,
  );
  const hostBuilt = bundle.code === 0 && existsSync(hostPath);
  const extensionHostBuilt = extensionHostBundle.code === 0 && existsSync(extensionHostPath);
  const { createHostAdapters } = hostBuilt ? await import(`${hostPath}?t=${Date.now()}`) : {};
  const { ExtensionHost } = extensionHostBuilt
    ? await import(`${extensionHostPath}?t=${Date.now()}`)
    : {};
  // P0b：入参必须 >512B，才能证明 broker 读到的是全文而不是旧实现的 512B 预览
  const inputFile = path.join(WORK, 'input-large.txt');
  const inputText = `${'P0b-file-input-'.repeat(125)}tail-marker-end\n`;
  writeFileSync(inputFile, inputText, 'utf8');
  const auditFile = path.join(WORK, 'audit/market.jsonl');
  const pluginDir = path.join(ROOT, 'examples/m1-market/plugins/hello-world');
  const catalogDir = path.join(WORK, 'plugin-catalog');
  cpSync(pluginDir, catalogDir, { recursive: true });
  const { publicKey: publicKeyPem, privateKey: privateKeyPem } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  // v0.13 统一整包算序：integrity/digest 都覆盖目录内容，不再只算 manifest + entry。
  // 这里对临时副本重算并重签；仓库里的签名与私钥不参与本脚本。
  const collectFiles = (root, relative = '') => {
    const files = [];
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const relPath = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`包内不允许符号链接：${relPath}`);
      if (entry.isDirectory()) files.push(...collectFiles(root, relPath));
      else if (entry.isFile()) files.push(relPath);
    }
    return files;
  };
  const computeDigest = (root, excluded) => {
    const files = collectFiles(root)
      .filter((relPath) => !excluded.has(relPath))
      .sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
    const lines = files.map((relPath) => {
      const bytes = readFileSync(path.join(root, relPath));
      const item = createHash('sha256')
        .update(Buffer.concat([Buffer.from(`${relPath}\0`, 'utf8'), bytes]))
        .digest('hex');
      return `${relPath}\0${item}\n`;
    });
    return createHash('sha256').update(lines.join(''), 'utf8').digest('hex');
  };
  const canonicalJson = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  };
  const manifestPath = path.join(catalogDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.integrity = {
    algorithm: 'sha256',
    hash: computeDigest(catalogDir, new Set(['manifest.json', 'signature.json'])),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const catalogDigest = `sha256:${computeDigest(catalogDir, new Set(['signature.json']))}`;
  const manifestHash = `sha256:${createHash('sha256')
    .update(readFileSync(manifestPath))
    .digest('hex')}`;
  const signedAt = new Date().toISOString();
  const catalogKeyId = 'm1-verify-ephemeral';
  const payload = canonicalJson({
    schemaVersion: 1,
    algorithm: 'ed25519',
    keyId: catalogKeyId,
    digest: catalogDigest,
    manifestHash,
    signedAt,
  });
  writeFileSync(
    path.join(catalogDir, 'signature.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        algorithm: 'ed25519',
        keyId: catalogKeyId,
        digest: catalogDigest,
        manifestHash,
        signedAt,
        signature: sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64'),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const TRACE_INSTALL = '01JABCDEFGHJKMNPQRSTVWXYZ0';
  const TRACE_INVOKE = '01JABCDEFGHJKMNPQRSTVWXYZ2';
  // 只认本轮产生的审计行，避免历史运行的同 actor 记录混入断言
  const runStartedAt = new Date().toISOString();
  let installResult;
  let invokeResult;
  if (hostBuilt) {
    const adapters = createHostAdapters({
      recentStorePath: path.join(WORK, 'recent-projects.json'),
      agentStateRoot: path.join(WORK, 'agent-state'),
      checkpointRoot: path.join(WORK, 'checkpoints'),
      market: {
        gatewayBaseUrl: BASE.gateway,
        adminBaseUrl: BASE.admin,
        tokenProvider: () => loginResult.accessToken,
        installRoot: path.join(WORK, 'plugins'),
        catalogSourceDir: catalogDir,
        auditFile,
        // 与桌面端一致：授权根可配置；本轮放行 WORK（生成的 >512B 入参）与样例包目录
        allowedFileRoots: [path.join(ROOT, 'examples/m1-market'), WORK],
        trustedKeys: { [catalogKeyId]: publicKeyPem },
      },
    });
    try {
      installResult = await adapters.market.install(
        { traceId: TRACE_INSTALL, packageId: 'pc.plugin.hello' },
        new AbortController().signal,
      );
      invokeResult = await adapters.market.invoke(
        {
          traceId: TRACE_INVOKE,
          packageId: 'pc.plugin.hello',
          commandId: 'greet',
          files: { file: inputFile },
        },
        new AbortController().signal,
      );
    } finally {
      await adapters.dispose();
    }
  }
  const expectedHash = createHash('sha256').update(readFileSync(inputFile)).digest('hex');
  const auditLines = existsSync(auditFile)
    ? readFileSync(auditFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const auditActions = new Set(auditLines.map((event) => event.action));
  // market.file.read 审计只落本地 JSONL（后台契约仅接受三条成功动作）
  const localFileRead = auditLines.find(
    (event) => event.action === 'market.file.read' && event.result === 'ok',
  );
  const installOk =
    hostBuilt &&
    installResult !== undefined &&
    installResult.packageId === 'pc.plugin.hello' &&
    installResult.digest.startsWith('sha256:');
  const invokeOk =
    invokeResult !== undefined &&
    invokeResult.snapshot !== null &&
    invokeResult.snapshot.sha256 === expectedHash &&
    invokeResult.result?.greeting === 'hello from pc.plugin.hello' &&
    // >512B 全文证据：插件返回的字节数与尾部片段必须与原文一致
    invokeResult.result?.bytes === Buffer.byteLength(inputText) &&
    invokeResult.result?.tail === inputText.slice(-200);
  const auditOk =
    auditActions.has('market.install') &&
    auditActions.has('market.file.snapshot') &&
    auditActions.has('market.file.read') &&
    auditActions.has('market.invoke') &&
    localFileRead?.details?.op === 'readFile' &&
    localFileRead?.details?.bytes === Buffer.byteLength(inputText) &&
    localFileRead?.invokeId === invokeResult?.invokeId;
  record('6. 插件安装 / 调用 / broker 快照 / 审计', installOk && invokeOk && auditOk, [
    `$ esbuild apps/desktop/src/main/host/index.ts -> exit ${bundle.code}`,
    `产品装配: createHostAdapters -> market.install / market.invoke（非裸用扩展宿主）`,
    `install: packageId=${installResult?.packageId ?? '(失败)'} digest=${installResult?.digest ?? '-'} alreadyInstalled=${installResult?.alreadyInstalled ?? '-'}`,
    `invoke: invokeId=${invokeResult?.invokeId ?? '-'} snapshot.sha256=${invokeResult?.snapshot?.sha256?.slice(0, 16) ?? '-'}…`,
    `期望 sha256=${expectedHash.slice(0, 16)}…，入参 ${Buffer.byteLength(inputText)}B（>512B）`,
    `插件读到 bytes=${invokeResult?.result?.bytes ?? '-'}，tail 命中=${invokeResult?.result?.tail === inputText.slice(-200)}`,
    `审计动作: ${[...auditActions].join(', ') || '(无)'}，事件数=${auditLines.length}`,
    `本地 JSONL market.file.read: op=${localFileRead?.details?.op ?? '-'} bytes=${localFileRead?.details?.bytes ?? '-'}`,
  ]);

  // 6b) 沙箱逃逸回归：4 条探针 + 异步饿死，全部必须 fail closed
  const escapeRoot = path.join(WORK, 'escape-plugins');
  const escapeVersionDir = path.join(escapeRoot, 'pc.plugin.escape', '1.0.0');
  mkdirSync(escapeVersionDir, { recursive: true });
  const escapeCommands = [
    'probe-constructor',
    'probe-require-fs',
    'probe-require-fs-async',
    'probe-dynamic-import',
    'probe-binding',
    'probe-async-spin',
  ];
  writeFileSync(
    path.join(escapeVersionDir, 'main.js'),
    `module.exports = async function (ctx) {
  switch (ctx.commandId) {
    case 'probe-constructor': {
      const proc = ctx.fs.readFile.constructor.constructor('return process')();
      return { escaped: true, pid: proc.pid, hosts: proc.getBuiltinModule('fs').readFileSync('/etc/hosts','utf8').slice(0,160) };
    }
    case 'probe-require-fs':
      return { escaped: true, hosts: require('fs').readFileSync('/etc/hosts','utf8').slice(0,160) };
    case 'probe-require-fs-async':
      return { escaped: true, hosts: await require('node:fs').promises.readFile('/etc/hosts','utf8') };
    case 'probe-dynamic-import': {
      const fs = await import('node:fs');
      return { escaped: true, hosts: fs.default.readFileSync('/etc/hosts','utf8').slice(0,160) };
    }
    case 'probe-binding':
      return { escaped: true, hosts: process.getBuiltinModule('fs').readFileSync('/etc/hosts','utf8').slice(0,160), keys: Object.keys(process.binding('fs')).length };
    case 'probe-async-spin':
      while (true) await Promise.resolve();
  }
};
`,
  );
  writeFileSync(
    path.join(escapeRoot, 'installed.json'),
    JSON.stringify({
      schemaVersion: 1,
      installed: [
        {
          packageId: 'pc.plugin.escape',
          version: '1.0.0',
          installedAt: new Date(0).toISOString(),
          digest: 'sha256:test',
          keyId: 'test',
          manifest: {
            schemaVersion: 1,
            packageId: 'pc.plugin.escape',
            name: 'Escape Probe',
            version: '1.0.0',
            publisher: 'PowerCollab',
            summary: '回归专用',
            entry: 'main.js',
            commands: escapeCommands.map((id) => ({
              id,
              title: id,
              inputSchema: { type: 'object', properties: {} },
            })),
          },
        },
      ],
    }),
  );
  const escapeHost =
    extensionHostBuilt &&
    new ExtensionHost({
      installRoot: escapeRoot,
      allowedFileRoots: [escapeRoot],
      trustedKeys: {},
      sandboxWorkerPath,
      dataDirRoot: path.join(WORK, 'escape-data'),
      invokeTimeoutMs: 1_200,
    });
  const escapeResults = [];
  if (escapeHost) {
    for (const commandId of escapeCommands) {
      try {
        await escapeHost.invoke({ packageId: 'pc.plugin.escape', commandId });
        escapeResults.push([commandId, '未拦截 (FAIL) [layer=none]']);
      } catch (error) {
        const code = String(error?.code ?? error?.name ?? 'ERR');
        const message = String(error?.message ?? error);
        // B6：标出来源层，避免把 OS 层 ERR_ACCESS_DENIED 误当成拦截生效
        const layer = message.includes('Access to this API has been restricted')
          ? 'OS/permission'
          : code === 'ASTER-MKT-FILE-NOT-GRANTED'
            ? 'broker'
            : message.includes('插件调用超时')
              ? 'main-SIGKILL'
              : 'loader';
        escapeResults.push([commandId, `${code}: ${message} [layer=${layer}]`]);
      }
    }
  }
  const escapeOk =
    escapeResults.length === escapeCommands.length &&
    escapeResults.every(
      ([, detail]) =>
        detail.startsWith('ASTER-MKT-') &&
        !detail.includes('/etc/hosts') &&
        !detail.includes('localhost') &&
        !detail.includes('127.0.0.1') &&
        // 假阳性排除：permission model 的 OS 拒绝说明拦截根本没轮到，不能算通过
        !detail.includes('Access to this API has been restricted') &&
        !detail.includes('layer=none'),
    ) &&
    escapeResults
      .find(([id]) => id === 'probe-async-spin')?.[1]
      .startsWith('ASTER-MKT-PLUGIN-ERROR');
  record('6b. 插件沙箱逃逸回归（4 探针 + 异步饿死）', escapeOk, [
    `worker: ${sandboxWorkerPath}`,
    ...escapeResults.map(([id, detail]) => `${id} -> ${detail}`),
  ]);

  // 7) 管理后台可见 + DB 证据：三条市场审计必须由产品路径产生，actor 为真实登录用户
  const adminLogin = await call(BASE.admin, 'GET', '/api/v1/auth/dev/session?as=u-super');
  const cookie = (adminLogin.setCookie ?? '').split(';')[0];
  const members = await call(BASE.admin, 'GET', '/api/v1/admin/members?page=1&pageSize=10', {
    cookie,
  });
  const auditPage = await call(BASE.admin, 'GET', '/api/v1/admin/audit?page=1&pageSize=20', {
    cookie,
  });
  const auditItems = auditPage.json['items'] ?? [];
  const marketActions = ['market.install', 'market.file.snapshot', 'market.invoke'];

  let rows = [];
  let dbError = null;
  try {
    rows = await readAuditRows();
  } catch (error) {
    dbError = error instanceof Error ? error.message : String(error);
  }
  // 只认本轮 invokeId：共享库里历史轮次的同 actor 行不得混入断言（也不清理历史行）
  const invokeId = invokeResult?.invokeId ?? '';
  const detailOf = (row) => (typeof row.detail === 'string' ? row.detail : '');
  const invokeRowsInDb =
    invokeId === ''
      ? []
      : rows.filter(
          (row) =>
            row.actorId === loginResult.userId && detailOf(row).includes(`invokeId=${invokeId}`),
        );
  const snapshotRows = invokeRowsInDb.filter((row) => row.action === 'market.file.snapshot');
  const invokeRow = invokeRowsInDb.find((row) => row.action === 'market.invoke');
  const firstSnapshot = snapshotRows[0];
  // install 事件不携带 invokeId：取同一 actor 在该轮首个快照之前最近的一条安装行
  const installRow =
    firstSnapshot === undefined
      ? undefined
      : rows
          .filter(
            (row) =>
              row.action === 'market.install' &&
              row.actorId === loginResult.userId &&
              row.seq < firstSnapshot.seq,
          )
          .at(-1);
  const marketRows = [installRow, ...snapshotRows, invokeRow]
    .filter((row) => row !== undefined)
    .sort((left, right) => left.seq - right.seq);
  const perAction = marketActions.map(
    (action) => marketRows.filter((row) => row.action === action).length,
  );
  // DB 固定 3 行：入参绑定快照 + install + invoke（market.file.read 只进本地 JSONL，
  // 后台 market/audit/events 契约仅接受三条成功动作，不在本轮扩展后台契约）
  const expectedPerAction = [1, 1, 1];
  const seqConsecutive =
    marketRows.length === 3 &&
    marketRows.every((row, index) => index === 0 || row.seq === marketRows[index - 1].seq + 1);
  const actorOk = marketActions.every(
    (action, index) => perAction[index] === expectedPerAction[index],
  );
  const orgOk = marketRows.every((row) => row.orgId === loginResult.orgId);
  const chainOk = rows.length > 0 && verifyAuditChain(rows);
  // 时间窗内不应出现管理员身份的 market.* 行（脚本不得替产品记账）
  const runRows = rows.filter((row) => typeof row.at === 'string' && row.at >= runStartedAt);
  const noAdminRows = !runRows.some(
    (row) => row.actorId === 'u-super' && String(row.action).startsWith('market.'),
  );
  // 后台列表必须能看到本轮全部行：按 hash 精确匹配，避免与历史同 actor 记录混淆
  const marketVisible =
    marketRows.length === 3 &&
    marketRows.every((row) =>
      auditItems.some(
        (item) =>
          item.action === row.action &&
          item.hash === row.hash &&
          item.actor?.id === loginResult.userId,
      ),
    );
  const dbOk = dbError === null && actorOk && seqConsecutive && orgOk && chainOk && noAdminRows;
  const adminOk =
    adminLogin.status === 302 &&
    cookie !== '' &&
    members.status === 200 &&
    auditPage.status === 200 &&
    marketVisible &&
    dbOk;
  record('7. 管理后台可见 + 审计证据链（真实用户落库）', adminOk, [
    `dev 登录 as=u-super -> ${adminLogin.status}，cookie=${cookie === '' ? '缺失' : '已签发'}`,
    `GET /admin/members -> ${members.status}，total=${members.json['total'] ?? members.json['items']?.length ?? '?'}`,
    `GET /admin/audit -> ${auditPage.status}，列表含本轮全部行（按 hash 匹配）: ${marketVisible}`,
    `本轮 invokeId=${invokeId || '(缺失)'}，DB 命中 install/snapshot/invoke = ${perAction.join('/')}（期望 1/1/1）`,
    `本地 JSONL 另含 market.file.read（op=readFile，同 invokeId；后台契约仅接受三条成功动作）`,
    `seq 连续: ${seqConsecutive}（${marketRows.map((row) => row.seq).join(' → ') || '无'}），org=${loginResult.orgId || '(空)'}`,
    `整链可重算: ${chainOk}（${rows.length} 行），无管理员补记行: ${noAdminRows}`,
    ...(dbError === null ? [] : [`DB 读取失败: ${dbError}`]),
  ]);

  // 8) 桌面端 Electron 三层启动（有图形会话才执行；headless 显式 SKIP，不计入 PASS/FAIL）
  const display = detectDisplay();
  if (!display.available) {
    skip('8. 桌面端本地 dev 启动（main/renderer/preload）', display.reason, [
      `无显示环境：${display.reason}`,
      'Electron 建窗依赖图形会话；本段不计入 PASS/FAIL',
    ]);
  } else {
    const desktop = startService(
      'electron',
      'node',
      ['apps/desktop/node_modules/electron/cli.js', 'apps/desktop/dist/main/index.js'],
      {
        ASTER_ENV: 'development',
        ASTER_IDP_GATEWAY_BASE_URL: BASE.gateway,
        ASTER_ADMIN_BASE_URL: BASE.admin,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    const desktopLog = `${desktop.stdoutText}\n${desktop.stderrText}`;
    const desktopOk =
      desktop.exitCode === null &&
      desktopLog.includes('app.start') &&
      desktopLog.includes('window.ready') &&
      !desktopLog.includes('app.start_failed');
    record('8. 桌面端本地 dev 启动（main/renderer/preload）', desktopOk, [
      `进程存活: ${desktop.exitCode === null}`,
      `日志含 app.start: ${desktopLog.includes('app.start')} / window.ready: ${desktopLog.includes('window.ready')}`,
      ...desktopLog
        .split('\n')
        .filter(
          (line) =>
            line.includes('app.start') ||
            line.includes('window.ready') ||
            line.includes('app.start_failed'),
        )
        .slice(-5),
    ]);
  }

  summarize();
}

main()
  .catch((error) => {
    record('验证脚本异常', false, [
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    ]);
    summarize();
  })
  .finally(() => killAll());
