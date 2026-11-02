/**
 * 出网策略：网关是唯一出网点，端点必须来自注册表且命中域名白名单（spec/14 §2.2、spec/31）。
 *
 * 三道防线：
 * 1. `endpointId` 不得直接是 URL（禁止把 URL 当端点标识来绕过注册表）；
 * 2. 协议必须 HTTPS，HTTP 仅限回环地址；
 * 3. 主机必须命中配置白名单；重定向目标另行校验，防止"首跳合法、跳转越界"。
 *
 * 作者：Sam（@sam）
 */
import { GatewayError } from './errors.js';
import type { EgressPolicy, EndpointConfig } from './types.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export interface EgressDenial {
  code: string;
  message: string;
}

function denial(code: string, message: string): EgressDenial {
  return { code, message };
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** 校验单个端点是否允许出网；返回 null 表示通过 */
export function checkEndpointEgress(
  endpoint: EndpointConfig,
  policy: EgressPolicy,
): EgressDenial | null {
  if (/^(https?:)?\/\//i.test(endpoint.id) || endpoint.id.includes('://')) {
    return denial('ASTER-MODEL-EGRESS-DENIED', 'endpointId 不得是 URL，禁止端点直连');
  }
  const url = parseUrl(endpoint.baseUrl);
  if (url === null) return denial('ASTER-MODEL-EGRESS-DENIED', '端点 Base URL 非法');
  if (url.username !== '' || url.password !== '') {
    return denial('ASTER-MODEL-EGRESS-DENIED', '端点 Base URL 不得内嵌凭证');
  }
  const loopback = LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return denial('ASTER-MODEL-EGRESS-DENIED', '仅允许 HTTPS，HTTP 仅限回环地址');
  }
  if (!policy.allowedHosts.includes(url.hostname)) {
    return denial('ASTER-MODEL-EGRESS-DENIED', `主机 ${url.hostname} 不在出网白名单`);
  }
  return null;
}

export function assertEndpointEgress(endpoint: EndpointConfig, policy: EgressPolicy): void {
  const result = checkEndpointEgress(endpoint, policy);
  if (result !== null) {
    throw new GatewayError({ code: result.code, errorClass: 'unknown', message: result.message });
  }
}

/** 重定向目标校验：只允许白名单内主机，且协议不降级 */
export function assertRedirectAllowed(location: string, policy: EgressPolicy): void {
  const url = parseUrl(location);
  if (url === null) {
    throw new GatewayError({
      code: 'ASTER-MODEL-EGRESS-DENIED',
      errorClass: 'unknown',
      message: '重定向地址非法',
    });
  }
  const loopback = LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new GatewayError({
      code: 'ASTER-MODEL-EGRESS-DENIED',
      errorClass: 'unknown',
      message: '重定向降低协议安全性',
    });
  }
  if (!policy.allowedHosts.includes(url.hostname)) {
    throw new GatewayError({
      code: 'ASTER-MODEL-EGRESS-DENIED',
      errorClass: 'unknown',
      message: `重定向主机 ${url.hostname} 不在白名单`,
    });
  }
}
