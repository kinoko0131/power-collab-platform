/**
 * 统一错误体与错误类型映射（spec/30 EQ-02、spec/27 §9）。
 *
 * 作者：Sam（@sam）
 */
import type { MockHttpResponse } from './types.js';

const ERROR_TYPE: Record<string, string> = {
  'AUTH-2001': 'invalid_request',
  'AUTH-2002': 'server',
  'AUTH-2003': 'authentication',
  'AUTH-2004': 'authentication',
  'AUTH-2005': 'authentication',
  'AUTH-2006': 'permission',
  'AUTH-2007': 'authentication',
  'AUTH-2008': 'authentication',
  'AUTH-2009': 'rate_limit',
  'AUTH-2010': 'rate_limit',
  'AUTH-2011': 'authentication',
  'AUTH-2012': 'server',
  'ORG-3001': 'server',
  'ORG-3002': 'invalid_request',
  'ORG-3003': 'server',
  'ORG-3004': 'permission',
};

export function errorResponse(
  status: number,
  code: string,
  message: string,
  param: string | null,
  headers: Record<string, string> = {},
): MockHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: { error: { message, type: ERROR_TYPE[code] ?? 'server', param, code } },
  };
}
