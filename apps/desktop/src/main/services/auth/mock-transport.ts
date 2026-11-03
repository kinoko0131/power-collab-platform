/**
 * 仿真传输层：按 cassette 回放 + 故障剧本注入（spec/30 §3.5、§3.6）。
 *
 * 只替换传输层，不实现任何业务分支；业务适配器在 mock/real 下是同一份代码。
 *
 * 作者：Sam（@sam）
 */
import { TransportError } from './types.js';
import type { HttpRequest, HttpResponse, HttpTransport, Clock } from './types.js';
import type {
  CassetteEntry,
  FaultScript,
  IdentityProfile,
  IdentityProfileManifest,
} from './fixture-profile.js';

export interface MockTransportOptions {
  readonly clock: Clock;
  /** 激活的故障剧本 id；用例之间必须显式重置为不同实例，禁止继承状态 */
  readonly faultIds?: readonly string[];
}

function requestPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function matchesPath(request: CassetteEntry['request'], method: string, path: string): boolean {
  return request.method === method && request.path === path;
}

function matchesBody(
  expected: Readonly<Record<string, string | number | boolean>> | undefined,
  actual: unknown,
): boolean {
  if (expected === undefined) return true;
  if (typeof actual !== 'object' || actual === null) return false;
  const record = actual as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => record[key] === value);
}

function delayForPath(
  manifest: IdentityProfileManifest,
  path: string,
  timing: IdentityProfile['timing'],
): number {
  if (path === new URL(manifest.oauth.userTokenUrl).pathname) return timing.userTokenMs;
  if (path === new URL(manifest.oauth.refreshTokenUrl).pathname) return timing.refreshTokenMs;
  if (path === new URL(manifest.oauth.userInfoUrl).pathname) return timing.userInfoMs;
  if (path === new URL(manifest.oauth.corpTokenUrl).pathname) return timing.corpTokenMs;
  if (path === new URL(manifest.oauth.departmentListUrl).pathname) return timing.directoryMs;
  if (path === new URL(manifest.oauth.memberListUrl).pathname) return timing.memberPageMs;
  return timing.defaultMs;
}

function normaliseHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
}

function findFault(
  faults: readonly FaultScript[],
  activeIds: readonly string[],
  method: string,
  path: string,
  body: unknown,
): FaultScript | undefined {
  return faults.find((fault) => {
    if (!activeIds.includes(fault.id)) return false;
    if (
      fault.type !== 'timeout' &&
      fault.type !== 'clock_skew' &&
      fault.type !== 'response_override'
    ) {
      return false;
    }
    return matchesPath(fault.match, method, path) && matchesBody(fault.match.bodyMatch, body);
  });
}

function findCassette(
  cassette: readonly CassetteEntry[],
  method: string,
  path: string,
  body: unknown,
): CassetteEntry | undefined {
  return cassette.find(
    (entry) =>
      matchesPath(entry.request, method, path) && matchesBody(entry.request.bodyMatch, body),
  );
}

async function simulateDelay(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  try {
    await clock.sleep(ms, signal);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new TransportError('aborted', 'caller aborted');
    }
    throw error;
  }
}

export function createMockTransport(
  profile: IdentityProfile,
  options: MockTransportOptions,
): HttpTransport {
  const activeIds = options.faultIds ?? [];
  return {
    async request(request: HttpRequest): Promise<HttpResponse> {
      const path = requestPath(request.url);
      const fault = findFault(profile.faults, activeIds, request.method, path, request.body);

      if (fault?.type === 'timeout') {
        try {
          await options.clock.sleep(fault.afterMs, request.signal);
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            throw new TransportError('aborted', 'caller aborted');
          }
          throw error;
        }
        throw new TransportError('timeout', `simulated upstream timeout after ${fault.afterMs}ms`);
      }

      if (fault?.type === 'response_override') {
        await simulateDelay(
          options.clock,
          delayForPath(profile.manifest, path, profile.timing),
          request.signal,
        );
        const headers = normaliseHeaders(fault.response.headers);
        return {
          status: fault.response.status,
          headers,
          body: fault.response.body,
          text: JSON.stringify(fault.response.body),
        };
      }

      const entry = findCassette(profile.cassette, request.method, path, request.body);
      if (entry === undefined) {
        throw new TransportError('network', `cassette miss: ${request.method} ${path}`);
      }
      await simulateDelay(
        options.clock,
        delayForPath(profile.manifest, path, profile.timing),
        request.signal,
      );
      const headers = normaliseHeaders(entry.response.headers);
      if (fault?.type === 'clock_skew') {
        headers['date'] = new Date(options.clock.now() + fault.skewMs).toUTCString();
      }
      return {
        status: entry.response.status,
        headers,
        body: entry.response.body,
        text: JSON.stringify(entry.response.body),
      };
    },
  };
}
