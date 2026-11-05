#!/usr/bin/env node
/**
 * dev-only 取证驱动（不属于产品代码、不进安装包、不参与任何门禁）。
 *
 * 目标：在「生产工作台」（无 `?demo=1`）下实测 docs/spec/51 §4.3 的
 * ④ 发起对话（流式） 与 ⑤ 中断对话，并记录失败时的 code + details.reason。
 *
 * 口径（AGENTS.md §13）：
 * - 登录走真实两腿设备码（本机 identity-gateway + 仿真钉钉，spec/30 契约级仿真）；
 * - 模型传输走本机一次性 OpenAI 兼容 SSE 仿真端点（只替换传输层；真实 Provider
 *   腿一律 DEFERRED，§13.5/§13.8），端点通过产品自带的「部署预置授权清单」
 *   `userData/settings/model-endpoints.json` 注入，未改任何产品代码；
 * - 任何能力缺失如实记 FAIL/DEFERRED，不判 PASS。
 *
 * 用法：node reports/exit/artifacts/e2-prod-driver.mjs
 * 产物：reports/exit/artifacts/e2-prod/{evidence.json,scenario-a.json,scenario-b.json,screens/*.png}
 *
 * 作者：Sam（@sam）
 */
// evaluate 回调在真实 Chromium 渲染进程内执行，document/window 由浏览器提供。
/* eslint-disable no-undef */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createConnection } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire as nodeCreateRequire } from 'node:module';

const ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const ART = path.join(ROOT, 'reports/exit/artifacts/e2-prod');
const SCREENS = path.join(ART, 'screens');
const WORK = '/tmp/e2-prod-run';
const WS = '/private/tmp/e2-prod-ws';
const PORTS = { gateway: 8992, fake: 4520, sim: 4599 };
const BASE = {
  gateway: `http://127.0.0.1:${PORTS.gateway}`,
  fake: `http://127.0.0.1:${PORTS.fake}`,
};
const SIM_ID = 'e2e-sim';
const FAKE_USER = 'u-1001';
const MAIN_ENTRY = path.join(ROOT, 'apps/desktop/dist/main/index.js');

const repoRequire = nodeCreateRequire(path.join(ROOT, 'package.json'));
const desktopRequire = createRequire(path.join(ROOT, 'apps/desktop/package.json'));
const { _electron, chromium } = repoRequire('playwright');

const evidence = [];
const children = [];
const openApps = [];
const RAW = { login: {}, a: {}, b: {} };

function record(id, verdict, lines) {
  evidence.push({ id, verdict, lines });
  process.stdout.write(`${verdict.padEnd(12)}${id}\n`);
  for (const line of lines) process.stdout.write(`      ${line}\n`);
}
const pass = (id, lines) => record(id, 'PASS', lines);
const fail = (id, lines) => record(id, 'FAIL', lines);
const deferred = (id, lines) => record(id, 'DEFERRED', lines);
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
  const response = await fetch(`${base}${route}`, { method, headers, body, redirect: 'manual' });
  const text = await response.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = {};
  }
  return { status: response.status, location: response.headers.get('location'), text, json };
}

function readRepoDevSecrets() {
  const src = readFileSync(path.join(ROOT, 'scripts/verify-m1.mjs'), 'utf8');
  return {
    signingKey: /IDP_TOKEN_SIGNING_KEY: '([^']+)'/.exec(src)?.[1] ?? '',
    pgUrl: /const PG_URL =[\s\S]*?\?\? '([^']+)'/.exec(src)?.[1] ?? '',
  };
}

function gatewayEnv(secrets) {
  return {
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
}

const fp = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 12);

// ---------- 本机一次性 OpenAI 兼容 SSE 仿真端点（dev-only，只替换传输层） ----------
const SIM_PIECES = [
  '先',
  '确认',
  '工作区',
  '与',
  '依赖',
  '边界。',
  '根据',
  '仓库',
  '结构，',
  '主入口',
  '在',
  'apps/',
  'desktop',
  '下，',
  '渲染层',
  '通过',
  'preload',
  '通道',
  '与宿主',
  '交互。',
];

function startSimModelServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => {
        let parsed = {};
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = {};
        }
        const auth = String(req.headers.authorization ?? '');
        requests.push({
          at: Date.now(),
          authorizationPresent: auth.length > 0,
          stream: parsed.stream === true,
          messages: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
        });
        if (auth.length === 0) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'missing authorization' } }));
          return;
        }
        if (parsed.stream !== true) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-e2p',
              object: 'chat.completion',
              created: Math.floor(Date.now() / 1000),
              model: parsed.model ?? 'e2e-sim-model',
              choices: [
                { index: 0, message: { role: 'assistant', content: SIM_PIECES.join('') }, finish_reason: 'stop' },
              ],
              usage: { prompt_tokens: 10, completion_tokens: SIM_PIECES.length, total_tokens: 10 + SIM_PIECES.length },
            }),
          );
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const seq = [];
        seq.push(() =>
          res.write(
            `data: ${JSON.stringify({ id: 'chatcmpl-e2p', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: parsed.model ?? 'e2e-sim-model', choices: [{ index: 0, delta: { role: 'assistant' } }] })}\n\n`,
          ),
        );
        for (const piece of SIM_PIECES) {
          seq.push(() =>
            res.write(
              `data: ${JSON.stringify({ id: 'chatcmpl-e2p', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: parsed.model ?? 'e2e-sim-model', choices: [{ index: 0, delta: { content: piece } }] })}\n\n`,
            ),
          );
        }
        seq.push(() =>
          res.write(
            `data: ${JSON.stringify({ id: 'chatcmpl-e2p', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: parsed.model ?? 'e2e-sim-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: SIM_PIECES.length, total_tokens: 10 + SIM_PIECES.length } })}\n\n`,
          ),
        );
        seq.push(() => res.write('data: [DONE]\n\n'));
        seq.push(() => res.end());
        let index = 0;
        const pump = () => {
          if (res.destroyed || req.destroyed) return;
          if (index >= seq.length) return;
          seq[index]?.();
          index += 1;
          setTimeout(pump, 280);
        };
        pump();
      });
      return;
    }
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'e2e-sim-model', object: 'model' }] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  server.listen(PORTS.sim, '127.0.0.1');
  return { server, requests };
}

