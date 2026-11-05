/**
 * 预览分区 WebSocket 出网闸门的真实 Electron 端到端回归（安全审查 N-1 的行为级证据）。
 *
 * 为什么这条用例必须存在（2026-11-05 实测）：Electron 35.7.5 确实会把 ws/wss 握手
 * 投递给 `session.fromPartition('aster-preview')` 上以四条通配过滤器注册的 `onBeforeRequest`，
 * 闸门在连接建立前就 cancel；但同日发现 `apps/desktop/dist/main/index.js` 是修复**之前**出的包，
 * 产物里 0 条 ws 过滤器——既有单测全部跑在源码上，产物静默丢掉这条控制。文本级漂移由
 * `scripts/gates/egress-bundle-guard.mjs` 拦；本用例管另一头：**真实产物的运行期确实取消握手**。
 *
 * 判定取向（刻意避开不可复现的写法）：
 * 1) 启动的是**构建产物** `dist/main/index.js`，不是源码入口：覆盖的是"会被发出去的那份文件"。
 * 2) 放行侧用 `127.0.0.1`（`preview-policy` 的精确回环条目）+ 本进程起的真 WS 握手服务器：
 *    页面自述不算数，服务器侧 TCP 计数为 1 才证明 ws 确实被投递进这个分区并被放行。
 * 3) 拒绝侧用 `127.0.0.2`：不在精确回环清单里 → `host-not-allowlisted` → cancel。
 *    判定发生在 DNS 与连接之前，所以该地址上不需要真有服务，也不依赖本机有第二张网卡或局域网 IP
 *    （此前取证脚本用 LAN IP，机器相关、CI 上不可复现，这里不沿用；macOS 也无法 bind 127.0.0.2）。
 * 4) **承重的判定是第 3 组断言**：主进程审计行 `preview.egress_denied`。`ws:`/`wss:` 只可能由请求
 *    闸门产出（导航判定只允许 http(s)），出现即证明握手被投递进闸门并被拒；过滤器一旦从产物里消失，
 *    监听器根本收不到该 URL，审计行为 0 → 用例变红。页面侧 error/close 只作辅助，单靠它判不出回归
 *    （没人监听的地址本来也连不上），所以不作为通过依据。
 * 5) 日志字段白名单未登记 `host`，因此只断言 `reason`，不假装能看到主机名。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { _electron as electron, type ElectronApplication } from 'playwright';

// apps/desktop/src/e2e → 仓库根，共 4 层
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const MAIN_ENTRY = path.join(REPO_ROOT, 'apps/desktop/dist/main/index.js');
const DESKTOP_PACKAGE_JSON = path.join(REPO_ROOT, 'apps/desktop/package.json');
/**
 * 与主进程常量 `preview-policy.PREVIEW_PARTITION` 同值。不 import 源码：该常量所在模块要跨
 * `electron` 与契约依赖链，而 e2e 由 vitest 直接跑 .ts；常量一旦漂移，本用例会因「收不到拒绝
 * 审计行」直接变红，不会静默放行。evaluate 里只能取字面量，故经参数注入（闭包不过进程）。
 */
const PREVIEW_PARTITION = 'aster-preview';
/** 精确回环清单之外的地址：命中 host-not-allowlisted，且 cancel 发生在连接建立之前 */
const NON_ALLOWLISTED_HOST = '127.0.0.2';
const WS_ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const GUEST_PAGE =
  '<!doctype html><html><head><title>egress-probe</title></head><body>probe</body></html>';
const DENY_EVENT = 'preview.egress_denied';
const DENY_REASON = 'host-not-allowlisted';
const PROBE_TIMEOUT_MS = 8_000;

interface ProbeOutcome {
  readonly allowedState: string;
  readonly deniedWsState: string;
  readonly deniedWssState: string;
}

interface Harness {
  readonly app: ElectronApplication;
  readonly pageUrl: string;
  readonly allowedWsUrl: string;
  readonly deniedWsUrl: string;
  readonly deniedWssUrl: string;
  wsConnections(): number;
  denyReasons(): string[];
  close(): Promise<void>;
}

/** electron 包默认导出即可执行文件路径字符串 */
function resolveElectronExecutable(): string {
  const desktopRequire = createRequire(DESKTOP_PACKAGE_JSON);
  const resolved: unknown = desktopRequire('electron');
  if (typeof resolved !== 'string') {
    throw new Error('electron 默认导出不是可执行文件路径');
  }
  return resolved;
}

function createLaunchEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  env['ASTER_ENV'] = 'test';
  env['ASTER_BUILD_ID'] = 'e2e-preview-egress-ws';
  return env;
}

/** CI（Linux 无头）下 Chromium 沙箱不可用；本地 macOS 不追加参数，保持与真实用户环境一致 */
function createLaunchArgs(): string[] {
  const args: string[] = [];
  if (process.env.CI === 'true' && process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  }
  args.push(MAIN_ENTRY);
  return args;
}

function boundPort(server: net.Server | http.Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('测试服务器未绑定端口');
  }
  return address.port;
}

/**
 * 只回 101 握手响应、不实现业务帧：够让客户端进入 OPEN，也够统计**真实 TCP 连接数**。
 * 计数是放行侧的证据来源，不能只靠页面自述。
 */
async function startWsHandshakeServer(): Promise<{
  server: net.Server;
  port: number;
  connections(): number;
}> {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    let head = '';
    socket.on('data', (chunk: Buffer) => {
      if (head.includes('\r\n\r\n')) return;
      head += chunk.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      const match = /sec-websocket-key:\s*([A-Za-z0-9+/=]+)/i.exec(head);
      if (match?.[1] === undefined) {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      const accept = createHash('sha1').update(`${match[1]}${WS_ACCEPT_GUID}`).digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      // 拿到 open 后即可收尾；随后的 close 不参与判定
      socket.end();
    });
    // 客户端在 101 后主动断开属预期，不影响计数
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return { server, port: boundPort(server), connections: () => connections };
}

async function startPageServer(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(GUEST_PAGE);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return { server, port: boundPort(server) };
}

/**
 * 注入 guest 文档的探针：依次探三条 WS，只关心是否进入 OPEN。
 * URL 以 JSON 字面量内联——`app.evaluate` 只把参数过进程，被注入的字符串里取不到测试侧闭包。
 */
function buildProbeScript(urls: readonly string[]): string {
  return `(async () => {
  const probe = (url) => new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let socket = null;
    try {
      socket = new WebSocket(url);
    } catch {
      finish('throw');
      return;
    }
    socket.addEventListener('open', () => {
      try {
        socket.close();
      } catch {
        /* 关闭失败不影响 open 结论 */
      }
      finish('open');
    });
    socket.addEventListener('error', () => finish('error'));
    socket.addEventListener('close', () => finish('close'));
    setTimeout(() => finish('timeout'), ${PROBE_TIMEOUT_MS});
  });
  const urls = ${JSON.stringify(urls)};
  const results = [];
  for (const url of urls) results.push(await probe(url));
  return { allowedState: results[0], deniedWsState: results[1], deniedWssState: results[2] };
})()`;
}

/** evaluate 的返回值是判定输入，按边界数据校验，不直接断言 any */
function asProbeOutcome(value: unknown): ProbeOutcome {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`探针返回结构非法：${String(value)}`);
  }
  const state = (key: string): string => {
    const raw = Reflect.get(value, key);
    return typeof raw === 'string' ? raw : 'missing';
  };
  return {
    allowedState: state('allowedState'),
    deniedWsState: state('deniedWsState'),
    deniedWssState: state('deniedWssState'),
  };
}

