/**
 * 预览出网白名单单测（B-2 整改，spec/56 + 不可妥协项 #1）。
 *
 * 判据只有一条来源：主机清单复用模型网关的 `ASTER_MODEL_ALLOWED_HOSTS`
 * （`host/model-egress.parseAllowlist`），本文件不引入第二份清单语义。
 * 这些用例的存在意义是「未授权主机必须 0 请求」，因此先断言拒绝，再断言放行。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  attachPreviewEgressLock,
  checkPreviewEgress,
  previewEgressPolicyFromEnv,
  type GuestNavigationEvent,
  type PreviewEgressPolicy,
  type PreviewGuestLike,
} from './preview-policy.js';

const EMPTY: PreviewEgressPolicy = { allowedHosts: new Set<string>() };
const INTRANET: PreviewEgressPolicy = { allowedHosts: new Set(['intranet.corp']) };

describe('checkPreviewEgress 主机白名单', () => {
  it('清单为空时任何非回环主机一律拒绝（fail-closed）', () => {
    const result = checkPreviewEgress('https://example.com/', EMPTY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('host-not-allowlisted');
  });

  it('命中清单的主机放行', () => {
    expect(checkPreviewEgress('https://intranet.corp/app', INTRANET)).toEqual({
      ok: true,
      host: 'intranet.corp',
    });
  });

  it('不做子域通配：intranet.corp 在白名单不含 nav.intranet.corp', () => {
    const result = checkPreviewEgress('https://nav.intranet.corp/', INTRANET);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('host-not-allowlisted');
  });

  it('大小写与端口不影响判定', () => {
    expect(checkPreviewEgress('https://INTRANET.CORP:8443/x', INTRANET)).toEqual({
      ok: true,
      host: 'intranet.corp',
    });
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'https://169.254.169.254/',
    'http://[fe80::1]/',
  ])('链路本地/云元数据地址硬拒绝：%s', (url) => {
    const result = checkPreviewEgress(url, { allowedHosts: new Set(['169.254.169.254']) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('metadata-address');
  });

  it.each(['file:///etc/passwd', 'about:blank', 'data:text/html,x', 'javascript:alert(1)'])(
    '非 http(s) 协议在出网层同样拒绝：%s',
    (url) => {
      const result = checkPreviewEgress(url, { allowedHosts: new Set(['example.com']) });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('scheme');
    },
  );

  it.each(['https://api.deepseek.com/v1', 'https://deepseek.com/'])(
    '模型云端主机不得成为预览的第二出网点：%s',
    (url) => {
      const result = checkPreviewEgress(url, { allowedHosts: new Set(['api.deepseek.com']) });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('cloud-model-host');
    },
  );

  it.each(['http://127.0.0.1:8899/', 'http://localhost:5173/', 'http://[::1]:3000/'])(
    '回环地址始终放行（本地 dev server 预览不被打断）：%s',
    (url) => {
      expect(checkPreviewEgress(url, EMPTY).ok).toBe(true);
    },
  );

  it('内网私有段不等于自动放行：10.x 必须显式进清单', () => {
    expect(checkPreviewEgress('http://10.0.0.8/', EMPTY).ok).toBe(false);
    expect(checkPreviewEgress('http://10.0.0.8/', { allowedHosts: new Set(['10.0.0.8']) }).ok).toBe(
      true,
    );
  });

  it('不可解析地址拒绝而不是放行', () => {
    expect(checkPreviewEgress('not-a-url', EMPTY).ok).toBe(false);
  });
});

describe('previewEgressPolicyFromEnv', () => {
  it('复用模型网关的白名单环境变量，且归一化大小写与空白', () => {
    const policy = previewEgressPolicyFromEnv({
      ASTER_MODEL_ALLOWED_HOSTS: ' Intranet.Corp , nav.corp ,,',
    });
    expect([...policy.allowedHosts].sort()).toEqual(['intranet.corp', 'nav.corp']);
  });

  it('变量缺失时是空集（缺配置即全拒），不回落任何默认主机', () => {
    expect(previewEgressPolicyFromEnv({}).allowedHosts.size).toBe(0);
  });
});

describe('attachPreviewEgressLock', () => {
  it('页面内跳转/重定向按同一判据拦截，首跳合法不再代表后续合法', () => {
    const prevented: string[] = [];
    const listeners = new Map<
      'will-navigate' | 'will-redirect',
      (event: GuestNavigationEvent, url: string) => void
    >();
    const guest: PreviewGuestLike = {
      setWindowOpenHandler: () => ({ action: 'deny' }),
      on: (event, listener) => {
        listeners.set(event, listener);
      },
    };
    attachPreviewEgressLock(guest, INTRANET);
    expect([...listeners.keys()].sort()).toEqual(['will-navigate', 'will-redirect']);

    for (const [event, listener] of listeners) {
      for (const url of [
        'https://evil.example/',
        'https://intranet.corp/ok',
        'http://127.0.0.1:5173/',
      ]) {
        listener({ preventDefault: () => prevented.push(`${event}:${url}`) }, url);
      }
    }
    expect(prevented).toEqual([
      'will-navigate:https://evil.example/',
      'will-redirect:https://evil.example/',
    ]);
  });
});
