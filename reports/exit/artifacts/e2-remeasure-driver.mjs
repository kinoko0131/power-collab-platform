#!/usr/bin/env node
/**
 * dev-only 一次性取证驱动（不属于产品代码、不进安装包、不参与任何门禁）。
 *
 * 目标：以真实进程执行取证 docs/spec/51 §4.3 的 E2 / E3 / E4 出口条件。
 * 纪律：不修改任何产品源码；能力缺失或流程断裂一律如实记 FAIL 并保留错误原文。
 * 凭证：只从 docker/既有脚本读取，输出仅 credentialRef 与指纹，不落明文。
 *
 * 本文件是 e2e-exit-driver.mjs（2026-11-04 首轮取证的原始驱动，原样保留不动）的
 * E2 复测副本，只改三类外部资源，判据与实现口径与原始驱动完全一致：
 *   1) 临时工作区：/tmp/powercollab-exit → /tmp/powercollab-e2r（不与首轮残留互踩）
 *   2) 本地端口段：8792/4320/8788 → 9492/9480/9488（与其它在跑的取证进程隔离）
 *   3) 产物目录：reports/exit/artifacts/ → reports/exit/artifacts/e2-remeasure/
 *      （首轮的 evidence.json / audit-export / sha256.txt 是 11-04 记录，不得被覆盖）
 * 复测追加计量（原始驱动没有、E2 判据要求）：内存事件流条数 vs 落盘审计条数、
 * 导出件里 fs.* / tool.* / agent.* 行数分类计数——即首轮 FAIL-2 的 0 vs 37 对照。
 *
 * 作者：Sam（@sam）
 */
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';

const ROOT = '/Users/samqiu/Downloads/LocalAgent';
/** 只读取（不写）：dev-only 装配入口 agent-kit.ts 仍留在原位，产品源码零改动 */
const ART = path.join(ROOT, 'reports/exit/artifacts');
/** 本轮全部产物写到这里，首轮的 artifacts/ 根目录文件保持 11-04 记录原样 */
const OUT = path.join(ART, 'e2-remeasure');
const WORK = '/tmp/powercollab-e2r';
const WS = path.join(WORK, 'ws');
const PKG_ID = 'pc.plugin.hello';
const PORTS = { gateway: 9492, fake: 9480, admin: 9488 };
const BASE = {
  gateway: `http://127.0.0.1:${PORTS.gateway}`,
  fake: `http://127.0.0.1:${PORTS.fake}`,
  admin: `http://127.0.0.1:${PORTS.admin}`,
};
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const evidence = [];
const children = [];

function record(id, verdict, lines) {
  evidence.push({ id, verdict, lines });
  process.stdout.write(`${verdict.padEnd(14)}${id}\n`);
  for (const line of lines) process.stdout.write(`      ${line}\n`);
}
const pass = (id, lines) => record(id, 'PASS', lines);
const fail = (id, lines) => record(id, 'FAIL', lines);
const note = (text) => process.stdout.write(`      · ${text}\n`);

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? ROOT,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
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
  child.stdout.on('data', (c) => (child.stdoutText += c));
  child.stderr.on('data', (c) => (child.stderrText += c));
  child.on('error', (error) => (child.stderrText += `${error.message}\n`));
  children.push({ name, child });
  return child;
}

function waitPort(port, timeoutMs = 30_000) {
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
  if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
  const response = await fetch(`${base}${route}`, { method, headers, body, redirect: 'manual' });
  const text = await response.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = {};
  }
  return { status: response.status, location: response.headers.get('location'), json, text };
}

/** 设备码登录：与 scripts/verify-m1.mjs 完全同一产品登录序列 */
async function login(fakeUserId) {
  await call(BASE.fake, 'POST', '/__fake/user', { json: { userId: fakeUserId } });
  const created = await call(BASE.gateway, 'POST', '/auth/device/code', {
    json: { deviceId: `exit-device-${fakeUserId}`, deviceName: 'exit driver', appVersion: '0.1.0' },
  });
  const deviceCode = String(created.json['deviceCode'] ?? '');
  const userCode = String(created.json['userCode'] ?? '');
  await call(
    BASE.gateway,
    'GET',
    `/auth/device/verify?user_code=${encodeURIComponent(userCode.toLowerCase())}`,
  );
  const confirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', {
    form: { user_code: userCode },
  });
  // 确认腿返回同源 200 中间页，授权 302 由同源 /proceed 发起（CSP form-action 'self'）
  const proceedPath = confirm.text.match(/url=([^"'>\s]+)/u)?.[1];
  const proceed =
    confirm.status === 200 && proceedPath !== undefined
      ? await call(BASE.gateway, 'GET', proceedPath)
      : { status: confirm.status, location: null };
  const authorize = proceed.location ? await call(proceed.location, 'GET', '') : {};
  const callback = authorize.location ? await call(authorize.location, 'GET', '') : { status: 0 };
  const polled = await call(BASE.gateway, 'POST', '/auth/device/token', { json: { deviceCode } });
  return {
    confirmStatus: confirm.status,
    proceedStatus: proceed.status,
    authorizeStatus: authorize.status,
    callbackStatus: callback.status,
    pollStatus: polled.status,
    accessToken: String(polled.json['tokens']?.['accessToken'] ?? ''),
    userId: String(polled.json['user']?.['userId'] ?? ''),
    orgId: String(polled.json['orgId'] ?? ''),
  };
}

const sha256Bytes = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256File = (p) => sha256Bytes(readFileSync(p));
const readAudit = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l))
    : [];
const traceId = () =>
  Array.from({ length: 26 }, () => CROCKFORD[Math.floor(Math.random() * 32)]).join('');

