/**
 * 预览出网闸门加固用例（安全复验 N-1 / N-2 的反例回归）。
 *
 * 三条硬判据：
 * 1. 闸门注册的协议过滤器必须覆盖 `ws`/`wss`——否则未列主机的 WebSocket 握手根本不会
 *    投递到监听器，判定形同不存在（0 次检查 = 逃逸）；
 * 2. 清单命中的命名主机在放行前必须做一次解析后地址复核（DNS 重绑形态）；
 * 3. 回环只放行精确条目，整段 127/8 与 `*.localhost` 不再自动合法。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  armPreviewRequestEgressGate,
  PREVIEW_REQUEST_GATE_URL_FILTERS,
  type PreviewRequestGateSession,
} from './preview-service.js';
import {
  checkPreviewEgress,
  checkPreviewRequestEgress,
  requiresResolvedAddressCheck,
  type PreviewEgressPolicy,
} from './preview-policy.js';

type Decision = { readonly cancel: boolean };
type GateListener = (details: { url: string }, callback: (r: { cancel?: boolean }) => void) => void;

/** 把过滤器模式还原成匹配器：只建模本层用到的「协议 + 通配主机 + 通配路径」形态 */
function filterMatches(patterns: readonly string[], url: string): boolean {
  const target = new URL(url);
  const scheme = target.protocol.replace(/:$/u, '');
  return patterns.some((pattern) => {
    const matched = /^(\*|https?|wss?):\/\/\*\/\*$/u.exec(pattern);
    if (matched === null) return false;
    return matched[1] === '*' || matched[1] === scheme;
  });
}

interface GateHarness {
  readonly session: PreviewRequestGateSession;
  readonly audit: { message: string; fields?: Readonly<Record<string, unknown>> }[];
  readonly filters: { urls: readonly string[] }[];
  /** 模拟分区收到一条请求：先按过滤器判定是否投递，再返回最终是否放行 */
  deliver(url: string): Promise<Decision & { readonly delivered: boolean }>;
  readonly resolveCalls: string[];
}

function gateSession(
  resolveHost?: (host: string) => Promise<{ endpoints: { address: string }[] }>,
) {
  let listener: GateListener | null = null;
  const filters: { urls: readonly string[] }[] = [];
  const audit: { message: string; fields?: Readonly<Record<string, unknown>> }[] = [];
  const resolveCalls: string[] = [];
  const session: PreviewRequestGateSession = {
    webRequest: {
      onBeforeRequest(filter, next) {
        filters.push(filter);
        listener = next;
      },
    },
    ...(resolveHost === undefined
      ? {}
      : {
          resolveHost: async (host: string) => {
            resolveCalls.push(host);
            return resolveHost(host);
          },
        }),
  };
  const harness: GateHarness = {
    session,
    audit,
    filters,
    resolveCalls,
    async deliver(url) {
      if (listener === null) throw new Error('闸门尚未挂载');
      const delivered = filterMatches(filters[0]?.urls ?? [], url);
      if (!delivered) return { cancel: false, delivered: false };
      let decision: { cancel?: boolean } = {};
      await new Promise<void>((resolve) => {
        listener?.({ url }, (response) => {
          decision = response;
          resolve();
        });
      });
      return { cancel: decision.cancel === true, delivered: true };
    },
  };
  return harness;
}

const POLICY: PreviewEgressPolicy = { allowedHosts: new Set(['intranet.example.com']) };

function armWithWarnings(
  resolveHost?: (host: string) => Promise<{ endpoints: { address: string }[] }>,
) {
  const harness = gateSession(resolveHost);
  armPreviewRequestEgressGate({
    session: harness.session,
    policy: POLICY,
    logger: {
      warn: (message, fields) =>
        harness.audit.push({ message, ...(fields === undefined ? {} : { fields }) }),
    },
  });
  return harness;
}

