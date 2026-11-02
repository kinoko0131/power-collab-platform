/**
 * 故障队列与控制面剧本（spec/30 §3.6）：只由 /__mock/control/fault 注入，
 * 业务路径不得出现 dependOnMode 之类的 mock 分支。
 *
 * 作者：Sam（@sam）
 */
import { errorResponse } from './errors.js';
import type { FaultSpec, FaultType, MockHttpResponse } from './types.js';

export class FaultQueue {
  private items: Array<{ spec: FaultSpec; remaining: number }> = [];

  inject(spec: FaultSpec): void {
    this.items.push({ spec, remaining: spec.count ?? 1 });
  }

  consume(type: FaultType): FaultSpec | null {
    const index = this.items.findIndex((item) => item.spec.type === type && item.remaining > 0);
    if (index < 0) return null;
    const item = this.items[index];
    if (item === undefined) return null;
    item.remaining -= 1;
    return item.spec;
  }

  reset(): void {
    this.items = [];
  }

  snapshot(): Array<FaultSpec & { remaining: number }> {
    return this.items.map((item) => ({ ...item.spec, remaining: item.remaining }));
  }
}

export function faultResponse(spec: FaultSpec): MockHttpResponse {
  switch (spec.type) {
    case 'timeout':
      return errorResponse(502, 'AUTH-2002', '暂时无法连接钉钉，请稍后重试', null);
    case 'server_error':
      return errorResponse(503, 'AUTH-2012', '身份服务维护中，请稍后', null);
    case 'rate_limit':
      return errorResponse(429, 'AUTH-2009', '尝试过于频繁，请稍后再试', null, {
        'retry-after': String(Number(spec.params?.['retryAfterSec'] ?? 1)),
      });
    case 'auth_fail':
      return errorResponse(401, 'AUTH-2003', '登录校验未通过，请重新扫码', null);
    default:
      return errorResponse(501, 'AUTH-2002', `仿真不支持的故障类型：${spec.type}`, null);
  }
}
