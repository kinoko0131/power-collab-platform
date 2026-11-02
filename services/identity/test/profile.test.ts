/**
 * profile 结构等价单测（spec/30 §3.3 EQ-01/EQ-02、§3.4、§4.2）。
 *
 * 校验：manifest/timing/schema 可解析；cassette 请求哈希可复算；
 * 每个 cassette 响应符合 EQ-01（成功字段齐全）与 EQ-02（错误体四字段）。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE_DIR, DepError, loadProfile } from '../src/profile.js';
import { hashRequest } from '../src/canonical.js';

interface CassetteLine {
  caseId: string;
  request: { method: string; path: string; body: unknown };
  requestHash: string;
  response: { status: number; headers: Record<string, string>; body: Record<string, unknown> };
}

const cassette: CassetteLine[] = readFileSync(`${DEFAULT_PROFILE_DIR}/cassette.jsonl`, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as CassetteLine);

const profile = loadProfile();

describe('profile 加载', () => {
  it('manifest 与 timing 字段合法且错误码清单为 16 条', () => {
    expect(profile.depId).toBe('idp.dingtalk');
    expect(profile.profileId).toBe('dingtalk-v1');
    expect(profile.contractVersion).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/u);
    expect(profile.qrTtlSec).toBe(180);
    expect(profile.accessTokenTtlSec).toBe(7200);
    expect(new Set(profile.errorCodes).size).toBe(16);
  });

  it('profile 缺失时 fail-closed', () => {
    expect(() => loadProfile('/nonexistent/idp.dingtalk')).toThrow(DepError);
  });
});

describe('cassette 契约基线', () => {
  it('七类用例齐全且哈希可复算（未被静默改写）', () => {
    expect(cassette.map((item) => item.caseId)).toEqual([
      'C-IDP-01',
      'C-IDP-02',
      'C-IDP-03',
      'C-IDP-04',
      'C-IDP-05',
      'C-IDP-06',
      'C-IDP-07',
    ]);
    for (const item of cassette) {
      expect(hashRequest(item.request)).toBe(item.requestHash);
    }
  });

  it('成功响应字段齐全（EQ-01）', () => {
    const success = cassette.find((item) => item.caseId === 'C-IDP-01');
    expect(success).toBeDefined();
    const body = success?.response.body ?? {};
    for (const key of [
      'accessToken',
      'refreshToken',
      'expiresIn',
      'user',
      'org',
      'dept',
      'roles',
      'clearance',
    ]) {
      expect(body).toHaveProperty(key);
    }
  });

  it('错误响应统一为 {error:{message,type,param,code}}（EQ-02）', () => {
    for (const item of cassette.filter((entry) => entry.response.status >= 400)) {
      const error = item.response.body['error'] as Record<string, unknown> | undefined;
      expect(error).toBeDefined();
      expect(Object.keys(error ?? {}).sort()).toEqual(['code', 'message', 'param', 'type']);
      expect(profile.errorCodes).toContain(String(error?.['code']));
    }
  });
});