describe('预览请求闸门协议面（N-1：WebSocket 不得绕过判定）', () => {
  it('注册的过滤器覆盖 ws/wss：未列主机的握手一定会被投递到监听器', () => {
    const harness = armWithWarnings();
    expect(harness.filters[0]?.urls).toEqual([
      'http://*/*',
      'https://*/*',
      'ws://*/*',
      'wss://*/*',
    ]);
    expect(filterMatches(PREVIEW_REQUEST_GATE_URL_FILTERS, 'wss://evil.example/exfil')).toBe(true);
    expect(filterMatches(PREVIEW_REQUEST_GATE_URL_FILTERS, 'ws://evil.example:8081/')).toBe(true);
  });

  it.each(['wss://unlisted.example/exfil', 'ws://unlisted.example:8081/socket'])(
    '清单内页面的 WebSocket 连到清单外主机被取消且落审计行：%s',
    async (url) => {
      const harness = armWithWarnings();
      const result = await harness.deliver(url);
      expect(result.delivered).toBe(true);
      expect(result.cancel).toBe(true);
      expect(harness.audit).toHaveLength(1);
      expect(harness.audit[0]?.message).toBe('preview.egress_denied');
      expect(harness.audit[0]?.fields?.['reason']).toBe('host-not-allowlisted');
      expect(harness.audit[0]?.fields?.['host']).toBe('unlisted.example');
    },
  );

  it('未列主机的 ws/wss 逃逸计数为 0：整批请求里没有任何一条被放行', async () => {
    const harness = armWithWarnings();
    const urls = [
      'wss://exfil.example/ws',
      'ws://exfil.example:9000/ws',
      'https://exfil.example/ping',
      'http://exfil.example:8080/ping',
      'https://intranet.example.com/app',
    ];
    const decisions = [];
    for (const url of urls) decisions.push(await harness.deliver(url));
    const escaped = decisions.filter((item) => !item.cancel).map((item) => item.delivered);
    expect(escaped).toEqual([true]); // 只有清单内 https 一条真正出网
    expect(harness.audit).toHaveLength(4);
  });

  it('清单内主机的 wss 握手放行：同主机 WebSocket 与 https 属同一出网面', async () => {
    const harness = armWithWarnings();
    const result = await harness.deliver('wss://intranet.example.com/ws/live');
    expect(result.cancel).toBe(false);
    expect(harness.audit).toHaveLength(0);
  });

  it.each([
    'ftp://intranet.example.com/pub',
    'data:text/html,x',
    'file:///etc/passwd',
    'blob:https://intranet.example.com/x',
  ])('非传输协议在请求层 fail-closed，即使主机在清单内也拒绝：%s', (url) => {
    const result = checkPreviewRequestEgress(url, POLICY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('scheme');
  });

  it('清单内 https 首屏与同源子资源继续放行（不因加固而打断本地/内网预览）', async () => {
    const harness = armWithWarnings();
    const results = [];
    for (const url of ['https://intranet.example.com/app', 'https://intranet.example.com/a.js']) {
      results.push(await harness.deliver(url));
    }
    expect(results.map((item) => item.cancel)).toEqual([false, false]);
  });
});

describe('解析后地址复核（N-2：DNS 重绑形态）', () => {
  it('清单内主机解析到 169.254.169.254：取消并落 resolved-address-blocked 审计行', async () => {
    const harness = armWithWarnings(async () => ({ endpoints: [{ address: '169.254.169.254' }] }));
    const result = await harness.deliver('https://intranet.example.com/app');
    expect(result.cancel).toBe(true);
    expect(harness.resolveCalls).toEqual(['intranet.example.com']);
    expect(harness.audit[0]?.message).toBe('preview.egress_denied');
    expect(harness.audit[0]?.fields?.['reason']).toBe('resolved-address-blocked');
  });

  it.each([
    ['127.0.0.1', '白名单域名重绑到回环即打本地服务'],
    ['fe80::1', '链路本地段'],
    ['255.255.255.255', '广播段'],
    ['0.0.0.0', '未指定段'],
  ])('%s 一律拒绝：%s', async (address) => {
    const harness = armWithWarnings(async () => ({ endpoints: [{ address }] }));
    expect((await harness.deliver('https://intranet.example.com/')).cancel).toBe(true);
  });

  it('解析到多个地址时只要有一个危险段就拒绝', async () => {
    const harness = armWithWarnings(async () => ({
      endpoints: [{ address: '10.0.0.8' }, { address: '169.254.169.254' }],
    }));
    expect((await harness.deliver('https://intranet.example.com/')).cancel).toBe(true);
  });

  it('解析到内网业务地址（10.x）放行：复核只挡危险段，不把内网一刀切', async () => {
    const harness = armWithWarnings(async () => ({ endpoints: [{ address: '10.0.0.8' }] }));
    expect((await harness.deliver('https://intranet.example.com/')).cancel).toBe(false);
    expect(harness.audit).toHaveLength(0);
  });

  it('解析失败按拒绝处理（fail-closed），不落「放行但没人判定」的状态', async () => {
    const harness = armWithWarnings(async () => {
      throw new Error('DNS failure');
    });
    expect((await harness.deliver('https://intranet.example.com/')).cancel).toBe(true);
    expect(harness.audit[0]?.fields?.['reason']).toBe('dns-unavailable');
  });

  it('会话无 resolveHost 能力时闸门仍工作，且不误称已做解析复核', async () => {
    const harness = armWithWarnings();
    expect((await harness.deliver('https://intranet.example.com/app')).cancel).toBe(false);
    expect(harness.resolveCalls).toEqual([]);
    expect(harness.audit).toHaveLength(0);
  });

  it('字面 IP 与精确回环条目不触发解析复核：它们没有重绑窗口', async () => {
    const harness = armWithWarnings(async () => ({ endpoints: [{ address: '10.0.0.8' }] }));
    expect((await harness.deliver('http://127.0.0.1:5173/')).cancel).toBe(false);
    expect((await harness.deliver('http://localhost:5173/')).cancel).toBe(false);
    expect((await harness.deliver('http://[::1]:3000/')).cancel).toBe(false);
    expect(harness.resolveCalls).toEqual([]);
  });

  it('requiresResolvedAddressCheck 只对命名主机为真', () => {
    expect(requiresResolvedAddressCheck('intranet.example.com')).toBe(true);
    expect(requiresResolvedAddressCheck('10.0.0.8')).toBe(false);
    expect(requiresResolvedAddressCheck('127.0.0.1')).toBe(false);
    expect(requiresResolvedAddressCheck('localhost')).toBe(false);
    expect(requiresResolvedAddressCheck('::1')).toBe(false);
  });
});

describe('回环收窄（N-2：127/8 整段不再自动合法）', () => {
  it.each(['http://127.0.0.1:5173/', 'http://localhost:5173/', 'http://[::1]:3000/'])(
    '精确回环条目保持放行：%s',
    (url) => {
      expect(checkPreviewEgress(url, POLICY).ok).toBe(true);
      expect(checkPreviewRequestEgress(url, POLICY).ok).toBe(true);
    },
  );

  it.each(['http://127.0.0.2:6379/', 'http://127.9.9.9:9200/', 'http://dev.localhost:3000/'])(
    '整段回环与 *.localhost 后缀不再是合法入口：%s',
    (url) => {
      const result = checkPreviewEgress(url, POLICY);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('host-not-allowlisted');
    },
  );

  it('管理员显式下发 127.0.0.2 才生效：收窄不等于硬编码禁止', () => {
    const withExtra: PreviewEgressPolicy = { allowedHosts: new Set(['127.0.0.2']) };
    expect(checkPreviewEgress('http://127.0.0.2:6379/', withExtra).ok).toBe(true);
  });

  it('导航与请求两层对同一主机给出一致判定', () => {
    for (const url of ['https://intranet.example.com/a', 'https://evil.example/a']) {
      expect(checkPreviewEgress(url, POLICY).ok).toBe(checkPreviewRequestEgress(url, POLICY).ok);
    }
  });

  it('请求层接受 ws/wss、导航层不接受：ws 不是可导航文档', () => {
    expect(checkPreviewRequestEgress('wss://intranet.example.com/ws', POLICY).ok).toBe(true);
    expect(checkPreviewEgress('wss://intranet.example.com/ws', POLICY).ok).toBe(false);
  });
});