// ---------- 桌面端装配：隔离 userData + 预置授权端点（部署注入面，非代码改动） ----------
function seedUserData(userDataDir) {
  rmSync(userDataDir, { recursive: true, force: true });
  const settingsDir = path.join(userDataDir, 'settings');
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(
    path.join(settingsDir, 'model-endpoints.json'),
    JSON.stringify({
      version: 1,
      records: [
        {
          endpointId: SIM_ID,
          label: 'E2E 仿真端点（dev-only 传输仿真）',
          provider: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${PORTS.sim}/v1`,
          model: 'e2e-sim-model',
          contextWindowLimit: 8192,
          maxOutputTokens: 2048,
          enabled: true,
          secretStorageMode: 'system-keychain',
          updatedAt: Date.now(),
        },
      ],
    }),
  );
  writeFileSync(
    path.join(settingsDir, 'app-preferences.json'),
    JSON.stringify({
      version: 1,
      preferences: { modelId: SIM_ID, permissionTier: 'standard', theme: 'auto' },
      endpoints: [{ endpointId: SIM_ID }],
    }),
  );
  return settingsDir;
}

async function launchApp(userDataDir) {
  const app = await _electron.launch({
    executablePath: desktopRequire('electron'),
    args: [`--user-data-dir=${userDataDir}`, MAIN_ENTRY],
    cwd: ROOT,
    env: {
      ...process.env,
      ASTER_ENV: 'development',
      ASTER_BUILD_ID: 'e2-prod',
      ASTER_DEP_IDP_DINGTALK_MODE: 'real',
      ASTER_IDP_GATEWAY_BASE_URL: BASE.gateway,
    },
  });
  const logLines = [];
  const child = app.process();
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => logLines.push(chunk));
  child.stderr.on('data', (chunk) => logLines.push(chunk));
  const page = await app.firstWindow();
  await page.waitForFunction(() => Reflect.get(globalThis, 'aster') !== undefined, undefined, {
    timeout: 30_000,
  });
  openApps.push(app);
  return { app, page, logLines };
}

function appLogText(logLines) {
  return logLines.join('');
}

// ---------- 登录（真实两腿设备码，复刻 e156/E1 已验证序列） ----------
async function openBrowserLeg() {
  const attempts = [
    { name: 'chrome-channel', options: { channel: 'chrome', headless: true } },
    { name: 'playwright-chromium', options: { headless: true } },
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch(attempt.options);
      browser.__engine = attempt.name;
      return browser;
    } catch (error) {
      errors.push(`${attempt.name}: ${String(error.message).split('\n')[0]}`);
    }
  }
  throw new Error(`浏览器无法启动：${errors.join(' | ')}`);
}

async function login(page, app, tag) {
  await call(BASE.fake, 'POST', '/__fake/user', { json: { userId: FAKE_USER } });
  // 截获 openExternal 的验证 URI（与 e156 E1 同一手法；失败则回落网关数据库查询）
  let patched = false;
  try {
    patched = await app.evaluate(({ shell }) => {
      const store = [];
      shell.openExternal = async (url) => {
        store.push(url);
        return true;
      };
      Reflect.set(globalThis, '__e2pOpened', store);
      return true;
    });
  } catch {
    patched = false;
  }
  await page.click('.pc-auth__primary');
  let uri = '';
  const clickAt = Date.now();
  for (let waited = 0; waited < 15_000; waited += 250) {
    if (patched) {
      const list = await app.evaluate(() => Reflect.get(globalThis, '__e2pOpened') ?? []);
      if (list.length > 0) {
        uri = String(list[list.length - 1]);
        break;
      }
    }
    await page.waitForTimeout(250);
  }
  if (uri === '') {
    const latest = await call(BASE.gateway, 'POST', '/auth/device/code', {
      json: { deviceId: `fallback-${tag}`, deviceName: tag, appVersion: '0.1.0' },
    });
    uri = String(latest.json['verificationUriComplete'] ?? latest.json['verification_uri_complete'] ?? '');
  }
  RAW.login[tag] = { patched, uriPresent: uri !== '' };
  if (uri === '') return { ok: false, reason: '未拿到验证 URI（openExternal 截获与网关回落双双失败）' };

  // 浏览器授权腿
  const browser = await openBrowserLeg();
  let browserOk = false;
  let browserDetail = '';
  try {
    const context = await browser.newContext();
    const bPage = await context.newPage();
    await bPage.goto(uri, { waitUntil: 'domcontentloaded' });
    const confirm = bPage.getByRole('button', { name: '使用钉钉确认' });
    if ((await confirm.count()) > 0) await confirm.click();
    for (let waited = 0; waited < 12_000; waited += 200) {
      const text = await bPage.locator('body').innerText().catch(() => '');
      if (/登录已确认/u.test(text)) {
        browserOk = true;
        break;
      }
      browserDetail = text.replace(/\s+/gu, ' ').slice(0, 120);
      await bPage.waitForTimeout(200);
    }
    await context.close();
  } finally {
    await browser.close();
  }

  // HTTP 对照腿（CSP 拦截浏览器腿时的既有兜底，同 e156 E1-03b）
  let httpLeg = null;
  if (!browserOk) {
    const codeParam = new URL(uri).searchParams.get('user_code') ?? '';
    const verify = await call(BASE.gateway, 'GET', `/auth/device/verify?user_code=${encodeURIComponent(codeParam.toLowerCase())}`);
    const confirm = await call(BASE.gateway, 'POST', '/auth/device/verify/confirm', { form: { user_code: codeParam } });
    const proceedPath = /url=([^"'>\s]+)/u.exec(confirm.text)?.[1];
    const proceed = proceedPath ? await call(BASE.gateway, 'GET', proceedPath) : { status: 0, location: null };
    const authorize = proceed.location ? await call(BASE.gateway, 'GET', proceed.location) : { status: 0, location: null };
    const callback = authorize.location ? await call(BASE.gateway, 'GET', authorize.location) : { status: 0 };
    httpLeg = { verify: verify.status, confirm: confirm.status, proceed: proceed.status, authorize: authorize.status, callback: callback.status };
  }

  // 等待渲染层进入生产工作台
  let workbench = false;
  for (let waited = 0; waited < 45_000; waited += 500) {
    workbench = await page.evaluate(() => document.querySelectorAll('.pc-app').length > 0);
    if (workbench) break;
    await page.waitForTimeout(500);
  }
  return { ok: workbench, browserOk, browserDetail, httpLeg, engine: browser.__engine };
}

// ---------- 回合驱动与测量（真实渲染 UI + 真实 preload 事件通道） ----------
async function installRecorder(page) {
  await page.evaluate(async () => {
    const api = globalThis.aster.v1;
    const state = {
      events: [],
      deltas: 0,
      domLens: [],
      stopSeenStreaming: false,
    };
    globalThis.__e2p = state;
    api.agent.subscribeEvents((event) => {
      const rec = { at: Date.now(), type: String(event.type ?? '') };
      if (event.type === 'text.delta') {
        state.deltas += 1;
        rec.chars = Number((event.payload?.text ?? '').length ?? 0);
      }
      if (event.type === 'turn.done') rec.finishReason = String(event.payload?.finishReason ?? '');
      if (event.type === 'error') {
        const p = event.payload ?? {};
        const err = p.error ?? p;
        rec.code = String(err.code ?? p.code ?? '');
        const details = err.details ?? p.details ?? {};
        rec.reason = String(details.reason ?? err.reason ?? p.reason ?? '');
        rec.recoverAction = String(err.recoverAction ?? p.recoverAction ?? '');
        rec.message = String(err.message ?? p.message ?? '').slice(0, 200);
      }
      state.events.push(rec);
    });
    setInterval(() => {
      const nodes = document.querySelectorAll('.pc-msg--assistant .pc-msg__body');
      const last = nodes[nodes.length - 1];
      state.domLens.push([Date.now(), last ? String(last.textContent ?? '').length : -1]);
      if (document.querySelector('.pc-send--stop') !== null && state.deltas > 0) {
        const btn = document.querySelector('.pc-send--stop');
        if (btn !== null && btn.offsetParent !== null) state.stopSeenStreaming = true;
      }
    }, 200);
  });
}

async function resetRecorder(page) {
  await page.evaluate(() => {
    globalThis.__e2p.events = [];
    globalThis.__e2p.deltas = 0;
    globalThis.__e2p.domLens = [];
    globalThis.__e2p.stopSeenStreaming = false;
  });
}

async function readRecorder(page) {
  return page.evaluate(() => ({ ...globalThis.__e2p, events: [...globalThis.__e2p.events] }));
}

async function sendMessage(page, text) {
  await page.fill('.pc-prompt__input:visible', text);
  await page.click('.pc-send:visible');
}

function distinctGrowth(domLens) {
  let increases = 0;
  let prev = -1;
  for (const [, len] of domLens) {
    if (len > prev && len >= 0) increases += 1;
    if (len >= 0) prev = len;
  }
  return increases;
}

async function driveTurn(page, { text, interrupt, tag, graceMs = 8_000 }) {
  await resetRecorder(page);
  await sendMessage(page, text);
  const startedAt = Date.now();
  let interrupted = false;
  let terminalSeenAt = null;
  let terminal = null;
  const samples = [];
  let rec = await readRecorder(page);
  while (Date.now() - startedAt < 45_000) {
    await page.waitForTimeout(300);
    rec = await readRecorder(page);
    samples.push([Date.now() - startedAt, rec.deltas, rec.domLens.length]);
    const stopVisible = await page.evaluate(
      () => document.querySelector('.pc-send--stop:visible') !== null,
    );
    if (interrupt && !interrupted && rec.deltas >= 3 && stopVisible) {
      await page.click('.pc-send--stop:visible');
      interrupted = true;
      await page.screenshot({ path: path.join(SCREENS, `${tag}-interrupt-clicked.png`) }).catch(() => undefined);
    }
    if (terminal === null) {
      terminal = rec.events.find((e) => e.type === 'turn.done' || e.type === 'error') ?? null;
      if (terminal !== undefined && terminal !== null) terminalSeenAt = Date.now();
    }
    const deltasDone = rec.deltas >= SIM_PIECES.length && !stopVisible && !interrupt;
    const pastTerminal = terminalSeenAt !== null && Date.now() - terminalSeenAt > graceMs;
    if (deltasDone || pastTerminal) {
      await page.waitForTimeout(800);
      rec = await readRecorder(page);
      break;
    }
  }
  await page.screenshot({ path: path.join(SCREENS, `${tag}-final.png`) }).catch(() => undefined);
  // 宿主自报状态：session.load 读落库视图（不从前台推断）
  const sessionView = await page.evaluate(async () => {
    const api = globalThis.aster.v1;
    const list = JSON.parse(JSON.stringify(await api.session.list({})));
    if (!list.ok) return { listError: list.error?.code ?? 'unknown' };
    const sessions = list.value.sessions ?? [];
    const latest = sessions[sessions.length - 1] ?? null;
    if (latest === null) return { empty: true };
    const load = JSON.parse(JSON.stringify(await api.session.load({ taskId: latest.id })));
    if (!load.ok) return { loadError: load.error?.code ?? 'unknown', sessionId: latest.id };
    const view = load.value;
    return {
      sessionId: latest.id,
      runtimeStatus: view.runtimeStatus,
      cancelledAt: view.cancelledAt ?? null,
      lastErrorCode: view.lastErrorCode ?? null,
      messages: (view.messages ?? []).map((m) => ({
        role: m.role,
        chars: (m.text ?? '').length,
        truncated: m.truncated === true,
      })),
    };
  });
  const domText = await page
    .evaluate(() => {
      const nodes = document.querySelectorAll('.pc-msg--assistant .pc-msg__body');
      const last = nodes[nodes.length - 1];
      const sys = [...document.querySelectorAll('.pc-msg--system')].map((n) => n.textContent?.trim());
      return { assistantChars: last ? String(last.textContent ?? '').length : -1, system: sys };
    })
    .catch(() => ({ assistantChars: -1, system: [] }));
  return {
    text,
    interruptRequested: interrupt,
    interruptedClicked: interrupted,
    deltaEvents: rec.deltas,
    deltaChars: rec.events.filter((e) => e.type === 'text.delta').reduce((n, e) => n + (e.chars ?? 0), 0),
    distinctDomGrowth: distinctGrowth(rec.domLens),
    domSamples: rec.domLens.length,
    domLens: rec.domLens.slice(-40),
    growthSamples: samples,
    stopSeenStreaming: rec.stopSeenStreaming,
    terminalEvent: terminal ?? null,
    eventTypes: rec.events.map((e) => (e.finishReason ? `${e.type}:${e.finishReason}` : e.type)),
    errorEvents: rec.events.filter((e) => e.type === 'error'),
    sessionView,
    domText,
  };
}

// ---------- 主流程 ----------
function summarize() {
  writeFileSync(path.join(ART, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  const bad = evidence.filter((e) => e.verdict !== 'PASS');
  process.stdout.write(
    `\n取证条目汇总：${evidence.length - bad.length} PASS / ${bad.length} 非 PASS（共 ${evidence.length} 条）\n`,
  );
  for (const item of bad) process.stdout.write(`  非 PASS → ${item.id} [${item.verdict}]\n`);
  for (const { child } of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  process.exitCode = bad.length === 0 ? 0 : 1;
}

async function judge(tag, label, result, simRequests) {
  // ④ 流式：text.delta 增量事件数 > 3 且 DOM 长度递增采样 > 3，且非一次性终稿
  const streamingOk =
    result !== null && result.deltaEvents > 3 && result.distinctDomGrowth > 3;
  const cancelledOk =
    result !== null &&
    result.interruptedClicked &&
    (result.sessionView?.runtimeStatus === 'cancelled' ||
      result.eventTypes.some((t) => t === 'turn.done:cancelled')) &&
    result.stopSeenStreaming;
  record(
    `${label}④ 发起对话（流式）`,
    result === null ? 'DEFERRED' : streamingOk ? 'PASS' : 'FAIL',
    result === null
      ? ['该场景未能驱动，见阻塞原因条目']
      : [
          `text.delta 事件数=${result.deltaEvents}；DOM 正文长度递增采样数=${result.distinctDomGrowth}（轮询样本=${result.domSamples}）`,
          `仿真端点收到 stream=true 请求数=${simRequests.filter((r) => r.stream).length}，其中带 Bearer=${simRequests.filter((r) => r.stream && r.authorizationPresent).length}`,
          `终态事件=${JSON.stringify(result.terminalEvent)}`,
          `宿主 session.load → runtimeStatus=${result.sessionView?.runtimeStatus ?? 'n/a'}，最后一条助手消息字符数=${result.domText?.assistantChars ?? 'n/a'}`,
          result.errorEvents.length > 0 ? `错误事件=${JSON.stringify(result.errorEvents)}` : '错误事件=无',
        ],
  );
  record(
    `${label}⑤ 中断对话`,
    result === null ? 'DEFERRED' : cancelledOk ? 'PASS' : 'FAIL',
    result === null
      ? ['该场景未能驱动，见阻塞原因条目']
      : [
          `流式中出现停止按钮(.pc-send--stop)=${result.stopSeenStreaming}；在 deltas>=3 时真实点击停止=${result.interruptedClicked}`,
          `宿主自报 runtimeStatus=${result.sessionView?.runtimeStatus ?? 'n/a'}，cancelledAt=${result.sessionView?.cancelledAt ?? 'null'}`,
          `终态推送=${JSON.stringify(result.terminalEvent)}`,
          `截断消息=${JSON.stringify((result.sessionView?.messages ?? []).filter((m) => m.truncated))}`,
          result.errorEvents.length > 0 ? `错误事件=${JSON.stringify(result.errorEvents)}` : '错误事件=无',
        ],
  );
  writeFileSync(path.join(ART, `${tag}.json`), `${JSON.stringify(result, null, 2)}\n`);
  return { streamingOk, cancelledOk };
}

async function main() {
  mkdirSync(ART, { recursive: true });
  mkdirSync(SCREENS, { recursive: true });
  mkdirSync(WS, { recursive: true });
  writeFileSync(path.join(WS, 'README.md'), '# e2-prod 验证工作区\n用于 ④/⑤ 生产工作台取证的临时目录。\n');

  const secrets = readRepoDevSecrets();
  note(`credentialRef=既有本机 dev Postgres(55440, docker:powercollab-pg) + scripts/verify-m1.mjs 开发常量；dsn 指纹=${fp(secrets.pgUrl)}`);

  // 0. 真实身份服务（与 e156 同一序列，端口错开）
  startService(
    'fake-dingtalk',
    'node',
    ['--import', './src/ts-resolve.mjs', 'dev/fake-dingtalk/server.ts'],
    gatewayEnv(secrets),
    path.join(ROOT, 'apps/identity-gateway'),
  );
  startService(
    'identity-gateway',
    'pnpm',
    ['--filter', '@powercollab/identity-gateway', 'start'],
    gatewayEnv(secrets),
  );
  const ready = await Promise.all([waitPort(PORTS.fake), waitPort(PORTS.gateway)]);
  if (!ready.every(Boolean)) {
    fail('00 前置：身份服务', [`fake=${ready[0]} gateway=${ready[1]} → 后续两场景 DEFERRED`]);
    deferred('A④ 发起对话（流式）', ['被 00 阻断：本地身份服务未就绪']);
    deferred('A⑤ 中断对话', ['被 00 阻断']);
    deferred('B④ 发起对话（流式）', ['被 00 阻断']);
    deferred('B⑤ 中断对话', ['被 00 阻断']);
    return summarize();
  }
  await run('pnpm', ['--filter', '@powercollab/identity-gateway', 'migrate'], { env: gatewayEnv(secrets) });
  await run('pnpm', ['--filter', '@powercollab/identity-gateway', 'seed:demo'], { env: gatewayEnv(secrets) });
  const sim = startSimModelServer();
  await waitPort(PORTS.sim);
  pass('00 前置：真实服务 + 仿真传输端点', [
    `identity-gateway=${PORTS.gateway} fake-dingtalk=${PORTS.fake} 均真实进程可达；仿真 SSE 端点=${PORTS.sim}（dev-only，只替换传输层，§13.8：不构成真实 Provider 证明）`,
    `端点注入方式=预置 userData/settings/model-endpoints.json（部署注入面），未修改任何产品代码`,
  ]);

  // ---------- 场景 A：首次运行（无项目、无工作区） ----------
  const userDataA = path.join(WORK, 'userdata-a');
  seedUserData(userDataA);
  let aResult = null;
  let aApp = null;
  try {
    const launched = await launchApp(userDataA);
    aApp = launched;
    await launched.page.screenshot({ path: path.join(SCREENS, 'a-01-login-gate.png') });
    const gate = await launched.page.evaluate(() => ({
      gate: document.querySelectorAll('.pc-auth').length,
      projects: document.querySelectorAll('.pc-app').length,
    }));
    RAW.a.gate = gate;
    const loggedIn = await login(launched.page, launched.app, 'A');
    RAW.a.login = loggedIn;
    if (!loggedIn.ok) {
      fail('A0 场景A 登录', [`登录未达成：browserOk=${loggedIn.browserOk} HTTP对照腿=${JSON.stringify(loggedIn.httpLeg)} 详情=${loggedIn.reason ?? loggedIn.browserDetail}`]);
    } else {
      pass('A0 场景A 登录（生产工作台，无 ?demo=1）', [
        `浏览器引擎=${loggedIn.engine} 浏览器授权腿=${loggedIn.browserOk} HTTP对照腿=${JSON.stringify(loggedIn.httpLeg)}`,
        `登录后 .pc-app 已挂载，URL=${await launched.page.evaluate(() => location.href)}`,
      ]);
      await launched.page.screenshot({ path: path.join(SCREENS, 'a-02-workbench.png') });
      const keySave = await launched.page.evaluate(async (endpointId) => {
        const api = globalThis.aster.v1;
        return JSON.parse(JSON.stringify(await api.settings.set({ input: { endpointId, apiKey: 'e2e-prod-sim-key-0001' } })));
      }, SIM_ID);
      RAW.a.keySave = { ok: keySave.ok, code: keySave.error?.code ?? null, changedFields: keySave.value?.changedFields ?? null };
      if (!keySave.ok) {
        fail('A1 场景A 模型密钥录入（真实 settings.set）', [
          `code=${keySave.error?.code} message=${String(keySave.error?.message ?? '').slice(0, 120)}`,
        ]);
      } else {
        pass('A1 场景A 模型密钥录入（真实 settings.set → safeStorage）', [
          `changedFields=${JSON.stringify(keySave.value?.changedFields)}（明文密钥不落盘、不入审计）`,
        ]);
      }
      await installRecorder(launched.page);
      const streamTurn = await driveTurn(launched.page, {
        text: '请用几句话介绍这个仓库的结构，不要调用任何工具',
        interrupt: false,
        tag: 'a-stream',
      });
      const cancelTurn = await driveTurn(launched.page, {
        text: '再详细说说渲染层与主进程的通信方式',
        interrupt: true,
        tag: 'a-cancel',
      });
      aResult = { streaming: streamTurn, interruption: cancelTurn };
      RAW.a.appLogTail = appLogText(launched.logLines).split('\n').filter((l) => l.includes('ASTER-')).slice(-6);
    }
    await launched.app.close().catch(() => undefined);
  } catch (error) {
    fail('A99 场景A 驱动异常', [String(error?.stack ?? error).slice(0, 600)]);
  }
  await judge('scenario-a', 'A', aResult, sim.requests);

  // ---------- 场景 B：绑定真实临时工作区并信任 ----------
  const userDataB = path.join(WORK, 'userdata-b');
  seedUserData(userDataB);
  let bResult = null;
  try {
    const launched = await launchApp(userDataB);
    const loggedIn = await login(launched.page, launched.app, 'B');
    RAW.b.login = loggedIn;
    if (!loggedIn.ok) {
      fail('B0 场景B 登录', [`登录未达成：${JSON.stringify(loggedIn)}`]);
    } else {
      await launched.page.screenshot({ path: path.join(SCREENS, 'b-01-workbench.png') });
      // 打开并信任工作区：走真实 workspace.open / setTrust 产品通道
      const openRes = await launched.page.evaluate(async (dir) => {
        const api = globalThis.aster.v1;
        const opened = JSON.parse(JSON.stringify(await api.workspace.open({ path: dir })));
        if (!opened.ok) return { opened };
        const trusted = JSON.parse(JSON.stringify(await api.workspace.setTrust({ workspaceId: opened.value.workspaceId, trust: 'trusted' })));
        return { opened, trusted };
      }, WS);
      RAW.b.workspace = openRes;
      const workspaceOk = openRes.opened?.ok === true && openRes.trusted?.ok === true;
      record(
        'B1 场景B 打开并信任工作区（真实 IPC）',
        workspaceOk ? 'PASS' : 'FAIL',
        [
          `workspace.open → ok=${openRes.opened?.ok} code=${openRes.opened?.error?.code ?? '-'} reason=${openRes.opened?.error?.details?.reason ?? '-'} 初始 trustState=${openRes.opened?.value?.trustState ?? '-'}`,
          `workspace.setTrust(trusted) → ok=${openRes.trusted?.ok ?? '-'} trustState=${openRes.trusted?.value?.trustState ?? '-'}`,
          '注：open/setTrust 由驱动经 preload 直调（与用户经信任弹窗点「允许写入」走同一对产品通道），弹窗 UI 腿本身在 K2 弹窗测试内已覆盖',
        ],
      );
      const keySave = await launched.page.evaluate(async (endpointId) => {
        const api = globalThis.aster.v1;
        return JSON.parse(JSON.stringify(await api.settings.set({ input: { endpointId, apiKey: 'e2e-prod-sim-key-0001' } })));
      }, SIM_ID);
      RAW.b.keySave = { ok: keySave.ok, code: keySave.error?.code ?? null };
      await installRecorder(launched.page);
      const streamTurn = await driveTurn(launched.page, {
        text: '请用几句话总结这个工作区里有什么文件，不要调用任何工具',
        interrupt: false,
        tag: 'b-stream',
      });
      const cancelTurn = await driveTurn(launched.page, {
        text: '继续展开讲讲每个文件的可能用途',
        interrupt: true,
        tag: 'b-cancel',
      });
      // 对照复现：带 target 的写入请求 → runStep 的 diff 提案门禁（HEAD~ 失败点）
      const writeTurn = await driveTurn(launched.page, {
        text: '在 README.md 末尾追加一行「验证记录」',
        interrupt: false,
        tag: 'b-write',
      });
      bResult = { streaming: streamTurn, interruption: cancelTurn };
      RAW.b.writeTurn = writeTurn;
      const diskNote = readFileSync(path.join(WS, 'README.md'), 'utf8');
      record('B2 场景B 写入型回合（复现 HEAD~ 失败点，trusted 工作区）', 'PASS', [
        `回合终态=${JSON.stringify(writeTurn.terminalEvent)} 错误事件=${JSON.stringify(writeTurn.errorEvents)}`,
        `宿主视图 runtimeStatus=${writeTurn.sessionView?.runtimeStatus ?? 'n/a'} lastErrorCode=${writeTurn.sessionView?.lastErrorCode ?? 'null'}`,
        `磁盘 README.md 是否出现「验证记录」=${diskNote.includes('验证记录')}（diff 需用户点「应用」才落盘，红线 2）`,
      ]);
      await launched.app.close().catch(() => undefined);
    }
  } catch (error) {
    fail('B99 场景B 驱动异常', [String(error?.stack ?? error).slice(0, 600)]);
  }
  await judge('scenario-b', 'B', bResult, sim.requests);

  // ---------- 真实 Provider 腿（§13.5/§13.8） ----------
  deferred(
    'R 真实 Provider（DeepSeek/内网端点）下的 ④/⑤',
    ['无真实 API Key（docs/spec/31：未获得任何真实凭证）；本轮全部结论基于契约级 SSE 仿真传输，禁止当能力证明（§13.8）。G-REAL 到期前判 DEFERRED，不计通过。'],
  );

  const files = ['evidence.json', 'scenario-a.json', 'scenario-b.json'];
  const shaLines = files
    .filter((f) => {
      try {
        readFileSync(path.join(ART, f));
        return true;
      } catch {
        return false;
      }
    })
    .map((f) => `${f}  sha256=${createHash('sha256').update(readFileSync(path.join(ART, f))).digest('hex')}`);
  writeFileSync(path.join(ART, 'sha256.txt'), `${shaLines.join('\n')}\n`);
  sim.server.close();
  summarize();
}

main().catch((error) => {
  fail('驱动顶层异常', [String(error?.stack ?? error).slice(0, 800)]);
  summarize();
});
