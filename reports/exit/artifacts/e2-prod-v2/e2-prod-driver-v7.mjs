#!/usr/bin/env node
/**
 * dev-only 取证驱动 v7（v6 的仪器纠正版 + D-1/D-2 复测）。
 * 用途：主进程投递粒度改为「按发送端去重」后，复测 ④流式 / ⑤中断，并新增两条显示层判据。
 *
 * 相对 v6 只动三处，④/⑤ 原有判据与收满退出条件一字未改：
 *   1) DOM 取样透镜纠错：v6 取 `.pc-msg--assistant .pc-msg__body` 的最后一个节点，
 *      而渲染层在计划收尾时还会追加一条 20 字符的助手「收尾摘要」气泡
 *      （machine.ts:258），于是 v6 的 ④ `assistantChars=20` 量的其实是那条摘要，
 *      不是回答正文——这是仪器选错节点，不是"正文只有 20 字符"。v7 改为
 *      按落库正文匹配气泡，并同时记下旧口径（lastBubbleChars）以便逐字对账；
 *   2) 新增 ④c「显示层一致性」：DOM 中必须恰好存在一个气泡的正文 = 落库正文，
 *      且不得出现正文翻倍（norm === 落库正文×2）的气泡；
 *   3) 新增 ④d「投递唯一性」：每个事件类型的投递次数必须等于唯一 eventId 数
 *      （重复系数 1.00×），并核 UI 侧「已停止」系统行不得重复出现。
 * ②③新增判据都是「加严」，不是放宽；v6 判定为 PASS 的项在 v7 仍按同一表达式计算。
 *
 * 与 v1 的关系：v1 的唯一失败点是 `.pc-prompt__input` 解析到 2 个元素（empty-state 与
 * conversation-view 各挂一个 createComposer），第一个不可见 → page.fill 超时，
 * ④/⑤ 全部 DEFERRED。v2 只做三件事：
 *   1) 把定位器改为「可见性限定」并在证据里记下命中的是哪一个 composer；
 *   2) 修掉 v1 在 page.evaluate 里使用 CSS 不支持的 `:visible`（那是 Playwright
 *      选择器扩展，真实 DOM querySelector 会抛 SyntaxError）；
 *   3) 把仿真传输改成慢/多块 profile，让「停止」按钮真实存在一段时间，并使
 *      「中断」可被数值证明（点停止后仍有观察窗口）。
 *
 * 口径（AGENTS.md §13）：
 * - 登录走真实两腿设备码（本机 identity-gateway + 仿真钉钉）；
 * - 模型传输 = 本机一次性 OpenAI 兼容 SSE 仿真端点（dev-only，只替换传输层）。
 *   本驱动测的是「桌面管线」renderer → preload → IPC → agent runtime → model host
 *   → transport，不是真实 Provider 能力；G-REAL 无凭证，恒判 DEFERRED（§13.5/§13.8）。
 * - 分块节奏只存在于仿真传输层（dev-only），产品代码与测量代码都不 sleep 造流（§13.4）。
 * - 任何能力缺失如实记 FAIL/DEFERRED，不判 PASS。
 *
 * 用法：node reports/exit/artifacts/e2-prod-v2/e2-prod-driver-v7.mjs
 * 产物：reports/exit/artifacts/e2-prod-v7/{evidence.json,scenario-a.json,scenario-b.json,screens/*.png}
 *
 * 作者：Sam（@sam）
 */
// evaluate 回调在真实 Chromium 渲染进程内执行，document/window 由浏览器提供。
/* eslint-disable no-undef */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createConnection } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire as nodeCreateRequire } from 'node:module';

const ROOT = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const ART = path.join(ROOT, 'reports/exit/artifacts/e2-prod-v7');
const SCREENS = path.join(ART, 'screens');
const WORK = '/tmp/e2p-v7-run';
const WS = '/private/tmp/e2p-v7-ws';
const PORTS = { gateway: 8992, fake: 4520, sim: 4599 };
const BASE = {
  gateway: `http://127.0.0.1:${PORTS.gateway}`,
  fake: `http://127.0.0.1:${PORTS.fake}`,
};
const SIM_ID = 'e2e-sim-v2';
const FAKE_USER = 'u-1001';
const MAIN_ENTRY = path.join(ROOT, 'apps/desktop/dist/main/index.js');
const FAKE_KEY = 'e2e-prod-sim-key-0001';

/** 传输层仿真节奏（dev-only 仿真端点自有；产品代码不参与分块节奏） */
const SIM = {
  pieceCount: 44,
  chunkIntervalMs: 250,
  firstChunkDelayMs: 420,
};
/** 仿真文本片段池：拼成 pieceCount 段，保证每段内容互不相同 */
const SIM_PIECES = Array.from({ length: SIM.pieceCount }, (_, i) =>
  `段落${i + 1}：渲染层经 preload 通道向宿主取数，第${i + 1}步完成。`,
);

const repoRequire = nodeCreateRequire(path.join(ROOT, 'package.json'));
const desktopRequire = createRequire(path.join(ROOT, 'apps/desktop/package.json'));
const { _electron, chromium } = repoRequire('playwright');

const evidence = [];
const children = [];
const RAW = {};

function record(id, verdict, lines) {
  evidence.push({ id, verdict, lines });
  process.stdout.write(`${verdict.padEnd(12)}${id}\n`);
  for (const line of lines) process.stdout.write(`      ${line}\n`);
}
const pass = (id, lines) => record(id, 'PASS', lines);
const fail = (id, lines) => record(id, 'FAIL', lines);
const deferred = (id, lines) => record(id, 'DEFERRED', lines);
const note = (text) => process.stdout.write(`      · ${text}\n`);

const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex');
const fp = (value) => sha256Of(Buffer.from(String(value))).slice(0, 12);
const utf8Bytes = (text) => Buffer.from(String(text ?? ''), 'utf8').length;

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

// ---------- 本机一次性 OpenAI 兼容 SSE 仿真端点（dev-only，只替换传输层） ----------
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
        const entry = {
          receivedAt: Date.now(),
          authorizationLength: auth.length,
          authorizationPresent: auth.length > 0,
          stream: parsed.stream === true,
          messages: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
          model: String(parsed.model ?? ''),
          chunksWritten: 0,
          bytesWritten: 0,
          cleanlyEnded: false,
          abortedAt: null,
          closedAt: null,
        };
        requests.push(entry);
        if (auth.length === 0) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'missing authorization' } }));
          return;
        }
        res.on('close', () => {
          entry.closedAt = Date.now();
          if (!entry.cleanlyEnded) entry.abortedAt = entry.closedAt;
        });
        if (parsed.stream !== true) {
          const body = JSON.stringify({
            id: 'chatcmpl-e2pv2',
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: parsed.model ?? 'e2e-sim-model',
            choices: [
              { index: 0, message: { role: 'assistant', content: SIM_PIECES.join('') }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 10, completion_tokens: SIM_PIECES.length, total_tokens: 10 + SIM_PIECES.length },
          });
          entry.chunksWritten = 1;
          entry.bytesWritten = utf8Bytes(body);
          entry.cleanlyEnded = true;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(body);
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const frame = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
        const base = {
          id: 'chatcmpl-e2pv2',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: parsed.model ?? 'e2e-sim-model',
        };
        const seq = [];
        seq.push(() => frame({ ...base, choices: [{ index: 0, delta: { role: 'assistant' } }] }));
        for (const piece of SIM_PIECES) {
          seq.push(() => frame({ ...base, choices: [{ index: 0, delta: { content: piece } }] }));
        }
        seq.push(() =>
          frame({
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: SIM_PIECES.length, total_tokens: 10 + SIM_PIECES.length },
          }),
        );
        seq.push(() => 'data: [DONE]\n\n');
        let index = 0;
        const pump = () => {
          if (res.destroyed || res.writableEnded) return;
          if (index >= seq.length) {
            entry.cleanlyEnded = true;
            res.end();
            return;
          }
          const frameText = seq[index]?.();
          index += 1;
          if (typeof frameText === 'string') {
            entry.chunksWritten += 1;
            entry.bytesWritten += utf8Bytes(frameText);
            res.write(frameText);
          }
          setTimeout(pump, SIM.chunkIntervalMs);
        };
        setTimeout(pump, SIM.firstChunkDelayMs);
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
          label: 'E2E 仿真端点 v2（dev-only 传输仿真）',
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
      ASTER_BUILD_ID: 'e2-prod-v3',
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
  return { app, page, logLines };
}