function collectFiles(root, relative = '') {
  const files = [];
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`包内不允许符号链接：${rel}`);
    if (entry.isDirectory()) files.push(...collectFiles(root, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}
function computeDigest(root, excluded) {
  const files = collectFiles(root)
    .filter((rel) => !excluded.has(rel))
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  const lines = files.map((rel) => {
    const bytes = readFileSync(path.join(root, rel));
    return `${rel}\0${sha256Bytes(Buffer.concat([Buffer.from(`${rel}\0`, 'utf8'), bytes]))}\n`;
  });
  return sha256Bytes(Buffer.from(lines.join(''), 'utf8'));
}
const canonicalJson = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(',')}}`;
};

/** 开发凭证从既有脚本取用：本文件与全部产物都不落明文 */
function readRepoDevSecrets() {
  const src = readFileSync(path.join(ROOT, 'scripts/verify-m1.mjs'), 'utf8');
  return {
    signingKey: /IDP_TOKEN_SIGNING_KEY: '([^']+)'/.exec(src)?.[1] ?? '',
    pgUrl: /const PG_URL =[\s\S]*?\?\? '([^']+)'/.exec(src)?.[1] ?? '',
  };
}

function killAll() {
  for (const { child } of children) {
    if (child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // 已退出
      }
    }
  }
}

function finish() {
  const bad = evidence.filter((e) => e.verdict !== 'PASS');
  process.stdout.write(
    `\n取证条目汇总：${evidence.length - bad.length} PASS / ${bad.length} 非 PASS（共 ${evidence.length} 条）\n`,
  );
  for (const item of bad) process.stdout.write(`  非 PASS → ${item.id} [${item.verdict}]\n`);
  // 产物目录自举：顶层异常时 main() 可能一行都没执行，仍须把 evidence 落盘
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  killAll();
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(path.join(WORK, 'audit'), { recursive: true });
  mkdirSync(WS, { recursive: true });
  mkdirSync(path.join(WORK, 'outside-grant'), { recursive: true });

  const secrets = readRepoDevSecrets();
  const gatewayEnv = {
    ASTER_ENV: 'development',
    ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
    IDP_DATABASE_URL: secrets.pgUrl,
    IDP_TOKEN_SIGNING_KEY: secrets.signingKey,
    IDP_PUBLIC_BASE_URL: BASE.gateway,
    IDP_PORT: String(PORTS.gateway),
    IDP_HOST: '127.0.0.1',
    IDP_DINGTALK_AUTH_BASE_URL: BASE.fake,
    IDP_DINGTALK_API_BASE_URL: BASE.fake,
    IDP_DINGTALK_CORP_BASE_URL: BASE.fake,
    FAKE_DINGTALK_PORT: String(PORTS.fake),
  };
  const adminEnv = {
    DATABASE_URL: secrets.pgUrl,
    NODE_ENV: 'development',
    ADMIN_SERVER_PORT: String(PORTS.admin),
    ADMIN_DEV_LOGIN: '1',
    ADMIN_DEV_LOGIN_USERS: 'u-super,u-aud,u-user',
    IDP_GATEWAY_BASE_URL: BASE.gateway,
  };

  // ---------- 0. 真实服务 + 真实登录 ----------
  startService(
    'fake-dingtalk',
    'node',
    ['--import', './src/ts-resolve.mjs', 'dev/fake-dingtalk/server.ts'],
    gatewayEnv,
    path.join(ROOT, 'apps/identity-gateway'),
  );
  startService(
    'identity-gateway',
    'pnpm',
    ['--filter', '@powercollab/identity-gateway', 'start'],
    gatewayEnv,
  );
  startService('admin-server', 'pnpm', ['--filter', '@powercollab/admin-server', 'start'], adminEnv);
  const ready = await Promise.all([waitPort(PORTS.fake), waitPort(PORTS.gateway), waitPort(PORTS.admin)]);
  if (!ready.every(Boolean)) {
    fail('0. 本地服务与登录', [`fake=${ready[0]} gateway=${ready[1]} admin=${ready[2]} → 后续 BLOCKED`]);
    return finish();
  }
  const session = await login('u-1001');
  if (session.accessToken === '') {
    fail('0. 本地服务与登录', [`device/token -> ${session.pollStatus}，accessToken 为空 → 后续 BLOCKED`]);
    return finish();
  }
  pass('0. 本地服务与登录（真实进程）', [
    `fake :${PORTS.fake} / identity-gateway :${PORTS.gateway} / admin-server :${PORTS.admin} 均可达`,
    `device/token=${session.pollStatus} userId=${session.userId} org=${session.orgId} accessToken 长度=${session.accessToken.length}（明文不落盘）`,
    `credentialRef=docker:powercollab-pg + scripts/verify-m1.mjs 开发常量；dsn 指纹=${sha256Bytes(Buffer.from(secrets.pgUrl)).slice(0, 12)}`,
  ]);

  // ---------- 1. 打包产品装配面（与 verify:m1 同一入口） ----------
  const esbuild = path.join(ROOT, 'apps/desktop/node_modules/.bin/esbuild');
  const banner =
    'import { dirname as __bDir } from "node:path"; import { fileURLToPath as __bFile } from "node:url"; const __dirname = __bDir(__bFile(import.meta.url));';
  const hostBundle = path.join(WORK, 'desktop-host.mjs');
  const kitBundle = path.join(WORK, 'agent-kit.mjs');
  const b1 = await run(esbuild, [
    'apps/desktop/src/main/host/index.ts', '--bundle', '--platform=node', '--format=esm',
    `--banner:js=${banner}`, `--outfile=${hostBundle}`, '--log-level=error',
  ]);
  const b2 = await run(esbuild, [
    'reports/exit/artifacts/agent-kit.ts', '--bundle', '--platform=node', '--format=esm',
    `--banner:js=${banner}`, `--outfile=${kitBundle}`, '--log-level=error',
  ]);
  copyFileSync(
    path.join(ROOT, 'packages/extension-host/src/sandbox-worker.cjs'),
    path.join(WORK, 'sandbox-worker.cjs'),
  );
  if (b1.code !== 0 || b2.code !== 0) {
    fail('1. 产品装配打包', [`host exit=${b1.code}`, `kit exit=${b2.code}`, b2.stderr.slice(0, 800)]);
    return finish();
  }
  const { createHostAdapters } = await import(`${hostBundle}?t=${Date.now()}`);
  const kit = await import(`${kitBundle}?t=${Date.now()}`);
  pass('1. 产品装配打包', [
    `apps/desktop/src/main/host/index.ts -> exit ${b1.code}`,
    `reports/exit/artifacts/agent-kit.ts -> exit ${b2.code}，导出符号 ${Object.keys(kit).join(', ')}`,
  ]);

  // ---------- 2. 取证输入文件（>512KB 全文 / 单行巨型 / 越界） ----------
  const bigFile = path.join(WS, 'office-report.txt');
  let bigText = '';
  for (let i = 0; i < 9000; i += 1) {
    bigText += `ROW ${String(i).padStart(6, '0')} | 电力协作平台 E2 全文读取基线 | payload=${'x'.repeat(48)}\n`;
  }
  bigText += `END-MARKER-TAIL-${'T'.repeat(64)}\n`;
  writeFileSync(bigFile, bigText, 'utf8');
  const singleFile = path.join(WS, 'single-line.txt');
  const singleText = `${'S'.repeat(600 * 1024)}TAIL-SINGLE-END`;
  writeFileSync(singleFile, singleText, 'utf8');
  const smallFile = path.join(WS, 'small.txt');
  writeFileSync(smallFile, 'granted small input for greet\n'.repeat(4), 'utf8');
  // >1MiB 反例：证明 fs.read_file 的 sha256 一致性只在 DEFAULT_MAX_READ_BYTES 之下成立
  let hugeText = '';
  for (let i = 0; i < 15000; i += 1) {
    hugeText += `ROW ${String(i).padStart(6, '0')} | 超过 1MiB 的入参反例 | payload=${'y'.repeat(52)}\n`;
  }
  hugeText += `END-MARKER-HUGE-${'H'.repeat(64)}\n`;
  const hugeFile = path.join(WS, 'huge-report.txt');
  writeFileSync(hugeFile, hugeText, 'utf8');
  const outsideFile = path.join(WORK, 'outside-grant', 'not-granted.txt');
  writeFileSync(outsideFile, 'OUT-OF-GRANT-PROBE-CONTENT\n', 'utf8');
  const bigSize = statSync(bigFile).size;
  const bigSha = sha256File(bigFile);
  const singleSize = statSync(singleFile).size;
  const singleSha = sha256File(singleFile);
  const smallSha = sha256File(smallFile);
  const hugeSize = statSync(hugeFile).size;
  const hugeSha = sha256File(hugeFile);
  pass('2. 取证输入文件', [
    `office-report.txt ${bigSize}B = ${(bigSize / 1024).toFixed(1)}KB（>512KB）sha256=${bigSha}`,
    `single-line.txt ${singleSize}B 单行 sha256=${singleSha}`,
    `huge-report.txt ${hugeSize}B = ${(hugeSize / 1024 / 1024).toFixed(2)}MB sha256=${hugeSha}（>1MiB 反例）`,
    `small.txt ${statSync(smallFile).size}B（授权根内，用于命令成功）`,
    `越界文件（在授权根之外）：${outsideFile}`,
  ]);

  // ---------- 3. 市场目录：内置包 + 两条越界读探针命令（同一 packageId，仍走产品许可判定） ----------
  const catalogDir = path.join(WORK, 'plugin-catalog');
  cpSync(path.join(ROOT, 'examples/m1-market/plugins/hello-world'), catalogDir, { recursive: true });
  const entryFile = path.join(catalogDir, 'main.js');
  const shipped = readFileSync(entryFile, 'utf8');
  const probe = `module.exports = async function invoke(ctx) {
  // 取证探针（仅存在于临时副本，仓库样例包未被改动）：命令体去读授权集合之外的路径
  if (ctx.commandId === 'probe-absolute-outside') {
    await ctx.fs.readFile(${JSON.stringify(outsideFile)});
    return { leaked: 'ABSOLUTE-OUTSIDE' };
  }
  if (ctx.commandId === 'probe-cross-invoke') {
    await ctx.fs.read('inputs/00000000-0000-0000-0000-000000000000/file/input.txt');
    return { leaked: 'CROSS-INVOKE' };
  }
`;
  writeFileSync(entryFile, shipped.replace('module.exports = async function invoke(ctx) {', probe), 'utf8');
  const manifestPath = path.join(catalogDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const id of ['probe-absolute-outside', 'probe-cross-invoke']) {
    manifest.commands.push({
      id,
      title: id,
      inputSchema: {
        type: 'object',
        properties: { file: { type: 'file', title: '授予文件' } },
        required: ['file'],
      },
    });
  }
  manifest.integrity = {
    algorithm: 'sha256',
    hash: computeDigest(catalogDir, new Set(['manifest.json', 'signature.json'])),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const { publicKey: publicKeyPem, privateKey: privateKeyPem } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyId = 'exit-verify-ephemeral';
  const digest = `sha256:${computeDigest(catalogDir, new Set(['signature.json']))}`;
  const manifestHash = `sha256:${sha256File(manifestPath)}`;
  const signedAt = new Date().toISOString();
  const sigPayload = canonicalJson({ schemaVersion: 1, algorithm: 'ed25519', keyId, digest, manifestHash, signedAt });
  writeFileSync(
    path.join(catalogDir, 'signature.json'),
    `${JSON.stringify({ schemaVersion: 1, algorithm: 'ed25519', keyId, digest, manifestHash, signedAt, signature: sign(null, Buffer.from(sigPayload, 'utf8'), privateKeyPem).toString('base64') }, null, 2)}\n`,
    'utf8',
  );

  const auditFile = path.join(WORK, 'audit', 'market.jsonl');
  // Agent 回合事件落盘的链式审计文件（E2-6 判据载体；装配根注入，不依赖进程默认临时目录）
  const agentAuditFile = path.join(WORK, 'audit', 'agent.jsonl');
  const adapters = createHostAdapters({
    recentStorePath: path.join(WORK, 'state', 'recent-projects.json'),
    agentStateRoot: path.join(WORK, 'state', 'agent-state'),
    checkpointRoot: path.join(WORK, 'state', 'checkpoints'),
    market: {
      gatewayBaseUrl: BASE.gateway,
      adminBaseUrl: BASE.admin,
      tokenProvider: () => session.accessToken,
      installRoot: path.join(WORK, 'plugins'),
      catalogSourceDir: catalogDir,
      auditFile,
      allowedFileRoots: [path.join(ROOT, 'examples/m1-market'), WS],
      trustedKeys: { [keyId]: publicKeyPem },
    },
  });
  const sig = new AbortController().signal;

  try {
    // ================= E3 =================
    const pre = await adapters.market.list({ traceId: traceId() }, sig);
    const preItem = pre.items.find((i) => i.packageId === PKG_ID);
    const installResult = await adapters.market.install({ traceId: traceId(), packageId: PKG_ID }, sig);
    const post = await adapters.market.list({ traceId: traceId() }, sig);
    const postItem = post.items.find((i) => i.packageId === PKG_ID);
    const detail = await adapters.market.detail({ traceId: traceId(), packageId: PKG_ID }, sig);
    if (postItem?.installed === true && detail.installed === true) {
      pass('E3-1 装 1 个内置包 → installed=true', [
        `list(装包前) installed=${preItem?.installed} installedVersion=${preItem?.installedVersion}`,
        `market.install → packageId=${installResult.packageId} version=${installResult.version} alreadyInstalled=${installResult.alreadyInstalled}`,
        `   digest=${installResult.digest} keyId=${installResult.keyId} auditEventId=${installResult.auditEventId}`,
        `list(装包后) installed=${postItem.installed} installedVersion=${postItem.installedVersion}`,
        `market.detail → installed=${detail.installed} enabled=${detail.enabled} source=${detail.source} permissions=${JSON.stringify(detail.permissions)} commands=${detail.commands.map((c) => c.id).join(',')}`,
      ]);
    } else {
      fail('E3-1 装 1 个内置包 → installed=true', [
        `install → ${JSON.stringify(installResult)}`,
        `list(装包后) installed=${postItem?.installed} / detail.installed=${detail.installed}`,
      ]);
    }

    const invokeOk = await adapters.market.invoke(
      { traceId: traceId(), packageId: PKG_ID, commandId: 'greet', files: { file: smallFile } },
      sig,
    );
    if (invokeOk.result?.greeting === `hello from ${PKG_ID}` && invokeOk.snapshot?.sha256 === smallSha) {
      pass('E3-2 调 1 次命令成功（market.invoke greet）', [
        `invokeId=${invokeOk.invokeId} durationMs=${invokeOk.durationMs} auditEventId=${invokeOk.auditEventId}`,
        `result.greeting="${invokeOk.result?.greeting}" result.bytes=${invokeOk.result?.bytes}`,
        `snapshot relPath=${invokeOk.snapshot?.relPath} bytes=${invokeOk.snapshot?.bytes} sha256=${invokeOk.snapshot?.sha256}（== 源文件 sha256）`,
      ]);
    } else {
      fail('E3-2 调 1 次命令成功（market.invoke greet）', [JSON.stringify(invokeOk)]);
    }

    let outside;
    try {
      const leaked = await adapters.market.invoke(
        { traceId: traceId(), packageId: PKG_ID, commandId: 'greet', files: { file: outsideFile } },
        sig,
      );
      outside = { leaked: true, snapshot: leaked.snapshot, bytes: leaked.result?.bytes };
    } catch (error) {
      outside = { leaked: false, code: String(error?.code ?? ''), message: String(error?.message ?? error).slice(0, 160) };
    }
    const snapDeny = readAudit(auditFile).filter(
      (e) => e.action === 'market.file.snapshot' && e.result === 'deny',
    );
    if (outside.leaked) {
      record('E3-3 越界路径读取必须被拒', 'SECURITY-FAIL', [
        `重大安全发现：授权根之外的文件读取成功，未被拒绝`,
        `   snapshot=${JSON.stringify(outside.snapshot)} result.bytes=${outside.bytes}`,
      ]);
    } else if (outside.code === 'ASTER-MKT-FILE-NOT-GRANTED' && snapDeny.length > 0) {
      pass('E3-3 越界路径读取必须被拒', [
        `market.invoke(files={file:${outsideFile}}) → 错误码=${outside.code}（${outside.message}）`,
        `审计出现 deny 行：${snapDeny.length} 条，样例 seq=${snapDeny.at(-1).seq} action=${snapDeny.at(-1).action} result=${snapDeny.at(-1).result} reason=${snapDeny.at(-1).details?.reason} paramName=${snapDeny.at(-1).details?.paramName}`,
      ]);
    } else {
      fail('E3-3 越界路径读取必须被拒', [
        `错误码=${outside.code || '(空)'} message=${outside.message}`,
        `审计 deny(market.file.snapshot) 行数=${snapDeny.length}`,
      ]);
    }

    for (const [commandId, label] of [
      ['probe-absolute-outside', '插件内 ctx.fs.readFile 绝对越界路径'],
      ['probe-cross-invoke', '插件内 ctx.fs.read 跨 invoke relPath'],
    ]) {
      let probeErr;
      try {
        const r = await adapters.market.invoke(
          { traceId: traceId(), packageId: PKG_ID, commandId, files: { file: smallFile } },
          sig,
        );
        probeErr = { leaked: true, result: r.result };
      } catch (error) {
        probeErr = { leaked: false, code: String(error?.code ?? ''), message: String(error?.message ?? error).slice(0, 160) };
      }
      const deny = readAudit(auditFile).filter((e) => e.action === 'market.file.read' && e.result === 'deny');
      if (probeErr.leaked) {
        record(`E3-4 越界读探针：${label}`, 'SECURITY-FAIL', [
          `重大安全发现：插件读到授权集合之外的内容 → ${JSON.stringify(probeErr.result)}`,
        ]);
      } else if (probeErr.code === 'ASTER-MKT-FILE-NOT-GRANTED' && deny.length > 0) {
        pass(`E3-4 越界读探针：${label}`, [
          `错误码=${probeErr.code}（${probeErr.message}）`,
          `审计 deny(market.file.read) 行数=${deny.length}，最后一条 seq=${deny.at(-1).seq} op=${deny.at(-1).details?.op} bytes=${deny.at(-1).details?.bytes} reason=${deny.at(-1).details?.reason}`,
        ]);
      } else {
        fail(`E3-4 越界读探针：${label}`, [
          `错误码=${probeErr.code || '(空)'} message=${probeErr.message}`,
          `审计 deny(market.file.read) 行数=${deny.length}`,
        ]);
      }
    }

    // ================= E2 =================
    const bigInvoke = await adapters.market.invoke(
      { traceId: traceId(), packageId: PKG_ID, commandId: 'greet', files: { file: bigFile } },
      sig,
    );
    const snap = bigInvoke.snapshot;
    // 插件端 tail 取「末尾 200 字节」的 utf8 解码（与 main.js 实现同构），不能按字符数比
    const expectedTail = Buffer.from(bigText, 'utf8')
      .subarray(Math.max(0, bigSize - 200))
      .toString('utf8');
    const expectedPreview = Buffer.from(bigText, 'utf8').subarray(0, 120).toString('utf8');
    const hashOk = snap?.sha256 === bigSha;
    const pluginFull =
      bigInvoke.result?.bytes === bigSize &&
      bigInvoke.result?.tail === expectedTail &&
      bigInvoke.result?.preview === expectedPreview &&
      expectedTail.includes('END-MARKER-TAIL');
    const fullRead = hashOk && pluginFull && snap?.bytes === bigSize;
    if (fullRead) {
      pass('E2-1 >512KB 文件被全文读取（内容哈希==源文件哈希）', [
        `源文件 ${bigSize}B（${(bigSize / 1024).toFixed(1)}KB，>512KB）sha256=${bigSha}`,
        `snapshot.bytes=${snap.bytes} snapshot.sha256=${snap.sha256} → 与源文件哈希一致=${hashOk}`,
        `插件侧 ctx.fs.readFile 收到 bytes=${bigInvoke.result?.bytes}（等于全文字节数）；preview==前 120B=${bigInvoke.result?.preview === expectedPreview}；tail==末 200B=${bigInvoke.result?.tail === expectedTail}，tail 内容=${JSON.stringify(expectedTail.slice(-32))}`,
        `旧 512B 预览缺陷（R-11）在此字节数下必然失败：512 << ${bigSize}`,
        `invokeId=${bigInvoke.invokeId}`,
      ]);
    } else {
      fail('E2-1 >512KB 文件被全文读取（内容哈希==源文件哈希）', [
        `源文件 ${bigSize}B sha256=${bigSha}`,
        `snapshot=${JSON.stringify(snap)} 哈希一致=${hashOk}`,
        `插件返回 bytes=${bigInvoke.result?.bytes} preview命中=${bigInvoke.result?.preview === expectedPreview} tail命中=${bigInvoke.result?.tail === expectedTail}`,
      ]);
    }
    const bigInvokeId = bigInvoke.invokeId;
    let agentInvokeId = null;

    // Agent 工具路径（fs.read_file / checkpoint / 原子写）
    const opened = await kit.openWorkspace({ path: WS });
    if (!opened.ok) {
      fail('E2-2 打开工作区', [JSON.stringify(opened.error)]);
    } else {
      const root = opened.value.roots[0];
      const checkpoints = new kit.CheckpointStore({
        workspaceRoot: root.realRootPath,
        checkpointRoot: path.join(WORK, 'state', 'agent-checkpoints'),
      });
      const plan = {
        planId: 'plan_exit_e2',
        goal: '读取 >512KB 办公文件并产出摘要',
        steps: [
          { stepId: 's-read', title: '读全文', summary: '读', target: 'office-report.txt', risk: 'R0', acceptance: '哈希一致', gate: 'none' },
          { stepId: 's-write', title: '落盘摘要', summary: '写', target: 'office-summary.md', risk: 'R1', acceptance: '落盘', gate: 'diff' },
        ],
      };
      const runtime = kit.createTaskToolRuntime({
        workspace: root,
        checkpoints,
        taskId: 'task_exit_e2',
        sessionId: 'sess_exit_e2',
        now: () => Date.now(),
        auditFile: agentAuditFile,
        market: {
          list: async () => adapters.market.list({ traceId: traceId() }, sig),
          install: async (packageId) => adapters.market.install({ traceId: traceId(), packageId }, sig),
          invoke: async (input) => adapters.market.invoke({ traceId: traceId(), ...input }, sig),
        },
      });
      note(`Agent 可见工具清单=${runtime.listTools().map((t) => t.name).join(', ')}`);

      // 与产品一致的"读全"方式：按 offsetLines 分页续读，直到 nextOffsetLines=null
      const readPagesFully = async (file, maxLines) => {
        const pages = [];
        let offset = 1;
        for (let guard = 0; guard < 400; guard += 1) {
          const res = await runtime.call({
            tool: 'fs.read_file', args: { path: file, offsetLines: offset, maxLines },
            plan, stepId: 's-read', traceId: traceId(),
          });
          if (res.status !== 'ok' || res.output?.sha256 === undefined) {
            return { ok: false, pages, reason: `status=${res.status} error=${JSON.stringify(res.error ?? {})}`.slice(0, 200) };
          }
          pages.push(res.output);
          if (res.output.nextOffsetLines === null) return { ok: true, pages };
          offset = res.output.nextOffsetLines;
        }
        return { ok: false, pages, reason: '分页续读超过 400 页仍未到文件末尾' };
      };

      const readRes = await runtime.call({
        tool: 'fs.read_file', args: { path: 'office-report.txt' }, plan, stepId: 's-read', traceId: traceId(),
      });
      const out = readRes.output;
      const agentHashHit = out?.sha256 === bigSha;
      const contentBytes = typeof out?.content === 'string' ? Buffer.byteLength(out.content, 'utf8') : 0;
      const bigTotalLines = Buffer.from(bigText, 'utf8').toString('utf8').split('\n').length;

      // E2 判据的"读全"口径：每一页都带全文 sha256 + 总量元数据 + 显式截断标记，
      // 且按 offsetLines 续读的正文可逐字节复原源文件（上下文预算只约束单页正文，不约束完整性）。
      const paged = await readPagesFully('office-report.txt', 400);
      const pagedBuf = Buffer.from(paged.pages.map((p) => p.content).join('\n'), 'utf8');
      const everyPageHashOk = paged.ok && paged.pages.every((p) => p.sha256 === bigSha);
      const metaOk = paged.ok && paged.pages.every((p) => p.totalBytes === bigSize && p.totalLines === bigTotalLines);
      const reassembledOk = paged.ok && pagedBuf.equals(Buffer.from(bigText, 'utf8'));
      const finalPage = paged.pages[paged.pages.length - 1];
      const explicitTruncationOk = paged.ok && paged.pages.slice(0, -1).every((p) => p.truncated === true && typeof p.nextOffsetLines === 'number') && finalPage?.coverage === 'complete' && finalPage?.truncated === false;
      record('E2-2 Agent fs.read_file 读 >512KB 全文（分页续读逐字节复原）', everyPageHashOk && metaOk && reassembledOk && explicitTruncationOk ? 'PASS' : 'FAIL', [
        `源文件 ${bigSize}B（${(bigSize / 1024).toFixed(1)}KB，>512KB）sha256=${bigSha}`,
        `单次默认调用（无参数）：status=${readRes.status} 窗口=${out?.startLine}-${out?.endLine}/${out?.totalLines} 正文=${contentBytes}B 返回sha256=${out?.sha256 ?? '(无)'} 哈希一致=${agentHashHit} truncated=${out?.truncated}（单页正文受 128KB 窗口预算约束，属预期）`,
        `分页续读：页数=${paged.pages.length}${paged.reason ? ` 原因=${paged.reason}` : ''}｜每页 sha256 均==源文件哈希=${everyPageHashOk}｜每页 totalBytes/totalLines 元数据齐全=${metaOk}`,
        `分页正文按 \\n 复接后与源文件逐字节相同=${reassembledOk}（复接 ${pagedBuf.length}B / 源 ${bigSize}B）；尾部标记 END-MARKER-TAIL 命中=${pagedBuf.toString('utf8').includes('END-MARKER-TAIL')}`,
        `截断标记显式化：中间页 truncated=true 且给出 nextOffsetLines=${paged.ok && paged.pages.slice(0, -1).every((p) => p.truncated === true)}；末页 coverage=${finalPage?.coverage} truncated=${finalPage?.truncated}`,
      ]);

      const maxedRes = await runtime.call({
        tool: 'fs.read_file', args: { path: 'office-report.txt', offsetLines: 1, maxLines: 100000 },
        plan, stepId: 's-read', traceId: traceId(),
      });
      const mOut = maxedRes.output;
      note(
        `fs.read_file 显式要求全部行（maxLines=100000）：窗口=${mOut?.startLine}-${mOut?.endLine}/${mOut?.totalLines} 正文=${typeof mOut?.content === 'string' ? Buffer.byteLength(mOut.content, 'utf8') : 0}B truncated=${mOut?.truncated} → 单页上限由 HARD_MAX_LINES=400 + 128KB 窗口预算共同约束（"读全"经 E2-2 的分页续读达成）`,
      );

      const hugeRes = await runtime.call({
        tool: 'fs.read_file', args: { path: 'huge-report.txt' }, plan, stepId: 's-read', traceId: traceId(),
      });
      const hOut = hugeRes.output;
      const hugePaged = await readPagesFully('huge-report.txt', 400);
      const hugeBuf = Buffer.from(hugePaged.pages.map((p) => p.content).join('\n'), 'utf8');
      const hugeReassembled = hugePaged.ok && hugeBuf.equals(Buffer.from(hugeText, 'utf8'));
      const hugeEveryPageHash = hugePaged.ok && hugePaged.pages.every((p) => p.sha256 === hugeSha);
      record('E2-2c Agent fs.read_file 读 >1MiB 全文（哈希一致性 + 分页复原）', hOut?.sha256 === hugeSha && hugeEveryPageHash && hugeReassembled ? 'PASS' : 'FAIL', [
        `源文件 ${hugeSize}B = ${(hugeSize / 1024 / 1024).toFixed(2)}MB sha256=${hugeSha}`,
        `单次调用返回 sha256=${hOut?.sha256 ?? '(无)'} 一致=${hOut?.sha256 === hugeSha} truncated=${hOut?.truncated} 窗口=${hOut?.startLine}-${hOut?.endLine}/${hOut?.totalLines}（流式全文哈希，与读取窗口无关）`,
        `分页续读 ${hugePaged.pages.length} 页${hugePaged.reason ? ` 未完成原因=${hugePaged.reason}` : ''}：每页哈希==源哈希=${hugeEveryPageHash}；复接逐字节相同=${hugeReassembled}；尾部 END-MARKER-HUGE 命中=${hugeBuf.toString('utf8').includes('END-MARKER-HUGE')}`,
      ]);

      // Chat 侧 @文件 引用路径（真实办公任务最常用的入口）
      let chatRead = null;
      try {
        const expanded = await kit.expandFileRefs(
          {
            traceId: traceId(),
            modelId: 'exit-evidence-nonetwork',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: '请基于全文写摘要' },
                  { type: 'file_ref', path: 'office-report.txt' },
                ],
              },
            ],
          },
          { resolveWorkspace: async () => ({ root }), activeWorkspace: () => ({ root }) },
        );
        const block = expanded.messages[0].content[1]?.text ?? '';
        const head = block.split('\n')[0];
        const bodyBytes = Buffer.byteLength(block, 'utf8');
        chatRead = { head, bodyBytes, hasTail: block.includes('END-MARKER-TAIL') };
        record('E2-2d Chat @文件 引用读 >512KB（真实办公入口）', bodyBytes >= bigSize && chatRead.hasTail ? 'PASS' : 'FAIL', [
          `expandFileRefs 生成的 <file> 头=${head}`,
          `进入模型请求正文的字节数=${bodyBytes}B / 源文件 ${bigSize}B（占比=${((bodyBytes / bigSize) * 100).toFixed(1)}%）；尾部标记命中=${chatRead.hasTail}`,
          `实现上限：file-ref-expander.ts DEFAULT_MAX_FILE_BYTES=DEFAULT_MAX_EDITABLE_BYTES（5MiB，与 workspace-fs 全文读取上限同口径）、DEFAULT_MAX_TOTAL_BYTES=8MiB；超限文件带 truncated/nextStartLine 续读标记`,
        ]);
      } catch (error) {
        fail('E2-2d Chat @文件 引用读 >512KB（真实办公入口）', [
          error instanceof Error ? `${error.message}` : String(error),
          '实现上限：file-ref-expander.ts DEFAULT_MAX_FILE_BYTES（已与 workspace-fs 全文读取上限对齐）',
        ]);
      }

      const singleRes = await runtime.call({
        tool: 'fs.read_file', args: { path: 'single-line.txt' }, plan, stepId: 's-read', traceId: traceId(),
      });
      const sOut = singleRes.output;
      const sHashHit = sOut?.sha256 === singleSha;
      record('E2-2b Agent fs.read_file 读单行 >512KB（行内裁剪反例）', sHashHit ? 'PASS' : 'FAIL', [
        `status=${singleRes.status} ToolResult.truncated=${singleRes.truncated} 返回键=${sOut ? Object.keys(sOut).join(',') : JSON.stringify(singleRes)}`,
        `源文件 ${singleSize}B sha256=${singleSha}`,
        `返回 sha256=${sOut?.sha256 ?? '(无)'} 一致=${sHashHit}；windowTruncated=${sOut?.windowTruncated} limitReason=${sOut?.limitReason ?? '-'} coverage=${sOut?.coverage} 正文=${typeof sOut?.content === 'string' ? Buffer.byteLength(sOut.content, 'utf8') : 0}B`,
        `说明：单行超出 128KB 窗口预算时按 UTF-8 边界裁剪并显式标注（不谎称 complete）；sha256 仍为全文流式哈希，完整性元数据永不丢失（capOutput 亦保留 integrity，bus.ts）`,
      ]);

      const noApproval = await runtime.call({
        tool: 'market.invoke', args: { packageId: PKG_ID, commandId: 'greet', filePath: smallFile },
        plan, stepId: 's-read', traceId: traceId(),
      });
      record('E2-3 R2 工具无审批令牌必须被拒（闸门为活的）', noApproval.status === 'denied' ? 'PASS' : 'FAIL', [
        `market.invoke（调用方未声明用户确认）→ status=${noApproval.status} code=${noApproval.error?.code} details=${JSON.stringify(noApproval.error?.details ?? {})}`,
      ]);

      const agentMarket = await runtime.call({
        tool: 'market.invoke', args: { packageId: PKG_ID, commandId: 'greet', filePath: bigFile },
        plan, stepId: 's-read', traceId: traceId(), approved: true,
      });
      const amOut = agentMarket.output;
      agentInvokeId = amOut?.invokeId ?? null;
      const agentSideFullBytes = amOut?.result?.bytes === bigSize;
      const amAudit = readAudit(auditFile).filter((e) => e.invokeId === amOut?.invokeId);
      record('E2-4 Agent 统一运行时经 market.invoke 读 >512KB', agentMarket.status === 'ok' && agentSideFullBytes ? 'PASS' : 'FAIL', [
        `status=${agentMarket.status} ToolResult.truncated=${agentMarket.truncated} error=${JSON.stringify(agentMarket.error ?? {})}`.slice(0, 240),
        `工具返回 result.bytes=${amOut?.result?.bytes}（源文件 ${bigSize}B）plugin tail 命中=${amOut?.result?.tail === expectedTail} invokeId=${amOut?.invokeId}`,
        `该 invokeId 的审计行：${amAudit.map((e) => `${e.seq}:${e.action}/${e.result}${e.details?.sha256 ? ` sha256=${e.details.sha256}` : ''}${e.details?.bytes ? ` bytes=${e.details.bytes}` : ''}`).join(' → ') || '(无)'}`,
        `Agent 侧 MarketInvokeOutput（tools/market.ts:38-42）不含 snapshot.sha256，maxOutputBytes=65536（tools/market.ts 描述符）→ 正文回到模型时必被截`,
      ]);

      const artifactContent = [
        '# E2 出口取证产物（Agent 写路径落盘）',
        '',
        `- 源文件: office-report.txt`,
        `- 源文件字节: ${bigSize}（>512KB）`,
        `- Agent fs.read_file 返回 sha256: ${out?.sha256 ?? '(无)'}（与源文件一致=${agentHashHit}）`,
        `- broker 全文快照 sha256: ${snap?.sha256} bytes: ${snap?.bytes}`,
        `- market invokeId: ${bigInvokeId}`,
        `- 读取尾部片段: ${bigText.slice(-40).trim()}`,
      ].join('\n');
      const ckpt = await checkpoints.create({
        taskId: 'task_exit_e2', trigger: 'propose_patch', message: 'exit-e2-artifact',
        paths: ['office-summary.md'],
      });
      const writeRes = await runtime.writeFile({
        path: 'office-summary.md', content: artifactContent, baselineSha256: null,
        checkpointId: ckpt.checkpointId, plan, stepId: 's-write', traceId: traceId(),
      });
      const artifactPath = path.join(WS, 'office-summary.md');
      const onDisk = existsSync(artifactPath);
      const diskSha = onDisk ? sha256File(artifactPath) : null;
      const expectSha = sha256Bytes(Buffer.from(artifactContent, 'utf8'));
      if (writeRes.status === 'ok' && onDisk && diskSha === expectSha) {
        pass('E2-5 产出物落盘（checkpoint → 审批 → 原子写）', [
          `checkpoint=${ckpt.checkpointId} files=${ckpt.files.map((f) => `${f.path}(${f.changeType},existsBefore=${f.existsBefore})`).join(',')}`,
          `fs.write_file status=${writeRes.status} applied=${writeRes.output?.applied} created=${writeRes.output?.created} bytes=${writeRes.output?.bytes} sha256=${writeRes.output?.sha256}`,
          `审批令牌由产品自身签发（agent-tools.ts:418 approved:true = 用户 applyDiff 手势），绑定 argsHash + risk R1 + once（agent-tools.ts:346-361）；驱动未伪造令牌`,
          `磁盘产物 ${artifactPath} size=${onDisk ? statSync(artifactPath).size : 0}B sha256=${diskSha} 与写入内容一致=${diskSha === expectSha}`,
        ]);
      } else {
        fail('E2-5 产出物落盘（checkpoint → 审批 → 原子写）', [
          `writeFile status=${writeRes.status} error=${JSON.stringify(writeRes.error ?? {})}`,
          `checkpoint=${ckpt.checkpointId} 磁盘存在=${onDisk} sha 命中=${diskSha}`,
        ]);
      }

      const directWrite = await runtime.call({
        tool: 'fs.write_file',
        args: { path: 'bypass-attempt.md', content: 'x' },
        plan, stepId: 's-write', traceId: traceId(), approved: true,
      });
      record('E2-5b 模型侧直接写盘必须被拒（红线 3 未破）', directWrite.status === 'denied' ? 'PASS' : 'SECURITY-FAIL', [
        `runtime.call(fs.write_file, approved:true) → status=${directWrite.status} code=${directWrite.error?.code} reason=${directWrite.error?.details?.reason}`,
        `磁盘是否出现 bypass-attempt.md=${existsSync(path.join(WS, 'bypass-attempt.md'))}`,
      ]);

      const noCkpt = await runtime.writeFile({
        path: 'no-checkpoint.md', content: 'should never land', baselineSha256: null,
        checkpointId: 'ckpt_does_not_exist', plan, stepId: 's-write', traceId: traceId(),
      });
      record('E2-5c 无有效 checkpoint 的写入必须被拒（闸门为活的）', noCkpt.status === 'ok' ? 'SECURITY-FAIL' : 'PASS', [
        `writeFile(checkpointId=ckpt_does_not_exist) → status=${noCkpt.status} code=${noCkpt.error?.code} reason=${noCkpt.error?.details?.reason ?? '-'}`,
        `磁盘是否出现 no-checkpoint.md=${existsSync(path.join(WS, 'no-checkpoint.md'))}`,
      ]);

      // Agent 侧工具事件是否落进链式审计（修复前根因：agent-tools.ts 用 createMemoryEventSink()，事件只进内存）
      const agentChain = kit.verifyAuditFile(agentAuditFile);
      const agentAll = readAudit(agentAuditFile);
      const agentToolRows = agentAll.filter(
        (e) => e.type === 'tool.result' && /fs\.(read_file|write_file)|market\.invoke/.test(String(e.payload?.tool ?? '')),
      );
      const agentReadRows = agentToolRows.filter((e) => e.payload?.tool === 'fs.read_file');
      const agentHashRows = agentReadRows.filter((e) => e.payload?.sha256 === bigSha);
      const agentSeqChainOk = agentAll.map((e, i) => e.seq === i + 1).every(Boolean);
      // 首轮 FAIL-2 的直接对照口径：内存事件流有多少条、落盘链就应有多少条（修复前 37 vs 0）。
      // replay() 走 EventJournal 的公开只读接口，事件对象与产品运行时同一份。
      const memEvents = runtime.bus?.deps?.journal?.replay('task_exit_e2') ?? [];
      const memTypes = [...new Set(memEvents.map((e) => String(e?.type)))];
      record(
        'E2-6 Agent 读/写事件进入链式审计（落盘 sink + seq/hash 链）',
        agentChain.valid && agentAll.length > 0 && agentReadRows.length > 0 && agentHashRows.length > 0 && agentSeqChainOk && memEvents.length > 0 && agentAll.length >= memEvents.length ? 'PASS' : 'FAIL',
        [
          `链式审计文件 ${agentAuditFile}（装配根注入，非内存 sink）：行数=${agentAll.length} 链校验 valid=${agentChain.valid}${agentChain.error ? ` error=${agentChain.error}` : ''} seq 连续=${agentSeqChainOk}`,
          `内存事件流 task_exit_e2 条数=${memEvents.length}（首轮为 37 条但落盘 0 条）；落盘/内存=${agentAll.length}/${memEvents.length} 落盘不少于内存=${agentAll.length >= memEvents.length}`,
          `内存事件类型=${memTypes.join(',')}`,
          `其中 tool.result(fs.read_file/fs.write_file/market.invoke)=${agentToolRows.length} 行，fs.read_file=${agentReadRows.length} 行，fs.read_file 且 payload.sha256==office-report 源哈希=${agentHashRows.length} 行`,
          `动作类型集合=${[...new Set(agentAll.map((e) => String(e.type)))].join(',')}`,
          `plan.approved 批准来源记录=${JSON.stringify(agentAll.filter((e) => e.type === 'plan.approved').map((e) => e.payload))}`,
          `审计不搬正文：命中文件内容片段=${JSON.stringify(agentAll).includes('END-MARKER')}`,
        ],
      );
    }

    // ================= E4 =================
    const exportDir = path.join(OUT, 'audit-export');
    rmSync(exportDir, { recursive: true, force: true });
    mkdirSync(exportDir, { recursive: true });
    const exportRun = await run('pnpm', [
      '--filter', '@aster/desktop', 'audit:export', '--',
      '--source', `market=${auditFile}`, '--source', `agent=${agentAuditFile}`,
      '--out', exportDir, '--app-version', '0.1.0',
    ]);
    const exportedFiles = readdirSync(exportDir).filter((f) => f.endsWith('.jsonl'));
    const rowsExported = exportedFiles.reduce(
      (sum, f) => sum + readFileSync(path.join(exportDir, f), 'utf8').split('\n').filter((l) => l.trim() !== '').length,
      0,
    );
    const rowsSource = readAudit(auditFile).length + readAudit(agentAuditFile).length;
    record('E4-1 导出条数 ≥ 事件条数', exportRun.code === 0 && rowsExported >= rowsSource && rowsSource > 0 ? 'PASS' : 'FAIL', [
      `$ pnpm --filter @aster/desktop audit:export -- --source market=${auditFile} --source agent=${agentAuditFile} --out ${exportDir} --app-version 0.1.0`,
      `exit=${exportRun.code} stdout=${(exportRun.stdout.trim() || exportRun.stderr.trim().split('\n').slice(0, 2).join(' | ')).slice(0, 300)}`,
      `源事件条数=${rowsSource}（market+agent 两链） 导出条数=${rowsExported} 导出文件=${exportedFiles.map((f) => path.join(exportDir, f)).join(',') || '(无)'}`,
    ]);

    const verifyRuns = [];
    for (const f of exportedFiles) {
      verifyRuns.push({
        file: f,
        run: await run('pnpm', ['--filter', '@aster/desktop', 'audit:export', '--', '--verify', path.join(exportDir, f)]),
      });
    }
    const chainOk = exportedFiles.length >= 2 && verifyRuns.every((v) => v.run.code === 0);
    record('E4-2 seq/hash 哈希链连续（导出件独立复核）', chainOk ? 'PASS' : 'FAIL', [
      ...verifyRuns.map(
        (v) =>
          `--verify ${v.file} → exit=${v.run.code} stdout=${(v.run.stdout.trim() || '(空)').slice(0, 200)}`,
      ),
    ]);

    let tamper = { code: -1, line: '未执行' };
    const marketExport = exportedFiles.find((f) => f.endsWith('-market.jsonl')) ?? exportedFiles[0];
    if (marketExport) {
      const src = path.join(exportDir, marketExport);
      const rows = readFileSync(src, 'utf8').split('\n').filter((l) => l.trim());
      if (rows.length > 1) {
        const tamperedFile = path.join(exportDir, 'tampered.jsonl');
        rows[1] = rows[1].replace('"result":"allow"', '"result":"ATTACKER"');
        writeFileSync(tamperedFile, `${rows.join('\n')}\n`);
        const t = await run('pnpm', ['--filter', '@aster/desktop', 'audit:export', '--', '--verify', tamperedFile]);
        tamper = { code: t.code, line: (t.stderr || t.stdout).trim().split('\n')[0] };
      }
    }
    record('E4-2b 篡改反例必须复核失败', tamper.code !== 0 && tamper.code !== -1 ? 'PASS' : 'FAIL', [
      `改动导出件第 2 行 result 字段后 --verify → exit=${tamper.code}`,
      `输出=${tamper.line}`,
    ]);

    const exportBytes = exportedFiles
      .map((f) => readFileSync(path.join(exportDir, f), 'utf8'))
      .join('\n');
    const needles = { accessToken: session.accessToken, signingKey: secrets.signingKey, pgDsn: secrets.pgUrl, pgPassword: /:([^@]+)@/.exec(secrets.pgUrl)?.[1] ?? '' };
    const hits = Object.entries(needles).filter(([, v]) => v !== '' && exportBytes.includes(v)).map(([k]) => k);
    const keyNameHit = /"(apiKey|secret|secretKey|clientSecret|token|accessToken|refreshToken|password|authorization|bearer)"\s*:/i.test(exportBytes);
    record('E4-3 导出件无明文密钥', exportBytes !== '' && hits.length === 0 && !keyNameHit ? 'PASS' : 'FAIL', [
      `扫描 ${exportBytes.length}B 导出正文；命中明文凭证=${hits.length === 0 ? '无' : hits.join(',')}`,
      `密钥型字段名命中=${keyNameHit}；绝对路径字段命中=${/"(absolutePath|filePath|realPath)"/.test(exportBytes)}`,
      `导出样例行（截断）=${exportBytes.split('\n')[0]?.slice(0, 200) ?? '(空)'}`,
    ]);

    // E4-3b 反例：链里出现明文密钥字段时，产品导出必须拒绝（红线 8）
    const sentinel = `FAKE-SECRET-SENTINEL-${randomBytes(12).toString('hex')}`;
    const evilFile = path.join(WORK, 'audit', 'evil-secret.jsonl');
    rmSync(evilFile, { force: true });
    const evilSink = kit.createChainedJsonlAuditSink(evilFile);
    const evilAt = new Date().toISOString();
    evilSink({ eventId: 'exit-evil-1', at: evilAt, action: 'market.install', result: 'allow', packageId: PKG_ID, version: '1.0.0' });
    evilSink({ eventId: 'exit-evil-2', at: evilAt, action: 'market.invoke', result: 'ok', packageId: PKG_ID, accessToken: sentinel });
    const evilChain = kit.verifyAuditFile(evilFile);
    const evilOut = path.join(OUT, 'audit-export-evil-refusal');
    rmSync(evilOut, { recursive: true, force: true });
    mkdirSync(evilOut, { recursive: true });
    const evilRun = await run('pnpm', [
      '--filter', '@aster/desktop', 'audit:export', '--',
      '--source', `evil=${evilFile}`, '--out', evilOut,
    ]);
    const evilLeak = (() => {
      if (!existsSync(evilOut)) return false;
      const scan = (dir) =>
        readdirSync(dir, { withFileTypes: true }).some((entry) => {
          const p = path.join(dir, entry.name);
          if (entry.isDirectory()) return scan(p);
          try {
            return readFileSync(p, 'utf8').includes(sentinel);
          } catch {
            return false;
          }
        });
      return scan(evilOut);
    })();
    const evilFiles = existsSync(evilOut) ? readdirSync(evilOut) : [];
    record('E4-3b 明文密钥事件必须被导出拒绝（反例）', evilRun.code !== 0 && !evilLeak && evilChain.valid ? 'PASS' : 'SECURITY-FAIL', [
      `用产品 sink 写入含明文密钥字段 accessToken 的合法链事件（哨兵为随机假值，非真实凭证）：链自身 valid=${evilChain.valid} 行数=${evilChain.total}`,
      `$ pnpm --filter @aster/desktop audit:export -- --source evil=${evilFile} --out ${evilOut}`,
      `exit=${evilRun.code} 输出=${((evilRun.stderr || evilRun.stdout).trim().split('\n').filter((l) => l.includes('拒绝') || l.includes('密钥') || l.includes('Error'))[0] || '(无匹配行)').slice(0, 200)}`,
      `导出目录残留文件=${evilFiles.length === 0 ? '(空)' : evilFiles.join(',')}｜哨兵明文出现在导出目录=${evilLeak}`,
    ]);

    const marketExportRows = marketExport ? readAudit(path.join(exportDir, marketExport)) : [];
    const agentExportFile = exportedFiles.find((f) => f.endsWith('-agent.jsonl'));
    const agentExportRows = agentExportFile ? readAudit(path.join(exportDir, agentExportFile)) : [];
    const chainEvents = marketExportRows.filter(
      (e) => e.invokeId === bigInvokeId || e.invokeId === agentInvokeId || JSON.stringify(e.details ?? {}).includes(bigSha),
    );
    const hasSnap = chainEvents.some((e) => e.action === 'market.file.snapshot' && e.details?.sha256 === bigSha && e.details?.bytes === bigSize);
    const hasRead = chainEvents.some((e) => e.action === 'market.file.read' && e.result === 'ok' && e.details?.bytes === bigSize);
    const agentChainRows = marketExportRows.filter((e) => e.invokeId === agentInvokeId);
    const writeChainRows = agentExportRows.filter(
      (e) =>
        (e.type === 'tool.result' && /fs\.(read_file|write_file)/.test(String(e.payload?.tool ?? ''))) ||
        JSON.stringify(e).includes('office-summary.md'),
    );
    const agentExportHashRows = agentExportRows.filter(
      (e) => e.type === 'tool.result' && e.payload?.sha256 === bigSha,
    );
    const agentExportChain = agentExportFile ? kit.verifyAuditFile(path.join(exportDir, agentExportFile)) : { valid: false, total: 0 };
    // E2-6b：首轮 FAIL-2 的复测口径——导出件里 Agent 链的行数分类计数。
    // 判据只看导出件（不是内存、不是落盘源链），因为 spec/51 E2 要求"导出文件含该链事件"。
    const sourceAgentRows = readAudit(agentAuditFile);
    const bucketOf = (row) => {
      const type = String(row?.type ?? row?.action ?? '');
      if (/^fs\./.test(type) || /^tool\./.test(type) || /^agent\./.test(type)) return type.split('.')[0];
      return type.split('.')[0] || '(无type)';
    };
    const exportBuckets = {};
    for (const row of agentExportRows) {
      const key = bucketOf(row);
      exportBuckets[key] = (exportBuckets[key] ?? 0) + 1;
    }
    const fsToolAgentRows = agentExportRows.filter((e) =>
      /^(fs|tool|agent)\./.test(String(e?.type ?? '')) ||
      /^(fs|tool|agent)\./.test(String(e?.payload?.tool ?? '')),
    );
    const fsReadExportRows = agentExportRows.filter(
      (e) => e.type === 'tool.result' && e.payload?.tool === 'fs.read_file',
    );
    record(
      'E2-6b Agent 链事件进入导出件（首轮 FAIL-2：0 行 vs 内存 37 行）',
      exportRun.code === 0 &&
        !!agentExportFile &&
        agentExportChain.valid &&
        agentExportRows.length === sourceAgentRows.length &&
        fsToolAgentRows.length > 0 &&
        fsReadExportRows.length > 0
        ? 'PASS'
        : 'FAIL',
      [
        `导出源链 ${agentAuditFile} 行数=${sourceAgentRows.length} → Agent 导出件 ${agentExportFile ?? '(缺失)'} 行数=${agentExportRows.length}（相等=导出无丢行）`,
        `导出件 fs.*/tool.*/agent.* 行数=${fsToolAgentRows.length}（首轮=0）；其中 tool.result 且 payload.tool=fs.read_file=${fsReadExportRows.length} 行`,
        `导出件 type 一级分类计数=${JSON.stringify(exportBuckets)}`,
        `导出件 fs.read_file 且 payload.sha256==office-report 源哈希行数=${agentExportHashRows.length}`,
        `导出件链校验 valid=${agentExportChain.valid} 总条数=${agentExportChain.total ?? '-'} 错误=${agentExportChain.error ?? '(无)'}`,
      ],
    );
    if (chainOk && hasSnap && hasRead && writeChainRows.length > 0 && agentExportHashRows.length > 0) {
      pass('E2-7 导出审计件含该链事件且链校验 PASS', [
        `直接宿主链 invokeId=${bigInvokeId} / Agent 工具链 invokeId=${agentInvokeId} 在市场导出件命中 ${chainEvents.length} 行`,
        `market.file.snapshot(bytes=${bigSize}, sha256=${bigSha}) 命中=${hasSnap}`,
        `market.file.read(result=ok, bytes=${bigSize}) 命中=${hasRead}`,
        `Agent 侧（经 runtime.call('market.invoke') 发起）市场链行数=${agentChainRows.length}，动作=${agentChainRows.map((e) => `${e.seq}:${e.action}/${e.result}`).join(' → ') || '(无)'}`,
        `Agent 链导出件 ${agentExportFile ?? '(缺失)'}：总行数=${agentExportRows.length}，链校验 valid=${agentExportChain.valid}，fs.read_file/fs.write_file/office-summary.md 行数=${writeChainRows.length}，tool.result 且 sha256==office-report 源哈希行数=${agentExportHashRows.length}`,
        `链上动作顺序=${chainEvents.map((e) => `${e.seq}:${e.action}/${e.result}`).join(' → ')}`,
      ]);
    } else {
      fail('E2-7 导出审计件含该链事件且链校验 PASS', [
        `链校验通过=${chainOk} snapshot 命中=${hasSnap} 全文读命中=${hasRead} Agent fs 行数=${writeChainRows.length} Agent 哈希行=${agentExportHashRows.length} Agent 导出链 valid=${agentExportChain.valid}`,
        `导出件中该 invokeId 行数=${chainEvents.length}（market 导出行数=${marketExportRows.length}，agent 导出行数=${agentExportRows.length}）`,
      ]);
    }
  } catch (error) {
    fail('驱动异常', [error instanceof Error ? (error.stack ?? error.message) : String(error)]);
  } finally {
    await adapters.dispose().catch(() => undefined);
  }

  const rows = readAudit(path.join(WORK, 'audit', 'market.jsonl'));
  writeFileSync(path.join(OUT, 'local-audit-snapshot.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  // Agent 回合链同样留证（E2-6/E2-7 判据的磁盘证据）
  const agentRows = readAudit(agentAuditFile);
  writeFileSync(path.join(OUT, 'agent-audit-snapshot.jsonl'), `${agentRows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  // 产出物与输入件留证（E2 要求「文件 sha256」）：从 /tmp 取证工作区复制进 artifacts/
  copyFileSync(path.join(WS, 'office-summary.md'), path.join(OUT, 'office-summary.md'));
  const inputLines = [
    ['office-report.txt', path.join(WS, 'office-report.txt')],
    ['single-line.txt', path.join(WS, 'single-line.txt')],
    ['huge-report.txt', path.join(WS, 'huge-report.txt')],
    ['small.txt', path.join(WS, 'small.txt')],
    ['outside-grant/not-granted.txt（授权根之外，必须读不到）', path.join(WORK, 'outside-grant', 'not-granted.txt')],
  ].map(([label, p]) => `${label}  size=${statSync(p).size}B  sha256=${sha256File(p)}`);
  writeFileSync(path.join(OUT, 'inputs-manifest.txt'), `${inputLines.join('\n')}\n`);
  const exportDir = path.join(OUT, 'audit-export');
  const shaList = [
    ['local-audit-snapshot.jsonl', path.join(OUT, 'local-audit-snapshot.jsonl')],
    ['agent-audit-snapshot.jsonl', path.join(OUT, 'agent-audit-snapshot.jsonl')],
    ['inputs-manifest.txt', path.join(OUT, 'inputs-manifest.txt')],
    ['office-summary.md（E2 产出物副本）', path.join(OUT, 'office-summary.md')],
    ...readdirSync(exportDir).filter((f) => !f.startsWith('tampered')).map((f) => [`audit-export/${f}`, path.join(exportDir, f)]),
  ];
  writeFileSync(
    path.join(OUT, 'sha256.txt'),
    `${shaList.filter(([, p]) => existsSync(p)).map(([name, p]) => `${name}  sha256=${sha256File(p)}`).join('\n')}\n`,
  );
  finish();
}

main()
  .catch((error) => {
    record('驱动顶层异常', 'FAIL', [error instanceof Error ? (error.stack ?? error.message) : String(error)]);
    finish();
  })
  .finally(() => setTimeout(killAll, 400));
