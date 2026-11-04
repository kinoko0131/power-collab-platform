/**
 * 预览分区请求级出网闸门用例（首屏残留 + 子资源残留）。
 *
 * 关键判定：渲染层 `<webview src>` 的**首次加载**与页面自取的**子资源**都必须经
 * `checkPreviewEgress` 的同一份主机清单；未授权主机的实际请求数必须为 0（不可妥协项 #1）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { armPreviewRequestEgressGate, type PreviewRequestGateSession } from './preview-service.js';

type Listener = (details: { url: string }, callback: (r: { cancel?: boolean }) => void) => void;

/** 替身会话：记录注册参数与每个请求的放行/取消结果，等价于 Electron 的分区 webRequest */
function gateSession(): {
  session: PreviewRequestGateSession;
  audit: { message: string; fields?: Readonly<Record<string, unknown>> }[];
  request(urls: readonly string[]): { cancel: boolean }[];
  filters: { urls: readonly string[] }[];
} {
  let listener: Listener | null = null;
  const filters: { urls: readonly string[] }[] = [];
  const audit: { message: string; fields?: Readonly<Record<string, unknown>> }[] = [];
  const session: PreviewRequestGateSession = {
    webRequest: {
      onBeforeRequest(filter, next) {
        filters.push(filter);
        listener = next;
      },
    },
  };
  return {
    session,
    audit,
    filters,
    request(urls) {
      if (listener === null) throw new Error('闸门尚未挂载');
      return urls.map((url) => {
        let result: { cancel?: boolean } = {};
        listener?.({ url }, (response) => {
          result = response;
        });
        return { cancel: result.cancel === true };
      });
    },
  };
}

const POLICY = { allowedHosts: new Set(['intranet.example.com']) };

describe('预览请求级出网闸门', () => {
  it('未授权主机的首屏 src 被取消：请求不发出去，webview 拿不到任何内容', () => {
    const gate = gateSession();
    armPreviewRequestEgressGate({
      session: gate.session,
      policy: POLICY,
      logger: {
        warn: (message, fields) =>
          gate.audit.push({ message, ...(fields === undefined ? {} : { fields }) }),
      },
    });
    const [firstLoad] = gate.request(['https://evil.example.com/index.html']);
    expect(firstLoad?.cancel).toBe(true);
    expect(gate.audit).toHaveLength(1);
    expect(gate.audit[0]?.message).toBe('preview.egress_denied');
    expect(gate.audit[0]?.fields?.['reason']).toBe('host-not-allowlisted');
    // 协议过滤器必须显式覆盖线级四类：漏掉 ws/wss 时未列主机的握手不经任何判定（复验 N-1）
    expect(gate.filters[0]?.urls).toEqual(['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*']);
  });

  it('清单内主机的首屏与同源子资源放行', () => {
    const gate = gateSession();
    armPreviewRequestEgressGate({ session: gate.session, policy: POLICY });
    const results = gate.request([
      'https://intranet.example.com/app',
      'https://intranet.example.com/assets/main.js',
    ]);
    expect(results.map((item) => item.cancel)).toEqual([false, false]);
  });

  it('清单内页面的第三方子资源同样被取消（子资源残留关闭）', () => {
    const gate = gateSession();
    armPreviewRequestEgressGate({
      session: gate.session,
      policy: POLICY,
      logger: {
        warn: (message, fields) =>
          gate.audit.push({ message, ...(fields === undefined ? {} : { fields }) }),
      },
    });
    const [cdn] = gate.request(['https://cdn.public.example/track.js']);
    expect(cdn?.cancel).toBe(true);
    expect(gate.audit[0]?.fields?.['host']).toBe('cdn.public.example');
  });

  it('回环仍放行（本地 dev server），链路本地元数据地址在任何清单下都拒绝', () => {
    const gate = gateSession();
    armPreviewRequestEgressGate({
      session: gate.session,
      policy: { allowedHosts: new Set(['169.254.169.254']) },
    });
    const results = gate.request([
      'http://localhost:5173/',
      'http://127.0.0.1:8080/',
      'http://169.254.169.254/latest/meta-data/',
    ]);
    expect(results.map((item) => item.cancel)).toEqual([false, false, true]);
  });
});
