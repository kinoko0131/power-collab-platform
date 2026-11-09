/**
 * dev-only 取证公共件（不属于产品代码、不进安装包、不参与任何门禁）。
 * 供 E1 / E5 / E6 三个驱动复用：真实进程启动、端口等待、证据记录、凭证指纹。
 *
 * 作者：Sam（@sam）
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';

export const ROOT = '/Users/samqiu/Downloads/LocalAgent';
export const ART = path.join(ROOT, 'reports/exit/artifacts/e156');
export const WORK = '/tmp/powercollab-e156';

const children = [];
const evidence = [];

export function fp(value, len = 12) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, len);
}

const JWT_RE = /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu;
const BEARER_RE = /(Bearer\s+)[^\s"']+/giu;
const CODE_RE = /(user_code=|code=|state=)([A-Za-z0-9-]{5,})/giu;

/** 产物与终端输出统一脱敏：令牌/短码不留明文（§13 凭证纪律） */
export function sanitize(text) {
  return String(text ?? '')
    .replace(JWT_RE, '[REDACTED-JWT]')
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(CODE_RE, (_m, key, value) => `${key}${mask(value)}`);
}

export function mask(value) {
  const text = String(value ?? '');
  if (text.length <= 8) return '****';
  return `${text.slice(0, 4)}-****-${text.slice(-4)}`;
}

export function record(id, verdict, lines) {
  const safe = lines.map((line) => sanitize(line));
  evidence.push({ id, verdict, lines: safe });
  process.stdout.write(`${verdict.padEnd(12)}${id}\n`);
  for (const line of safe) process.stdout.write(`      ${line}\n`);
}
export const pass = (id, lines) => record(id, 'PASS', lines);
export const fail = (id, lines) => record(id, 'FAIL', lines);
export const deferred = (id, lines) => record(id, 'DEFERRED', lines);
export const note = (text) => process.stdout.write(`      · ${sanitize(text)}\n`);

export function getEvidence() {
  return evidence;
}

/** 写出证据 json 并返回非 PASS 条目；驱动据此决定进程退出码 */
export function writeEvidence(file) {
  writeFileSync(path.join(ART, file), `${JSON.stringify(evidence, null, 2)}\n`);
  return evidence.filter((item) => item.verdict !== 'PASS');
}

export function run(command, args, options = {}) {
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

export function startService(name, command, args, env, cwd = ROOT) {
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

export function serviceLog(name) {
  const found = children.find((item) => item.name === name);
  return found === undefined ? '' : `${found.child.stdoutText}\n${found.child.stderrText}`;
}

export function waitPort(port, timeoutMs = 30_000) {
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

/** 端口必须空闲才开始取证：避免踩到并行工作流已经在用的服务 */
export async function assertPortFree(port) {
  const socket = createConnection({ port, host: '127.0.0.1' });
  const busy = await new Promise((resolve) => {
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    setTimeout(() => {
      socket.destroy();
      resolve(true);
    }, 1500);
  });
  return !busy;
}

/** 在驱动进程内占住一个端口（模拟"更新源不可达"时用，不需要真起服务） */
export function holdPort(port) {
  const server = createServer();
  server.listen(port, '127.0.0.1');
  return () => new Promise((resolve) => server.close(resolve));
}

export async function call(base, method, route, options = {}) {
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
  return {
    status: response.status,
    location: response.headers.get('location'),
    text,
    json,
  };
}

/** 开发凭证只从既有脚本取用；任何产物只落指纹与 credentialRef */
export function readRepoDevSecrets() {
  const src = readFileSync(path.join(ROOT, 'scripts/verify-m1.mjs'), 'utf8');
  return {
    signingKey: /IDP_TOKEN_SIGNING_KEY: '([^']+)'/.exec(src)?.[1] ?? '',
    pgUrl: /const PG_URL =[\s\S]*?\?\? '([^']+)'/.exec(src)?.[1] ?? '',
  };
}

/** pg 只在 apps/identity-gateway 的依赖树里可用；驱动不新增依赖 */
export async function loadPg() {
  const requireFromGateway = createRequire(path.join(ROOT, 'apps/identity-gateway/package.json'));
  return requireFromGateway('pg');
}

export function ensureDirs() {
  mkdirSync(ART, { recursive: true });
  for (const dir of ['e1-userdata', 'e5-userdata', 'work']) {
    mkdirSync(path.join(WORK, dir), { recursive: true });
  }
}

export function electronExecutable() {
  const requireFromDesktop = createRequire(path.join(ROOT, 'apps/desktop/package.json'));
  const value = requireFromDesktop('electron');
  if (typeof value !== 'string') throw new Error('electron 导出不是可执行文件路径');
  return value;
}

export function desktopMainEntry() {
  const entry = path.join(ROOT, 'apps/desktop/dist/main/index.js');
  if (!existsSync(entry)) throw new Error(`桌面端未构建：${entry}`);
  return entry;
}

export function killAll() {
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

export function summarize(nonPassFile) {
  const bad = writeEvidence(nonPassFile);
  process.stdout.write(
    `\n取证条目汇总：${evidence.length - bad.length} PASS / ${bad.length} 非 PASS（共 ${evidence.length} 条）\n`,
  );
  for (const item of bad) process.stdout.write(`  非 PASS → ${item.id} [${item.verdict}]\n`);
  killAll();
  process.exitCode = bad.length === 0 ? 0 : 1;
}