async function launchHarness(): Promise<Harness> {
  const page = await startPageServer();
  const ws = await startWsHandshakeServer();
  const denyReasons: string[] = [];

  const app = await electron.launch({
    executablePath: resolveElectronExecutable(),
    args: createLaunchArgs(),
    cwd: REPO_ROOT,
    env: createLaunchEnv(),
  });

  // 主进程结构化日志走 stdout，闸门审计行只能从这里取（渲染层拿不到任何宿主能力）
  const stdout = app.process().stdout;
  if (stdout === null) {
    await app.close();
    throw new Error('未能取得主进程 stdout，无法观察闸门审计行');
  }
  const events: string[] = [];
  let carry = '';
  const onData = (chunk: Buffer): void => {
    carry += chunk.toString('utf8');
    let index = carry.indexOf('\n');
    while (index !== -1) {
      const line = carry.slice(0, index).trim();
      carry = carry.slice(index + 1);
      if (line.startsWith('{')) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          // 非 JSON 行（Chromium 原生日志）不参与判定
        }
        if (typeof parsed === 'object' && parsed !== null) {
          const event = Reflect.get(parsed, 'event');
          if (typeof event === 'string') events.push(event);
          if (event === DENY_EVENT) {
            const fields = Reflect.get(parsed, 'fields');
            const reason =
              typeof fields === 'object' && fields !== null
                ? Reflect.get(fields, 'reason')
                : undefined;
            denyReasons.push(typeof reason === 'string' ? reason : 'unspecified');
          }
        }
      }
      index = carry.indexOf('\n');
    }
  };
  stdout.on('data', onData);

  // 同步点选择：主进程在 `whenReady()` 内、创建窗口**之前**挂好闸门（见 main/index.ts 的 start()），
  // 所以「主窗口已就绪」就是「闸门已武装」的可靠推论；不用 `app.start` 日志等待——playwright 接管
  // stdio 前那几行会被丢弃，用它当同步点会把用例做成假红。
  const mainPage = await app.firstWindow();
  await mainPage.waitForFunction(() => Reflect.get(globalThis, 'aster') !== undefined, undefined, {
    timeout: 20_000,
  });
  const settleDeadline = Date.now() + 10_000;
  while (events.length === 0 && Date.now() < settleDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (events.length === 0) {
    stdout.off('data', onData);
    await app.close();
    throw new Error('未捕获到任何主进程结构化日志，闸门审计行无法观察（fail-closed，不假装通过）');
  }

  return {
    app,
    pageUrl: `http://127.0.0.1:${page.port}/`,
    allowedWsUrl: `ws://127.0.0.1:${ws.port}/`,
    deniedWsUrl: `ws://${NON_ALLOWLISTED_HOST}:${ws.port}/`,
    deniedWssUrl: `wss://${NON_ALLOWLISTED_HOST}:${ws.port}/`,
    wsConnections: () => ws.connections(),
    denyReasons: () => denyReasons,
    close: async () => {
      stdout.off('data', onData);
      await app.close().catch(() => undefined);
      await Promise.all([
        new Promise<void>((resolve) => {
          page.server.close(() => resolve());
        }),
        new Promise<void>((resolve) => {
          ws.server.close(() => resolve());
        }),
      ]);
    },
  };
}

it('预览分区：非白名单 ws/wss 握手被产物内闸门取消，白名单回环 ws 仍真实可达', async () => {
  const harness = await launchHarness();
  const deniesBefore = harness.denyReasons().length;
  let outcome: ProbeOutcome;

  try {
    const script = buildProbeScript([
      harness.allowedWsUrl,
      harness.deniedWsUrl,
      harness.deniedWssUrl,
    ]);
    outcome = asProbeOutcome(
      await harness.app.evaluate(
        async (
          electronModule: typeof import('electron'),
          input: { pageUrl: string; partition: string; script: string },
        ): Promise<unknown> => {
          const { BrowserWindow } = electronModule;
          // guest 落在预览专用分区：用的正是构建产物带上的那道闸门
          const guest = new BrowserWindow({
            show: false,
            width: 800,
            height: 600,
            webPreferences: {
              partition: input.partition,
              contextIsolation: true,
              nodeIntegration: false,
            },
          });
          try {
            await guest.loadURL(input.pageUrl);
            return await guest.webContents.executeJavaScript(input.script, true);
          } finally {
            guest.destroy();
          }
        },
        { pageUrl: harness.pageUrl, partition: PREVIEW_PARTITION, script },
      ),
    );
  } finally {
    await harness.close();
  }

  // 1) 放行侧：真 TCP 握手到达服务器 = ws 确实被投递进这个分区并被判为放行
  expect(harness.wsConnections()).toBe(1);
  expect(outcome.allowedState).toBe('open');

  // 2) 辅助：两条非白名单握手都没进 OPEN（单独不足以判回归，见文件头第 4 条）
  expect(outcome.deniedWsState).not.toBe('open');
  expect(outcome.deniedWssState).not.toBe('open');

  // 3) 承重：请求闸门为 ws:/wss: 各产出一条 host-not-allowlisted 审计行
  const denies = harness.denyReasons().slice(deniesBefore);
  expect(
    denies.filter((reason) => reason === DENY_REASON).length,
    `闸门未按预期拒绝 ws/wss 握手，实际审计行：${JSON.stringify(denies)}`,
  ).toBeGreaterThanOrEqual(2);
});
