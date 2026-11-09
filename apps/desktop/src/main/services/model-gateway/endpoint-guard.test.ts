/**
 * 出网策略：协议、白名单、endpointId 直连与重定向越界（spec/14 §2.2）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  assertEndpointEgress,
  assertRedirectAllowed,
  checkEndpointEgress,
} from './endpoint-guard.js';
import { GatewayError } from './errors.js';
import { endpointOf } from './test-support.js';

const POLICY = { allowedHosts: ['api.deepseek.com', '127.0.0.1', 'localhost'] };

describe('出网策略', () => {
  it('白名单内的 HTTPS 端点通过', () => {
    expect(checkEndpointEgress(endpointOf(), POLICY)).toBeNull();
    expect(
      checkEndpointEgress(endpointOf({ baseUrl: 'http://127.0.0.1:8080/v1' }), POLICY),
    ).toBeNull();
  });

  it('非白名单主机、公网 HTTP、含凭证 URL 全部拒绝', () => {
    const host = checkEndpointEgress(endpointOf({ baseUrl: 'https://other.example/v1' }), POLICY);
    expect(host?.code).toBe('ASTER-MODEL-EGRESS-DENIED');
    const insecure = checkEndpointEgress(
      endpointOf({ baseUrl: 'http://api.deepseek.com/v1' }),
      POLICY,
    );
    expect(insecure?.code).toBe('ASTER-MODEL-EGRESS-DENIED');
    const credential = checkEndpointEgress(
      endpointOf({ baseUrl: 'https://u:p@api.deepseek.com/v1' }),
      POLICY,
    );
    expect(credential?.code).toBe('ASTER-MODEL-EGRESS-DENIED');
  });

  it('endpointId 不得是 URL（禁止直连）', () => {
    expect(
      checkEndpointEgress(endpointOf({ id: 'https://api.deepseek.com/v1' }), POLICY)?.code,
    ).toBe('ASTER-MODEL-EGRESS-DENIED');
    expect(checkEndpointEgress(endpointOf({ id: '//api.deepseek.com/v1' }), POLICY)?.code).toBe(
      'ASTER-MODEL-EGRESS-DENIED',
    );
  });

  it('非法 URL 被拒绝', () => {
    expect(checkEndpointEgress(endpointOf({ baseUrl: 'not-a-url' }), POLICY)?.code).toBe(
      'ASTER-MODEL-EGRESS-DENIED',
    );
  });

  it('重定向目标必须仍在白名单且不降级', () => {
    expect(() => assertRedirectAllowed('https://api.deepseek.com/v2/chat', POLICY)).not.toThrow();
    expect(() => assertRedirectAllowed('https://evil.example/steal', POLICY)).toThrow();
    expect(() => assertRedirectAllowed('http://api.deepseek.com/v1', POLICY)).toThrow();
    expect(() => assertRedirectAllowed('::::', POLICY)).toThrow();
  });
});

describe('出网断言', () => {
  it('assert 版本允许白名单内的 HTTPS 与回环 HTTP 端点', () => {
    expect(() => assertEndpointEgress(endpointOf(), POLICY)).not.toThrow();
    expect(() =>
      assertEndpointEgress(endpointOf({ baseUrl: 'http://127.0.0.1:8080/v1' }), POLICY),
    ).not.toThrow();
  });

  it('assert 版本抛出带错误码的 GatewayError', () => {
    const assertDenied = () =>
      assertEndpointEgress(endpointOf({ baseUrl: 'https://evil.example/v1' }), POLICY);
    // 两项判据均在异常捕获之外，静默放行与伪装错误码都必须使测试失败。
    expect(assertDenied).toThrowError(GatewayError);
    expect(assertDenied).toThrowError(
      expect.objectContaining({ code: 'ASTER-MODEL-EGRESS-DENIED' }),
    );
  });
});
