/**
 * 身份网关 HTTP 契约类型（spec/27 §3、§9；spec/30 EQ-02）。
 *
 * 作者：Sam（@sam）
 */
export interface ClockPort {
  now(): number;
}

export interface MockHttpRequest {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface MockHttpResponse {
  /** 0 表示连接中断（无响应），用于 disconnect 故障剧本 */
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export type FaultType =
  | 'rate_limit'
  | 'timeout'
  | 'disconnect'
  | 'malformed_chunk'
  | 'usage_missing'
  | 'auth_fail'
  | 'server_error'
  | 'slow_first_byte';

export interface FaultSpec {
  type: FaultType;
  /** 生效次数，默认 1；每次命中减 1 */
  count?: number;
  params?: Record<string, unknown>;
}

export type QrStatus = 'pending' | 'scanned' | 'confirmed' | 'denied' | 'expired';

export interface IdentityUser {
  userId: string;
  displayName: string;
  orgId: string;
  orgName: string;
  dept: Array<{ deptId: string; path: string }>;
  roles: string[];
  clearance: 'L1' | 'L2' | 'L3' | 'L4';
}