function asterCodes(logLines) {
  const text = logLines.join('');
  const codes = new Set();
  for (const m of text.matchAll(/ASTER-[A-Z0-9-]+/gu)) codes.add(m[0]);
  return [...codes];
}

// ---------- 登录（真实两腿设备码，沿用 v1 已验证序列） ----------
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
  let patched = false;
  try {
    patched = await app.evaluate(({ shell }) => {
      const store = [];
      shell.openExternal = async (url) => {
        store.push(url);
        return true;
      };
      Reflect.set(globalThis, '__e2p2Opened', store);
      return true;
    });
  } catch {
    patched = false;
  }
  await page.click('.pc-auth__primary');
  let uri = '';
  for (let waited = 0; waited < 15_000; waited += 250) {
    if (patched) {
      const list = await app.evaluate(() => Reflect.get(globalThis, '__e2p2Opened') ?? []);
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
  if (uri === '') return { ok: false, reason: '未拿到验证 URI（openExternal 截获与网关回落双双失败）' };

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

  let workbench = false;
  for (let waited = 0; waited < 45_000; waited += 500) {
    workbench = await page.evaluate(() => document.querySelectorAll('.pc-app').length > 0);
    if (workbench) break;
    await page.waitForTimeout(500);
  }
  return { ok: workbench, browserOk, browserDetail, engine: browser.__engine };
}

// ---------- 定位器：可见性限定（v1 的阻塞点修法） ----------
/**
 * 两个 composer 同时挂在 DOM 里（empty-state.ts:28 与 conversation-view.ts:88），
 * pages.ts:62-63 用 `hero.hidden = hasTask` / `work.hidden = !hasTask` 切显隐，
 * 所以「按 class 取第一个」必然可能命中不可见元素。这里一律改为可见性限定，
 * 并把命中项的容器归属写进证据，避免出现「碰巧可用」。
 */
async function composerProbe(page) {
  return page.evaluate(() => {
    const isVis = (node) => {
      if (!(node instanceof HTMLElement)) return false;
      if (node.closest('[hidden]') !== null) return false;
      const rect = node.getBoundingClientRect();
      return node.offsetParent !== null && rect.width > 0 && rect.height > 0;
    };
    return [...document.querySelectorAll('.pc-prompt__input')].map((node, index) => ({
      index,
      container:
        node.closest('.pc-hero') !== null
          ? 'pc-hero(empty-state.ts)'
          : node.closest('.pc-chat__composer') !== null
            ? 'pc-chat__composer(conversation-view.ts)'
            : 'other',
      visible: isVis(node),
      disabled: node.disabled === true,
      ariaLabel: String(node.getAttribute('aria-label') ?? ''),
    }));
  });
}

async function visibleCount(page, selector) {
  return page.locator(selector).locator('visible=true').count();
}

async function sendMessage(page, text, tag) {
  const probe = await composerProbe(page);
  const loc = page.locator('.pc-prompt__input').locator('visible=true');
  const count = await loc.count();
  if (count !== 1) {
    throw new Error(
      `LOCATOR_AMBIGUOUS composer visibleCount=${count} probe=${JSON.stringify(probe)}`,
    );
  }
  const picked = probe.find((item) => item.visible);
  note(`${tag} composer 命中：DOM 内 ${probe.length} 个 .pc-prompt__input，可见 ${count} 个 → 取 #${picked?.index} 归属 ${picked?.container}`);
  await loc.fill(text);
  const sendLoc = page.locator('.pc-send').locator('visible=true');
  const sendCount = await sendLoc.count();
  if (sendCount !== 1) {
    throw new Error(`LOCATOR_AMBIGUOUS send visibleCount=${sendCount}`);
  }
  const sendProbe = await page.evaluate(() => {
    const isVis = (node) => {
      if (!(node instanceof HTMLElement)) return false;
      if (node.closest('[hidden]') !== null) return false;
      const rect = node.getBoundingClientRect();
      return node.offsetParent !== null && rect.width > 0 && rect.height > 0;
    };
    return [...document.querySelectorAll('.pc-send')].map((node, index) => ({
      index,
      visible: isVis(node),
      hero: node.closest('.pc-hero') !== null,
      chat: node.closest('.pc-chat__composer') !== null,
    }));
  });
  const clickedAt = Date.now();
  await sendLoc.click();
  return {
    sendClickedAt: clickedAt,
    composerDomCount: probe.length,
    composerVisibleCount: count,
    pickedComposerIndex: picked?.index ?? null,
    pickedComposerContainer: picked?.container ?? null,
    composerProbe: probe,
    sendDomCount: sendProbe.length,
    sendVisibleCount: sendCount,
  };
}

// ---------- 回合记录器（真实 preload 事件通道 + IPC 调用侧证） ----------
async function installRecorder(page) {
  RAW.recorderPatchable = await page.evaluate(async () => {
    const api = globalThis.aster.v1;
    const state = {
      events: [],
      ipc: [],
      deltaAt: [],
      domLens: [],
      stopPolls: [],
      deltas: 0,
      patched: {},
    };
    globalThis.__e2p2 = state;

    /** 只记结构与长度，绝不落提示词正文/密钥（AGENTS.md §4.7 / §7.2） */
    const shape = (value) => {
      if (value === null || value === undefined) return null;
      if (Array.isArray(value)) return { arrayLength: value.length };
      if (typeof value === 'object') {
        const keys = Object.keys(value);
        const out = { keys: keys.slice(0, 12) };
        for (const k of keys) {
          const v = value[k];
          if (typeof v === 'string') out[`${k}:len`] = v.length;
          else if (Array.isArray(v)) out[`${k}:len`] = v.length;
          else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
        }
        return out;
      }
      return { type: typeof value };
    };

    // aster.v1 各命名空间在 preload 里是 Object.freeze（api.ts:325/682），
    // 直接改写属性会被忽略；gateway 每次调用都现读 window.aster（getAsterV1），
    // 所以用 Proxy 换掉 window.aster 才能在渲染层边界真实捕获 stop/send/chat 调用。
    const WATCHED = { agent: ['cancel', 'send'], model: ['chat'] };
    const wrapNamespace = (nsName, ns) => {
      if (ns === null || typeof ns !== 'object') return ns;
      return new Proxy(ns, {
        get(t, key) {
          const value = Reflect.get(t, key);
          if (typeof value !== 'function') return value;
          if (!(WATCHED[nsName] ?? []).includes(String(key))) return value.bind(t);
          const wrapped = async function (input) {
            const rec = { at: Date.now(), call: `${nsName}.${String(key)}`, input: shape(input) };
            state.ipc.push(rec);
            try {
              const out = await value.call(t, input);
              rec.result = shape(out);
              return out;
            } catch (error) {
              rec.threw = String(error?.message ?? error).slice(0, 80);
              throw error;
            }
          };
          return wrapped;
        },
      });
    };
    try {
      const inner = globalThis.aster;
      const desc = Object.getOwnPropertyDescriptor(globalThis, 'aster');
      if (!inner || desc?.configurable !== true) {
        state.patched['@bridge'] = `not-configurable(configurable=${desc?.configurable ?? 'no-descriptor'})`;
      } else {
        const proxied = new Proxy(inner, {
          get(t, key) {
            const v1 = Reflect.get(t, key);
            if (key !== 'v1' || v1 === null || typeof v1 !== 'object') return v1;
            return new Proxy(v1, {
              get(t2, nsName) {
                return wrapNamespace(String(nsName), Reflect.get(t2, nsName));
              },
            });
          },
        });
        Object.defineProperty(globalThis, 'aster', {
          value: proxied,
          writable: true,
          configurable: true,
        });
        state.patched['@bridge'] =
          Reflect.get(globalThis, 'aster') !== inner ? 'window.aster-proxied' : 'proxy-ignored';
      }
    } catch (error) {
      state.patched['@bridge'] = `throws:${String(error?.message ?? error).slice(0, 60)}`;
    }

    for (const spec of [
      ['agent', 'cancel'],
      ['agent', 'send'],
      ['model', 'chat'],
    ]) {
      const [ns, method] = spec;
      const target = api?.[ns];
      const original = target?.[method];
      const label = `${ns}.${method}`;
      if (typeof original !== 'function') {
        state.patched[label] = 'method-missing';
        continue;
      }
      try {
        target[method] = async function (input) {
          const rec = { at: Date.now(), call: label, input: shape(input) };
          state.ipc.push(rec);
          const out = await original.call(target, input);
          rec.result = shape(out);
          return out;
        };
        state.patched[label] = target[method] !== original ? 'patched' : 'ignored-readonly-bridge';
      } catch (error) {
        state.patched[label] = `throws:${String(error?.message ?? error).slice(0, 60)}`;
      }
    }

    api.agent.subscribeEvents((event) => {
      const at = Date.now();
      const rec = { at, type: String(event.type ?? '') };
      const payload = event.payload ?? {};
      // 只记信封标量：用于判定「同一事件被重复投递」还是「宿主发了两次」
      rec.eventId = String(event.eventId ?? '');
      rec.seq = typeof event.seq === 'number' ? event.seq : null;
      rec.sessionId = String(event.sessionId ?? '');
      rec.turnId = String(event.turnId ?? '');
      if (event.type === 'text.delta') {
        state.deltas += 1;
        const text = typeof payload['text'] === 'string' ? payload['text'] : '';
        rec.chars = text.length;
        state.deltaAt.push(at);
      }
      if (event.type === 'turn.done') rec.finishReason = String(payload['finishReason'] ?? '');
      if (event.type === 'error') {
        rec.code = String(payload['code'] ?? '');
        rec.messageLen = typeof payload['message'] === 'string' ? payload['message'].length : 0;
        rec.recoverAction = String(payload['recoverAction'] ?? '');
      }
      state.events.push(rec);
    });

    const isVis = (node) => {
      if (!(node instanceof HTMLElement)) return false;
      if (node.closest('[hidden]') !== null) return false;
      const rect = node.getBoundingClientRect();
      return node.offsetParent !== null && rect.width > 0 && rect.height > 0;
    };
    state.timer = self.setInterval(() => {
      const nodes = document.querySelectorAll('.pc-msg--assistant .pc-msg__body');
      const last = nodes[nodes.length - 1];
      state.domLens.push([Date.now(), last ? String(last.textContent ?? '').length : -1]);
      const stops = [...document.querySelectorAll('.pc-send--stop')].filter(isVis).length;
      const sends = [...document.querySelectorAll('.pc-send')].filter(isVis);
      const mode = sends.length === 1 ? String(sends[0]?.dataset?.['mode'] ?? '-') : `x${sends.length}`;
      state.stopPolls.push([Date.now(), stops, mode]);
    }, 100);

    return state.patched;
  });
}

async function resetRecorder(page) {
  await page.evaluate(() => {
    const s = globalThis.__e2p2;
    s.events = [];
    s.ipc = [];
    s.deltaAt = [];
    s.domLens = [];
    s.stopPolls = [];
    s.deltas = 0;
  });
}

async function readRecorder(page) {
  return page.evaluate(() => {
    const s = globalThis.__e2p2;
    return {
      deltas: s.deltas,
      deltaAt: [...s.deltaAt],
      events: s.events.map((e) => ({ ...e })),
      ipc: s.ipc.map((e) => ({ ...e })),
      domLens: [...s.domLens],
      stopPolls: [...s.stopPolls],
    };
  });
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

async function shot(page, name) {
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`) }).catch(() => undefined);
}

async function driveTurn(page, opts) {
  const { text, interrupt, tag, hardTimeoutMs = 75_000, cancelGraceMs = 5_000 } = opts;
  await resetRecorder(page);
  const sent = await sendMessage(page, text, tag);
  const out = {
    tag,
    promptChars: text.length,
    interruptRequested: interrupt,
    ...sent,
    cancelClickedAt: null,
    cancelDeltasAtClick: null,
    stopControlFirstSeenMs: null,
    stopControlPolls: 0,
    stopControlAbsentPolls: 0,
    cancelPath: null,
    ipcCancel: null,
    planApprovalClicked: false,
  };
  let terminal = null;
  let terminalSeenAt = null;
  let rec = await readRecorder(page);

  while (Date.now() - sent.sendClickedAt < hardTimeoutMs) {
    await page.waitForTimeout(250);
    rec = await readRecorder(page);
    if (out.stopControlFirstSeenMs === null && rec.stopPolls.some(([, stops]) => stops > 0)) {
      const first = rec.stopPolls.find(([, stops]) => stops > 0);
      out.stopControlFirstSeenMs = first ? first[0] - sent.sendClickedAt : null;
    }
    out.stopControlPolls = rec.stopPolls.filter(([, stops]) => stops > 0).length;

    // 停止控制：可见性限定，歧义即抛
    if (interrupt && out.cancelClickedAt === null && rec.deltas >= 3) {
      const stops = await visibleCount(page, '.pc-send--stop');
      if (stops === 1) {
        await page.locator('.pc-send--stop').locator('visible=true').click();
        out.cancelClickedAt = Date.now();
        out.cancelDeltasAtClick = rec.deltas;
        out.cancelLatencyMs = out.cancelClickedAt - sent.sendClickedAt;
        out.cancelPath = 'ui-stop-button';
        await shot(page, `${tag}-interrupt-clicked`);
      } else if (stops > 1) {
        throw new Error(`LOCATOR_AMBIGUOUS stop visibleCount=${stops}`);
      } else {
        out.stopControlAbsentPolls = (out.stopControlAbsentPolls ?? 0) + 1;
        // UI 停止控件在流式中不出现（v2 实测：0/74 轮询可见，而 text.delta 持续 6.5s），
        // 退化到产品自己的取消通道：用事件信封里的真实 sessionId/turnId 调 aster.v1.agent.cancel。
        // 不硬编码任何 approved/success 值，结果原样取证。
        if (out.stopControlAbsentPolls >= 6) {
          const target = [...rec.events].reverse().find((e) => e.type === 'text.delta');
          if (target && target.sessionId !== '' && target.turnId !== '') {
            const requestAt = Date.now();
            out.ipcCancel = await page.evaluate(async (args) => {
              const api = globalThis.aster.v1;
              const res = JSON.parse(
                JSON.stringify(await api.agent.cancel({ sessionId: args.sessionId, turnId: args.turnId })),
              );
              return { ok: res.ok, code: res.error?.code ?? null, errorReason: res.error?.details?.reason ?? null, value: res.value ?? null };
            }, { sessionId: target.sessionId, turnId: target.turnId });
            out.cancelClickedAt = Date.now();
            out.cancelDeltasAtClick = rec.deltas;
            out.cancelLatencyMs = out.cancelClickedAt - sent.sendClickedAt;
            out.cancelPath = 'ipc-agent.cancel（UI 停止控件未出现，退化通道）';
            out.ipcCancelSessionId = target.sessionId;
            out.ipcCancelTurnId = target.turnId;
            out.ipcCancelRoundTripMs = out.cancelClickedAt - requestAt;
            await shot(page, `${tag}-ipc-cancel`);
          } else {
            out.ipcCancelSkippedReason = '事件信封缺 sessionId/turnId';
          }
        }
      }
    }

    // 计划停点若出现，走真实批准按钮（不硬编码 approved，不改产品判定）
    if (rec.deltas === 0 && terminal === null) {
      const approval = await visibleCount(page, '.pc-plan__actions button');
      if (approval >= 1 && !out.planApprovalClicked) {
        await page.locator('.pc-plan__actions button').locator('visible=true').first().click();
        out.planApprovalClicked = true;
        note(`${tag} 出现计划停点，已点击真实批准按钮（第 1 次）`);
      }
    }

    if (terminal === null) {
      terminal = rec.events.find((e) => e.type === 'turn.done' || e.type === 'error') ?? null;
      if (terminal !== null) terminalSeenAt = Date.now();
    }

    // 按唯一 eventId 计数退出：同一 eventId 会被重复投递（event-hub 未按订阅隔离），
    // 用投递次数当收满判据会在真·半程时就退出，留下一个仍 executing 的回合，
    // 使下一条 ⑤ 场景被产品自身的单活动回合守卫取消，测不到用户点停止。
    const uniqueDeltas = new Set(
      rec.events.filter((e) => e.type === 'text.delta').map((e) => e.eventId),
    ).size;
    if (!interrupt && uniqueDeltas >= SIM.pieceCount) {
      await page.waitForTimeout(1_200);
      rec = await readRecorder(page);
      break;
    }
    if (interrupt && out.cancelClickedAt !== null && Date.now() - out.cancelClickedAt >= cancelGraceMs) {
      rec = await readRecorder(page);
      break;
    }
    if (terminal !== null && terminalSeenAt !== null && Date.now() - terminalSeenAt > 6_000) {
      rec = await readRecorder(page);
      break;
    }
  }

  await shot(page, `${tag}-final`);
  const endAt = Date.now();
  out.turnDurationMs = endAt - sent.sendClickedAt;
  out.deltaEvents = rec.deltas;
  // 同一 eventId 可能被重复投递（preload 每个订阅都会在同一条推送上触发本地 handler）；
  // 判定一律按唯一 eventId 去重后的数字，避免把重复投递当成流式能力。
  const deltaEv = rec.events.filter((e) => e.type === 'text.delta');
  out.uniqueDeltaEventIds = new Set(deltaEv.map((e) => e.eventId).filter((x) => x !== '')).size;
  out.dupFactor =
    out.uniqueDeltaEventIds > 0 ? Number((deltaEv.length / out.uniqueDeltaEventIds).toFixed(2)) : null;
  out.uniqueDeltaAt = [...new Map(deltaEv.map((e) => [e.eventId, e.at])).values()].sort(
    (a, b) => a - b,
  );
  out.firstDeltaAt = rec.deltaAt[0] ?? null;
  out.lastDeltaAt = rec.deltaAt[rec.deltaAt.length - 1] ?? null;
  out.firstDeltaLatencyMs = out.firstDeltaAt === null ? null : out.firstDeltaAt - sent.sendClickedAt;
  out.streamSpanMs =
    out.firstDeltaAt !== null && out.lastDeltaAt !== null ? out.lastDeltaAt - out.firstDeltaAt : 0;
  out.distinctDomGrowth = distinctGrowth(rec.domLens);
  out.domSamples = rec.domLens.length;
  out.terminalEvent = terminal;
  out.events = rec.events;
  out.eventTypes = rec.events.map((e) => (e.finishReason ? `${e.type}:${e.finishReason}` : e.type));
  out.errorEvents = rec.events.filter((e) => e.type === 'error');
  out.ipcCalls = rec.ipc;
  out.stopModeTail = rec.stopPolls.slice(-12);
  out.busyStillSet = rec.stopPolls.slice(-1).some(([, stops]) => stops > 0);
  out.postCancelDeltaCount =
    out.cancelClickedAt === null
      ? null
      : out.uniqueDeltaAt.filter((at) => at > out.cancelClickedAt).length;
  out.postCancelDeltaWindowMs = out.cancelClickedAt === null ? null : endAt - out.cancelClickedAt;

  // 宿主自报状态：session.load 读落库视图（不从前台推断）
  out.sessionView = await page.evaluate(async () => {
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
      runtimeStatus: view.runtimeStatus ?? null,
      cancelledAt: view.cancelledAt ?? null,
      lastErrorCode: view.lastErrorCode ?? null,
      messages: (view.messages ?? []).map((m) => ({
        role: m.role,
        chars: (m.text ?? '').length,
        bytes: new TextEncoder().encode(m.text ?? '').length,
        truncated: m.truncated === true,
        // v7 新增：正文原样带出，用于「DOM 气泡正文 = 落库正文」这条显示层判据
        text: m.text ?? '',
      })),
    };
  });
  // 落库正文（最后一条非空助手消息）：v6 用「最后一个气泡」取样，会命中渲染层
  // 追加的 20 字符收尾摘要（machine.ts:258），因此 v7 改为按落库正文匹配气泡。
  const answerText = (out.sessionView?.messages ?? [])
    .filter((m) => m.role === 'assistant' && m.chars > 0)
    .map((m) => m.text)
    .at(-1) ?? '';
  out.domText = await page
    .evaluate((expected) => {
      const isVis = (node) => {
        if (!(node instanceof HTMLElement)) return false;
        if (node.closest('[hidden]') !== null) return false;
        const rect = node.getBoundingClientRect();
        return node.offsetParent !== null && rect.width > 0 && rect.height > 0;
      };
      const norm = (value) => String(value).replace(/\s+/g, '');
      const want = norm(expected);
      const nodes = [...document.querySelectorAll('.pc-msg--assistant .pc-msg__body')].filter(isVis);
      const bubbles = nodes.map((node) => {
        const value = String(node.textContent ?? '');
        const compact = norm(value);
        return {
          chars: value.length,
          bytes: new TextEncoder().encode(value).length,
          normChars: compact.length,
          // 正文与落库逐字一致（去空白后）
          matched: want !== '' && compact === want,
          // 正文长度恰为落库正文两倍：重复投递既可能是"整段×2"也可能是"每块×2 交替"
          //（v6 截图实测为 段落1 段落1 段落2 段落2…），因此按长度判定，不预设排列形状
          doubled: want !== '' && compact.length === 2 * want.length,
          head: compact.slice(0, 40),
          tail: compact.slice(-40),
        };
      });
      const matched = bubbles.filter((b) => b.matched);
      const doubled = bubbles.filter((b) => b.doubled);
      const last = bubbles[bubbles.length - 1];
      const firstMatch = matched[0];
      // 诊断用：最接近落库正文长度的那个气泡（若 ④c 因渲染层文本归一化差异而 FAIL，
      // 这一行能区分「正文被重复投递」与「markdown 渲染改写」两种成因）
      let nearest = null;
      for (const b of bubbles) {
        if (nearest === null || Math.abs(b.normChars - want.length) < Math.abs(nearest.normChars - want.length)) {
          nearest = b;
        }
      }
      return {
        // 口径：与落库正文一致的那个气泡（v6 的 assistantChars 语义在此被纠正）
        assistantChars: firstMatch === undefined ? -1 : firstMatch.chars,
        assistantBytes: firstMatch === undefined ? -1 : firstMatch.bytes,
        // v6 旧口径原样保留，便于逐字对账「量的到底是哪个节点」
        lastBubbleChars: last === undefined ? -1 : last.chars,
        answerBubbleCount: matched.length,
        doubledBubbleCount: doubled.length,
        doubledBubbleChars: doubled.map((b) => b.chars),
        // 成因可见化：把 2× 气泡的首尾各 40 字（去空白）记入证据，用于区分
        // "整段重复"与"每块重复"，不改变任何判据阈值
        doubledBubbleShapes: doubled.map((b) => `${b.head}…${b.tail}`),
        expectedChars: want.length,
        nearestBubbleNormChars: nearest === null ? -1 : nearest.normChars,
        nearestBubbleRawChars: nearest === null ? -1 : nearest.chars,
        visibleAssistantBubbles: bubbles.length,
        bubbleChars: bubbles.map((b) => b.chars),
        system: [...document.querySelectorAll('.pc-msg--system')].map((n) => String(n.textContent ?? '').trim()),
      };
    }, answerText)
    .catch(() => ({
      assistantChars: -1,
      assistantBytes: -1,
      lastBubbleChars: -1,
      answerBubbleCount: 0,
      doubledBubbleCount: 0,
      doubledBubbleChars: [],
      doubledBubbleShapes: [],
      expectedChars: -1,
      nearestBubbleNormChars: -1,
      nearestBubbleRawChars: -1,
      visibleAssistantBubbles: 0,
      bubbleChars: [],
      system: [],
    }));
  return out;
}

// ---------- 主流程 ----------
/** 本轮真正写出的字节指纹；清单只从这里取值。 */
const ARTIFACT_HASHES = new Map();

/**
 * 写产物并登记哈希：哈希取自「正要写出去的这段字节」，写完立刻回读磁盘对账。
 * v7 初版的缺陷是清单先于 summarize 生成，于是读盘算出的是上一轮遗留文件的哈希，
 * 顺序错了不报错、只静默给出复算即失配的指纹——所以指纹必须绑住写入动作本身。
 * @returns {boolean} 落盘字节与内存字节是否逐字一致
 */
function emitArtifact(name, text) {
  const bytes = Buffer.from(text, 'utf8');
  const file = path.join(ART, name);
  writeFileSync(file, bytes);
  ARTIFACT_HASHES.set(name, sha256Of(bytes));
  return existsSync(file) && sha256Of(readFileSync(file)) === sha256Of(bytes);
}

/**
 * 清单落盘后再与磁盘当前字节复算一次；复算失配说明产物被覆盖或截断，
 * 此时任何 PASS 都不可复核，必须由调用方判驱动失败。
 * @returns {string[]} 失配的文件名
 */
function writeManifest() {
  const entries = [...ARTIFACT_HASHES.entries()];
  writeFileSync(path.join(ART, 'sha256.txt'), `${entries.map(([f, h]) => `${f}  sha256=${h}`).join('\n')}\n`);
  return entries.filter(([f, h]) => sha256Of(readFileSync(path.join(ART, f))) !== h).map(([f]) => f);
}

function summarize() {
  emitArtifact('evidence.json', `${JSON.stringify(evidence, null, 2)}\n`);
  emitArtifact('raw-driver.json', `${JSON.stringify(RAW, null, 2)}\n`);
  const staleManifest = writeManifest();
  const bad = evidence.filter((e) => e.verdict !== 'PASS');
  process.stdout.write(
    `\n取证条目汇总：${evidence.length - bad.length} PASS / ${bad.length} 非 PASS（共 ${evidence.length} 条）\n`,
  );
  for (const item of bad) process.stdout.write(`  非 PASS → ${item.id} [${item.verdict}]\n`);
  for (const { child } of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  if (staleManifest.length > 0) {
    process.stdout.write(
      `  清单失配 → ${staleManifest.join(', ')}（sha256.txt 与产物字节不一致，取证不可复核，判驱动失败）\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.exitCode = bad.length === 0 ? 0 : 1;
}

const SIM_CAVEAT =
  '传输层=dev-only 契约级 SSE 仿真端点（只替换传输层）；本条测的是桌面管线 renderer→preload→IPC→agent-runtime→model-host→transport，不是真实 Provider 能力（§13.8：G-REAL 仍 DEFERRED，无任何真实 API Key，见 docs/spec/31）';

function judgeStreaming(label, result, sims) {
  if (result === null) {
    fail(`${label}④ 发起对话（流式）`, ['未能驱动，见驱动异常条目']);
    return;
  }
  const sim = sims[sims.length - 1] ?? null;
  const ok =
    result.uniqueDeltaEventIds >= 4 &&
    result.distinctDomGrowth >= 4 &&
    result.streamSpanMs >= 1_000 &&
    (result.domText?.assistantChars ?? 0) > 0;
  record(
    `${label}④ 发起对话（流式）`,
    ok ? 'PASS' : 'FAIL',
    [
      `唯一 text.delta 事件（按 eventId 去重）=${result.uniqueDeltaEventIds}（未去重投递 ${result.deltaEvents}，重复系数 ${result.dupFactor}×）；首字延迟=${result.firstDeltaLatencyMs}ms；流式跨度=${result.streamSpanMs}ms`,
      `助手气泡=${result.domText?.assistantChars} 字符 / ${result.domText?.assistantBytes} UTF-8 字节（可见气泡数=${result.domText?.visibleAssistantBubbles}）；DOM 长度递增采样=${result.distinctDomGrowth}（轮询样本=${result.domSamples}，100ms/次）→ 逐块增长，非一次性终稿`,
      `仿真端点侧：收到 stream=true 请求=${sims.filter((r) => r.stream).length} 条；本轮写入块数=${sim?.chunksWritten ?? 'n/a'}，写出字节=${sim?.bytesWritten ?? 'n/a'}，Bearer 头长度=${sim?.authorizationLength ?? 'n/a'}（不落明文密钥）`,
      `终态事件=${JSON.stringify(result.terminalEvent)}；错误事件=${result.errorEvents.length === 0 ? '无' : JSON.stringify(result.errorEvents)}`,
      `宿主 session.load → runtimeStatus=${result.sessionView?.runtimeStatus ?? 'n/a'} lastErrorCode=${result.sessionView?.lastErrorCode ?? 'null'} 落库助手消息字符数=${JSON.stringify((result.sessionView?.messages ?? []).filter((m) => m.role === 'assistant').map((m) => `${m.chars}c/${m.bytes}B`))}`,
      `定位器歧义修复证明：DOM 内 ${result.composerDomCount} 个 .pc-prompt__input，可见 ${result.composerVisibleCount} 个，命中 #${result.pickedComposerIndex} 归属 ${result.pickedComposerContainer}`,
      SIM_CAVEAT,
    ],
  );
}

function judgeInterrupt(label, result, sims) {
  if (result === null) {
    fail(`${label}⑤ 中断对话`, ['未能驱动，见驱动异常条目']);
    return;
  }
  const sim = sims[sims.length - 1] ?? null;
  const viaUi = result.cancelPath === 'ui-stop-button';
  const cancelled =
    result.sessionView?.runtimeStatus === 'cancelled' ||
    result.eventTypes.includes('turn.done:cancelled');
  const partialKept =
    (result.domText?.assistantChars ?? 0) > 0 ||
    (result.sessionView?.messages ?? []).some((m) => m.role === 'assistant' && m.chars > 0);
  const stoppedStreaming =
    result.cancelClickedAt !== null && result.postCancelDeltaCount === 0;
  const ok = viaUi && cancelled && stoppedStreaming && result.busyStillSet === false && partialKept;
  record(
    `${label}⑤ 中断对话`,
    ok ? 'PASS' : 'FAIL',
    [
      `取消动作通道=${result.cancelPath ?? '未执行'}；出现时刻：停止按钮可见轮询=${result.stopControlPolls} 次（首次出现=${result.stopControlFirstSeenMs}ms），控件缺失轮询=${result.stopControlAbsentPolls} 次；点击/调用时 deltas=${result.cancelDeltasAtClick ?? 'n/a'}，发生在 +${result.cancelLatencyMs ?? 'n/a'}ms`,
      `stop IPC：${JSON.stringify(result.ipcCancel ?? null)}（渲染层桥为 Object.freeze 且 window.aster 不可配置，故调用侧写无法拦截；此处为经 aster.v1.agent.cancel 真实通道的显式调用与原样回执）`,
      `终态：runtimeStatus=${result.sessionView?.runtimeStatus ?? 'n/a'} cancelledAt=${result.sessionView?.cancelledAt ?? 'null'} lastErrorCode=${result.sessionView?.lastErrorCode ?? 'null'} 事件=${JSON.stringify(result.terminalEvent)}`,
      `取消后是否还有块：postCancelDeltaCount=${result.postCancelDeltaCount}（观察窗=${result.postCancelDeltaWindowMs}ms，仿真节奏=${SIM.chunkIntervalMs}ms/块 → 若不生效窗内应再见约 ${Math.floor((result.postCancelDeltaWindowMs ?? 0) / SIM.chunkIntervalMs)} 块）`,
      `传输层侧证：仿真端点本轮 abortedAt=${sim?.abortedAt ?? 'null'}（相对请求 +${sim && sim.abortedAt ? sim.abortedAt - sim.receivedAt : 'n/a'}ms）cleanlyEnded=${sim?.cleanlyEnded ?? 'n/a'} 实际写入块=${sim?.chunksWritten ?? 'n/a'}/${SIM.pieceCount} 内容块`,
      `busy 是否清掉：末次仍见停止按钮=${result.busyStillSet}；按钮模式轮询尾=${JSON.stringify(result.stopModeTail?.slice(-4) ?? [])}`,
      `部分文本是否保留：DOM 助手气泡=${result.domText?.assistantChars} 字符/${result.domText?.assistantBytes} 字节；落库消息=${JSON.stringify((result.sessionView?.messages ?? []).map((m) => ({ role: m.role, chars: m.chars, bytes: m.bytes, truncated: m.truncated })))}`,
      `错误事件=${result.errorEvents.length === 0 ? '无' : JSON.stringify(result.errorEvents)}`,
      viaUi
        ? ''
        : `本条判 FAIL 的原因：产品在生产工作台的流式期间从未渲染「停止」控件（.pc-send--stop 可见 0 次，而 text.delta 持续 ${result.streamSpanMs}ms）→ 用户无法点停止；已退化用产品自身 aster.v1.agent.cancel 通道量化取消效果。这不是"任务太快结束"：${SIM.pieceCount} 块 × ${SIM.chunkIntervalMs}ms 的慢 profile 下依然缺失`,
      SIM_CAVEAT,
    ].filter((line) => line !== ''),
  );
}

function judgeEventShape(label, result) {
  if (result === null) return;
  const evs = result.events ?? [];
  const byType = {};
  const idsByType = {};
  for (const e of evs) {
    byType[e.type] = (byType[e.type] ?? 0) + 1;
    idsByType[e.type] = idsByType[e.type] ?? new Set();
    if (e.eventId !== '') idsByType[e.type].add(e.eventId);
  }
  const firstTerminal = evs.find((e) => e.type === 'turn.done' || e.type === 'error');
  const firstDelta = evs.find((e) => e.type === 'text.delta');
  const terminalBeforeDelta =
    firstTerminal !== undefined && firstDelta !== undefined && firstTerminal.at < firstDelta.at;
  const dup = Object.entries(idsByType).map(
    ([t, set]) => `${t}=${byType[t]}次/${set.size}个唯一eventId`,
  );
  record(
    `${label}④b 事件时序与终态一致性（流式的副作用观察）`,
    terminalBeforeDelta ? 'FAIL' : 'PASS',
    [
      `首个终态=${JSON.stringify(firstTerminal ?? null)} 相对发送 +${firstTerminal ? firstTerminal.at - result.sendClickedAt : 'n/a'}ms；首个 text.delta 相对发送 +${firstDelta ? firstDelta.at - result.sendClickedAt : 'n/a'}ms → 终态早于首块=${terminalBeforeDelta}`,
      `后果：machine 收到 turn.done→retry.clear 会把 busy 置回 false（controller.ts:963），composer 因此不出现 .pc-send--stop，流式期间无停止控件可点`,
      `事件计数（同一订阅者收到的）：${dup.join('；')}；仿真应有内容块=${SIM.pieceCount}`,
      `宿主终态：runtimeStatus=${result.sessionView?.runtimeStatus ?? 'n/a'} lastErrorCode=${result.sessionView?.lastErrorCode ?? 'null'}；落库助手消息数=${(result.sessionView?.messages ?? []).filter((m) => m.role === 'assistant').length}（DOM 已显示 ${result.domText?.assistantChars} 字符）`,
    ],
  );
}

/**
 * v7 新增判据一：显示层一致性（D-2）。
 * 口径：DOM 中「正文等于落库正文」的助手气泡必须恰好一个，且不得出现正文翻倍的气泡。
 * 这条是加严，不替换 ④/⑤ 原判据；v6 的 ④ 曾把渲染层收尾摘要（20 字符）当成回答正文，
 * 本条同时记下旧口径 lastBubbleChars，让两处差异可核对。
 */
function judgeDisplay(label, result) {
  if (result === null) return;
  const d = result.domText ?? {};
  const ok =
    (d.answerBubbleCount ?? 0) === 1 &&
    (d.doubledBubbleCount ?? 0) === 0 &&
    (d.assistantChars ?? -1) >= 0;
  record(
    `${label}④c 显示层一致性（DOM 气泡正文 = 落库正文，且无翻倍气泡）`,
    ok ? 'PASS' : 'FAIL',
    [
      `落库正文（去空白后）=${d.expectedChars ?? 'n/a'} 字符；DOM 中正文与之完全一致的气泡数=${d.answerBubbleCount ?? 0}，正文长度为落库两倍的气泡数=${d.doubledBubbleCount ?? 0}（其字符数=${JSON.stringify(d.doubledBubbleChars ?? [])}）`,
      `2× 气泡首尾取样（去空白各 40 字）=${JSON.stringify(d.doubledBubbleShapes ?? [])}`,
      `成因诊断：最接近落库正文长度的气泡=去空白 ${d.nearestBubbleNormChars ?? 'n/a'} 字符（原样 ${d.nearestBubbleRawChars ?? 'n/a'} 字符）`,
      `DOM 可见助手气泡字符数序列=${JSON.stringify(d.bubbleChars ?? [])}；v6 旧口径「最后一个气泡」=${d.lastBubbleChars ?? 'n/a'} 字符（渲染层收尾摘要，非回答正文）`,
      `UI 侧系统行=${JSON.stringify(d.system ?? [])}`,
      ok ? '' : '本条判 FAIL 的原因：页面正文与落库正文不一致（重复投递、丢块或渲染改写，见上面成因诊断行）',
      SIM_CAVEAT,
    ].filter((line) => line !== ''),
  );
}

/**
 * v7 新增判据二：投递唯一性（D-1）。
 * 口径：同一订阅者收到的每个事件类型，投递次数必须等于唯一 eventId 数（系数 1.00×）。
 * 早期实现按订阅 ID 扇出，而 `webContents.send` 在渲染进程内是广播，
 * 驱动的同窗口第二条监听会把每个事件放大成 2 份（实测 88 次投递 / 44 个唯一 eventId）。
 */
function judgeDelivery(label, result) {
  if (result === null) return;
  const evs = result.events ?? [];
  const byType = {};
  const idsByType = {};
  for (const e of evs) {
    byType[e.type] = (byType[e.type] ?? 0) + 1;
    idsByType[e.type] = idsByType[e.type] ?? new Set();
    if (e.eventId !== '') idsByType[e.type].add(e.eventId);
  }
  const ratios = Object.entries(byType).map(
    ([t, count]) => `${t}=${(count / (idsByType[t]?.size || 1)).toFixed(2)}×（${count} 次/${idsByType[t]?.size ?? 0} 唯一）`,
  );
  const anyDup = Object.entries(byType).some(([t, count]) => count !== (idsByType[t]?.size ?? count));
  const stopRows = (result.domText?.system ?? []).filter((line) => line.includes('已停止')).length;
  const ok = !anyDup && stopRows <= 1;
  record(
    `${label}④d 投递唯一性（每个事件类型投递次数 = 唯一 eventId 数）`,
    ok ? 'PASS' : 'FAIL',
    [
      `同窗口存在 2 条监听器（产品自身订阅 + 驱动取证探针），按发送端去重后每个消费者都应只收到 1 份；重复系数=${ratios.join('；') || '无事件'}`,
      `text.delta 重复系数=${result.dupFactor ?? 'n/a'}（投递 ${result.deltaEvents ?? 0} / 唯一 ${result.uniqueDeltaEventIds ?? 0}）`,
      `UI 侧「已停止」系统行数=${stopRows}（重复投递时曾出现 2 行）`,
      ok ? '' : '本条判 FAIL 的原因：仍有事件类型被重复投递，或 UI 出现多份终态行',
      SIM_CAVEAT,
    ].filter((line) => line !== ''),
  );
}

async function main() {
  mkdirSync(ART, { recursive: true });
  mkdirSync(SCREENS, { recursive: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WS, { recursive: true });
  writeFileSync(
    path.join(WS, 'README.md'),
    '# e2-prod-v2 验证工作区\n用于 ④/⑤ 生产工作台取证的临时目录（v2 专用，不与 v1 复用）。\n',
  );

  const secrets = readRepoDevSecrets();
  note(`credentialRef=既有本机 dev Postgres(docker:powercollab-pg:55440) + scripts/verify-m1.mjs 开发常量；dsn 指纹=${fp(secrets.pgUrl)} signingKey 长度=${secrets.signingKey.length}（不落明文）`);
  note(`fakeApiKeyRef=fp:${fp(FAKE_KEY)} length=${FAKE_KEY.length}（仿真用假值，非真实凭证）`);

  const portsFree = await Promise.all([PORTS.gateway, PORTS.fake, PORTS.sim].map((p) => portBusy(p)));
  if (portsFree.some(Boolean)) {
    fail('00 前置：端口占用', [`gateway/fake/sim 端口占用情况=${JSON.stringify(portsFree)} → 本轮不抢占并发会话，直接停止`]);
    return summarize();
  }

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
    deferred('A④ 发起对话（流式）', ['被 00 阻断']);
    deferred('A⑤ 中断对话', ['被 00 阻断']);
    deferred('B④ 发起对话（流式）', ['被 00 阻断']);
    deferred('B⑤ 中断对话', ['被 00 阻断']);
    return summarize();
  }
  const mig = await run('pnpm', ['--filter', '@powercollab/identity-gateway', 'migrate'], { env: gatewayEnv(secrets) });
  const seed = await run('pnpm', ['--filter', '@powercollab/identity-gateway', 'seed:demo'], { env: gatewayEnv(secrets) });
  const sim = startSimModelServer();
  await waitPort(PORTS.sim);
  pass('00 前置：真实服务 + 仿真传输端点', [
    `identity-gateway=${PORTS.gateway} fake-dingtalk=${PORTS.fake} 真实进程可达；仿真 SSE 端点=${PORTS.sim}（dev-only，只替换传输层，§13.8：不构成真实 Provider 证明）`,
    `migrate exit=${mig.code} seed:demo exit=${seed.code}（HEAD 提交 689a600 修的就是种子重放 23503）`,
    `端点注入方式=预置 userData/settings/model-endpoints.json（部署注入面），未修改任何产品代码`,
    `仿真 profile：块数=${SIM.pieceCount} 块间隔=${SIM.chunkIntervalMs}ms 首块延迟=${SIM.firstChunkDelayMs}ms（节奏只在仿真传输层，产品与测量代码不 sleep 造流，§13.4）`,
  ]);

  const runScenario = async (tag, label, prepare) => {
    const userData = path.join(WORK, `userdata-${tag}`);
    seedUserData(userData);
    let result = null;
    let streamRes = null;
    let cancelRes = null;
    let codes = [];
    try {
      const launched = await launchApp(userData);
      const { page, app } = launched;
      if (tag === 'a') await shot(page, 'a-01-login-gate');
      const loggedIn = await login(page, app, tag);
      RAW[`${tag}.login`] = loggedIn;
      if (!loggedIn.ok) {
        fail(`${label}0 场景${label} 登录`, [`登录未达成：browserOk=${loggedIn.browserOk} 详情=${loggedIn.reason ?? loggedIn.browserDetail}`]);
      } else {
        pass(`${label}0 场景${label} 登录（生产工作台，无 ?demo=1）`, [
          `浏览器引擎=${loggedIn.engine} 浏览器授权腿=${loggedIn.browserOk}`,
          `URL=${await page.evaluate(() => location.href)}`,
        ]);
        await shot(page, `${tag}-02-workbench`);
        if (prepare) await prepare(page, tag);

        const keySave = await page.evaluate(
          async (args) => {
            const api = globalThis.aster.v1;
            return JSON.parse(
              JSON.stringify(await api.settings.set({ input: { endpointId: args.endpointId, apiKey: args.apiKey } })),
            );
          },
          { endpointId: SIM_ID, apiKey: FAKE_KEY },
        );
        RAW[`${tag}.keySave`] = {
          ok: keySave.ok,
          code: keySave.error?.code ?? null,
          changedFields: keySave.value?.changedFields ?? null,
        };
        if (!keySave.ok) {
          fail(`${label}1 场景${label} 模型密钥录入（真实 settings.set）`, [
            `code=${keySave.error?.code} message=${String(keySave.error?.message ?? '').slice(0, 120)}`,
          ]);
        } else {
          pass(`${label}1 场景${label} 模型密钥录入（真实 settings.set → safeStorage）`, [
            `changedFields=${JSON.stringify(keySave.value?.changedFields)}（明文密钥不落盘、不入审计；fakeApiKeyRef 指纹=${fp(FAKE_KEY)}）`,
          ]);
        }

        await installRecorder(page);
        RAW[`${tag}.simBefore`] = sim.requests.length;
        const streamIdxBefore = sim.requests.length;
        streamRes = await driveTurn(page, {
          text: '请用几句话介绍这个仓库的结构，不要调用任何工具',
          interrupt: false,
          tag: `${tag}-stream`,
        });
        const streamSims = sim.requests.slice(streamIdxBefore);
        const cancelIdxBefore = sim.requests.length;
        cancelRes = await driveTurn(page, {
          text: '再详细说说渲染层与主进程的通信方式，分点讲',
          interrupt: true,
          tag: `${tag}-cancel`,
        });
        const cancelSims = sim.requests.slice(cancelIdxBefore);
        result = { streaming: streamRes, interruption: cancelRes };
        codes = asterCodes(launched.logLines);
        RAW[`${tag}.asterCodes`] = codes;
        RAW[`${tag}.streamSim`] = streamSims;
        RAW[`${tag}.cancelSim`] = cancelSims;
        judgeStreaming(`${label}`, streamRes, streamSims);
        judgeEventShape(`${label}`, streamRes);
        judgeDisplay(`${label}`, streamRes);
        judgeDelivery(`${label}`, streamRes);
        judgeInterrupt(`${label}`, cancelRes, cancelSims);
        judgeDisplay(`${label}b`, cancelRes);
        judgeDelivery(`${label}b`, cancelRes);
      }
      await app.close().catch(() => undefined);
    } catch (error) {
      fail(`${label}99 场景${label} 驱动异常`, [String(error?.stack ?? error).slice(0, 700)]);
      if (streamRes === null) fail(`${label}④ 发起对话（流式）`, ['未能驱动，见驱动异常条目']);
      if (cancelRes === null) fail(`${label}⑤ 中断对话`, ['未能驱动，见驱动异常条目']);
    }
    return { result, codes };
  };

  const a = await runScenario('a', 'A', null);
  emitArtifact('scenario-a.json', `${JSON.stringify(a.result ?? null, null, 2)}\n`);

  let bCodes = [];
  const b = await runScenario('b', 'B', async (page, tag) => {
    const openRes = await page.evaluate(async (dir) => {
      const api = globalThis.aster.v1;
      const opened = JSON.parse(JSON.stringify(await api.workspace.open({ path: dir })));
      if (!opened.ok) return { opened };
      const trusted = JSON.parse(
        JSON.stringify(await api.workspace.setTrust({ workspaceId: opened.value.workspaceId, trust: 'trusted' })),
      );
      return { opened, trusted };
    }, WS);
    RAW['b.workspace'] = openRes;
    const workspaceOk = openRes.opened?.ok === true && openRes.trusted?.ok === true;
    record(
      'B1 场景B 打开并信任工作区（真实 IPC）',
      workspaceOk ? 'PASS' : 'FAIL',
      [
        `workspace.open → ok=${openRes.opened?.ok} code=${openRes.opened?.error?.code ?? '-'} 初始 trustState=${openRes.opened?.value?.trustState ?? '-'}`,
        `workspace.setTrust(trusted) → ok=${openRes.trusted?.ok ?? '-'} trustState=${openRes.trusted?.value?.trustState ?? '-'}`,
        '注：open/setTrust 经 preload 直调（与用户经信任弹窗点「允许写入」走同一对产品通道）',
      ],
    );
    await shot(page, `${tag}-01-workbench-trusted`);
  });
  bCodes = b.codes;
  emitArtifact('scenario-b.json', `${JSON.stringify(b.result ?? null, null, 2)}\n`);

  const allCodes = [...new Set([...(a.codes ?? []), ...bCodes])];
  record(
    'X ASTER-AGENT-UNAVAILABLE 是否复现',
    allCodes.includes('ASTER-AGENT-UNAVAILABLE') ? 'FAIL' : 'PASS',
    [
      `主进程日志与事件流中出现的 ASTER-* 码集合=${JSON.stringify(allCodes)}`,
      `A 场景码=${JSON.stringify(RAW['a.asterCodes'] ?? [])} B 场景码=${JSON.stringify(bCodes)}`,
      `事件流 error 条目=${JSON.stringify(
        [a.result?.streaming, a.result?.interruption, b.result?.streaming, b.result?.interruption]
          .filter(Boolean)
          .flatMap((r) => r.errorEvents ?? []),
      )}`,
      allCodes.includes('ASTER-AGENT-UNAVAILABLE')
        ? '原失败点复现（会话项目根不可恢复 / 提案生产者未接线）'
        : '未复现：本轮 ④/⑤ 未出现 ASTER-AGENT-UNAVAILABLE',
    ],
  );

  deferred('R 真实 Provider（DeepSeek/内网端点）下的 ④/⑤', [
    '无真实 API Key（docs/spec/31：未获得任何真实凭证）；本轮全部结论基于契约级 SSE 仿真传输，禁止当能力证明（§13.8）。G-REAL 到期前判 DEFERRED，不计通过。',
  ]);

  sim.server.close();
  summarize();
}

function portBusy(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

main().catch((error) => {
  fail('驱动顶层异常', [String(error?.stack ?? error).slice(0, 900)]);
  summarize();
});
