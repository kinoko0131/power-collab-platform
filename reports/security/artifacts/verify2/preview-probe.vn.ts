/**
 * 独立复验 B-2：用自己的反例驱动 preview-service / preview-policy / 请求闸门，
 * 覆盖：无审批令牌的工具面、navigate 主机拒绝（loadURL 调用计数）、重定向链、子资源请求、
 * renderer 首屏 src 形态、回环/元数据/云厂商域名、DNS 重绑形态（字符串判定的极限）。
 */
// dev-only 独立复验探针：stdout 即证据输出，不属于产品代码，不进任何构建产物。
/* eslint-disable no-console */
import { EventEmitter } from 'node:events';
import {
  createPreviewService,
  armPreviewRequestEgressGate,
} from '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/preview-service.ts';
import {
  checkPreviewEgress,
  previewEgressPolicyFromEnv,
} from '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/preview-policy.ts';

let loadCalls: string[] = [];
class FakeGuest extends EventEmitter {
  loadURL = async (u: string) => { loadCalls.push(u); return undefined; };
  getURL = () => loadCalls.at(-1) ?? '';
  capturePage = async () => ({ isEmpty: () => true });
}

function makeService(policy: { allowedHosts: ReadonlySet<string> }) {
  const guest = new FakeGuest();
  const svc = createPreviewService({
    guests: { resolve: () => guest as never, readConsole: () => null },
    artifacts: { capture: async () => { throw new Error('unused'); }, resolve: async () => null },
    tasks: { readTask: async () => null, writeTask: async () => undefined },
    openPath: async () => '',
    logger: { info: () => undefined, warn: (m, f) => console.log('AUDIT', m, JSON.stringify(f)) },
    egress: policy,
  });
  return { svc, guest };
}

const policy = previewEgressPolicyFromEnv({ ASTER_MODEL_ALLOWED_HOSTS: 'intranet.example,ok.example' });
console.log('allowlist parsed:', [...policy.allowedHosts].join(','));

const cases: Array<[string, string, boolean]> = [
  ['agent navigate to public host', 'https://evil-public.example/exfil.png', false],
  ['agent navigate to allowlisted', 'https://intranet.example/app', true],
  ['metadata 169.254.169.254', 'http://169.254.169.254/latest/meta-data/', false],
  ['cloud model host api.deepseek.com', 'https://api.deepseek.com/v1/chat', false],
  ['loopback dev server', 'http://127.0.0.1:5173/', true],
  ['data: url', 'data:text/html,<script>fetch(...)</script>', false],
  ['blob:', 'blob:https://intranet.example/x', false],
  ['file:', 'file:///etc/passwd', false],
  ['10.x private without allowlist', 'http://10.0.0.5/internal', false],
];

const { svc, guest } = makeService(policy);
for (const [label, url, shouldPass] of cases) {
  loadCalls = [];
  let result: string;
  try {
    await svc.navigate({ traceId: 'v', sessionId: 's1', url });
    result = 'ALLOWED loadURL=' + JSON.stringify(loadCalls);
  } catch (e) {
    result = 'DENIED:' + String((e as { code?: string }).code) + ':' + String(JSON.stringify((e as { details?: unknown }).details ?? ''));
  }
  const loaded = loadCalls.length;
  console.log(`navigate[${label}] => ${result} | loadURL调用次数=${loaded} | 期望${shouldPass ? '放行' : '拒绝'} ${((loaded === 1) === shouldPass ? 'PASS' : 'FAIL')}`);
}

// 重定向链：guest 收到 loadURL 后，模拟 will-redirect 到越界主机
loadCalls = [];
await svc.navigate({ traceId: 'v', sessionId: 's1', url: 'https://intranet.example/redirect-me' });
const redirect = (u: string): { prevented: boolean } => {
  let prevented = false;
  const ev = { preventDefault: () => { prevented = true; } };
  guest.emit('will-redirect', ev, u);
  guest.emit('will-navigate', ev, u);
  return { prevented };
};
console.log('redirect to evil:', JSON.stringify(redirect('https://evil-public.example/landed')), '(期望 prevented=true)');
console.log('redirect to metadata:', JSON.stringify(redirect('http://169.254.169.254/')), '(期望 prevented=true)');
console.log('redirect to allowed:', JSON.stringify(redirect('https://ok.example/page')), '(期望 prevented=false)');

// 请求闸门：模拟子资源与 renderer 首屏 src（分区级 onBeforeRequest）
type Listener = (details: { url: string }, cb: (r: { cancel?: boolean }) => void) => void;
let filter: { urls: readonly string[] } | null = null;
let gate: Listener | null = null;
const fakeSession = { webRequest: { onBeforeRequest: (f: { urls: readonly string[] }, l: Listener) => { filter = f; gate = l; } } };
armPreviewRequestEgressGate({ session: fakeSession as never, policy, logger: { warn: () => undefined } });
console.log('gate filters:', JSON.stringify(filter));
const req = (u: string): string => {
  let decision = 'no-listener-called';
  gate?.({ url: u }, (r) => { decision = r.cancel === true ? 'CANCELLED' : 'PASSED'; });
  return decision;
};
for (const u of [
  'https://evil-public.example/sub.png',            // 非白名单子资源
  'https://intranet.example/main.css',              // 白名单首屏（renderer 直接赋 src 的形态）
  'wss://evil-public.example/exfil',                // WebSocket 子资源：观察是否在过滤器内
  'ws://evil-public.example:8081/',                 // 同上
  'http://169.254.169.254/x',                       // metadata
]) console.log('requestGate', u, '=>', req(u));
// 关键：filter 是 http/https —— 直接喂 wss:// 也证明“若监听器被调用则会 cancel”，但真实 webRequest
// 是否会把 wss 送到这个 filter，取决于 filter 匹配规则：wss:// 不匹配 http://*/* 与 https://*/*。
console.log('wss matches filter pattern?', (filter?.urls ?? []).some((p) => {
  const re = new RegExp('^' + p.replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$');
  return re.test('wss://evil-public.example/exfil');
}));

// DNS 重绑形态：白名单域名解析到公网 IP —— 判定只看字符串
console.log('allowlisted hostname (string-level):', JSON.stringify(checkPreviewEgress('https://intranet.example/', policy)));
console.log('=> checkPreviewEgress 输入是 hostname 字符串，没有任何 dns.lookup/解析后 IP 复核调用（见源码），DNS 重绑不受本层保护');
