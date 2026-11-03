#!/usr/bin/env node
/**
 * M1 一键验证（本地真 Postgres + 假钉钉 + 身份网关 + 管理服务端 + 扩展宿主）。
 *
 * 只做"证据采集"：每一步打印 PASS/FAIL 与命令、退出码、关键日志行；
 * 不打印"验收通过"这类结论，最终判定由独立审阅方给出。
 *
 * 作者：Sam（@sam）
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const children = [];
let summarized = false;

/** 提前返回的分支也必须输出证据汇总，否则"缺步骤"会被误读成"未执行" */
function summarize() {
  if (summarized) return;
  summarized = true;
  const failed = results.filter((item) => !item.ok);
  process.stdout.write(
    `\nM1 证据汇总：${results.length - failed.length} PASS / ${failed.length} FAIL\n`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}

function record(name, ok, evidence) {
  results.push({ name, ok, evidence });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}\n`);
  for (const line of evidence) process.stdout.write(`      ${line}\n`);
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
  const authorize =
    confirm.location === null || confirm.location === undefined
      ? { status: 0, location: null }
      : await call(confirm.location, 'GET', '');
  const callback =
    authorize.location === null
      ? { status: 0, location: null, text: '' }
      : await call(authorize.location, 'GET', '');
  const polled = await call(BASE.gateway, 'POST', '/auth/device/token', { json: { deviceCode } });
  return {
    verifyStatus: verifyPage.status,
    confirmStatus: confirm.status,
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
    loginResult.confirmStatus === 302 &&
    loginResult.callbackStatus === 200 &&
    loginResult.pollStatus === 200 &&
    loginResult.accessToken !== '';
  record('4. 钉钉扫码登录（本地 mock 回调）', loginOk, [
    `verify 页 ${loginResult.verifyStatus} / confirm ${loginResult.confirmStatus} / 假钉钉授权 ${loginResult.authorizeStatus} / 回调 ${loginResult.callbackStatus}`,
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
  const inputFile = path.join(ROOT, 'examples/m1-market/input-sample.txt');
  const auditFile = path.join(WORK, 'audit/market.jsonl');
  const pluginDir = path.join(ROOT, 'examples/m1-market/plugins/hello-world');
  const publicKey = readFileSync(
    path.join(ROOT, 'examples/m1-market/keys/m1-test-key.pub'),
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
        catalogSourceDir: pluginDir,
        auditFile,
        // 与桌面端一致：只放行 M1 样例根
        allowedFileRoots: [path.join(ROOT, 'examples/m1-market')],
        trustedKeys: { 'm1-test-key': publicKey },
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
  const installOk =
    hostBuilt &&
    installResult !== undefined &&
    installResult.packageId === 'pc.plugin.hello' &&
    installResult.digest.startsWith('sha256:');
  const invokeOk =
    invokeResult !== undefined &&
    invokeResult.snapshot !== null &&
    invokeResult.snapshot.sha256 === expectedHash &&
    invokeResult.result?.greeting === 'hello from pc.plugin.hello';
  const auditOk =
    auditActions.has('market.install') &&
    auditActions.has('market.file.snapshot') &&
    auditActions.has('market.invoke');
  record('6. 插件安装 / 调用 / broker 快照 / 审计', installOk && invokeOk && auditOk, [
    `$ esbuild apps/desktop/src/main/host/index.ts -> exit ${bundle.code}`,
    `产品装配: createHostAdapters -> market.install / market.invoke（非裸用扩展宿主）`,
    `install: packageId=${installResult?.packageId ?? '(失败)'} digest=${installResult?.digest ?? '-'} alreadyInstalled=${installResult?.alreadyInstalled ?? '-'}`,
    `invoke: invokeId=${invokeResult?.invokeId ?? '-'} snapshot.sha256=${invokeResult?.snapshot?.sha256?.slice(0, 16) ?? '-'}…`,
    `期望 sha256=${expectedHash.slice(0, 16)}…`,
    `审计动作: ${[...auditActions].join(', ') || '(无)'}，事件数=${auditLines.length}`,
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
      const proc = ctx.readFile.constructor.constructor('return process')();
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
        escapeResults.push([commandId, '未拦截 (FAIL)']);
      } catch (error) {
        escapeResults.push([
          commandId,
          `${String(error?.code ?? error?.name ?? 'ERR')}: ${String(error?.message ?? error)}`,
        ]);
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
        !detail.includes('127.0.0.1'),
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
  const marketVisible = marketActions.every((action) =>
    auditItems.some((item) => item.action === action && item.actor?.id === loginResult.userId),
  );

  let rows = [];
  let dbError = null;
  try {
    rows = await readAuditRows();
  } catch (error) {
    dbError = error instanceof Error ? error.message : String(error);
  }
  // 仅看本轮：at 为 ISO 文本，可直接比较
  const runRows = rows.filter((row) => typeof row.at === 'string' && row.at >= runStartedAt);
  const marketRows = runRows.filter(
    (row) => row.actorId === loginResult.userId && marketActions.includes(row.action),
  );
  const perAction = marketActions.map(
    (action) => marketRows.filter((row) => row.action === action).length,
  );
  const seqConsecutive =
    marketRows.length === 3 &&
    marketRows.every((row, index) => index === 0 || row.seq === marketRows[index - 1].seq + 1);
  const actorOk = perAction.every((count) => count === 1);
  const orgOk = marketRows.every((row) => row.orgId === loginResult.orgId);
  const chainOk = rows.length > 0 && verifyAuditChain(rows);
  // 脚本不得替产品记账：本轮不应出现管理员身份的 market.* 行
  const noAdminRows = !runRows.some(
    (row) => row.actorId === 'u-super' && String(row.action).startsWith('market.'),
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
    `GET /admin/audit -> ${auditPage.status}，列表含三条 u-1001 市场事件: ${marketVisible}`,
    `DB 三条 actor=${loginResult.userId}：install/snapshot/invoke = ${perAction.join('/')}`,
    `seq 连续: ${seqConsecutive}（${marketRows.map((row) => row.seq).join(' → ') || '无'}），org=${loginResult.orgId || '(空)'}`,
    `整链可重算: ${chainOk}（${rows.length} 行），无管理员补记行: ${noAdminRows}`,
    ...(dbError === null ? [] : [`DB 读取失败: ${dbError}`]),
  ]);

  // 8) 桌面端 Electron 三层启动（真实网关配置下）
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
