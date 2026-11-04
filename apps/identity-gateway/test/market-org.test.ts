/**
 * 组织同步与市场内容下发测试。
 *
 * 重点：市场内容必须按登录身份与许可过滤——无许可条目不出现在响应里；
 * 未认证一律 401；响应与日志不得泄露钉钉凭证或令牌。
 *
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createManualClock, type ManualClock } from '../src/clock.js';
import type { DbPool } from '../src/db.js';
import {
  getFreePort,
  getTestPool,
  httpCall,
  loginViaDeviceFlow,
  makeConfig,
  resetData,
  seedEntitlements,
  startFakeDingtalk,
  startTestGateway,
  type LoginResult,
  type TestFake,
  type TestGateway,
} from './helpers.js';

let pool: DbPool;
let fake: TestFake;
let gateway: TestGateway;
let clock: ManualClock;

const ORG_ID = 'ding-demo-corp';

beforeAll(async () => {
  pool = await getTestPool();
  fake = await startFakeDingtalk();
  clock = createManualClock();
  const port = await getFreePort();
  gateway = await startTestGateway(makeConfig({ port, fakeBaseUrl: fake.baseUrl }), pool, clock);
});

afterAll(async () => {
  await gateway.close();
  await fake.close();
  await pool.end();
});

beforeEach(async () => {
  await resetData(pool);
  clock.set('2026-11-03T10:00:00.000Z');
});

async function login(userId: string): Promise<LoginResult> {
  return loginViaDeviceFlow(gateway.baseUrl, fake.baseUrl, userId);
}

function itemIds(reply: Awaited<ReturnType<typeof httpCall>>): string[] {
  return (reply.json['items'] as { id: string }[]).map((item) => item.id);
}

describe('未认证访问', () => {
  it('市场与组织同步端点在没有 access token 时一律 401', async () => {
    for (const path of ['/market/plugins', '/market/skills', '/org/sync/full', '/auth/session']) {
      const reply = await httpCall(gateway.baseUrl, 'GET', path);
      expect(reply.status).toBe(401);
      expect(reply.json['code']).toBe('AUTH-2008');
    }
  });
});

describe('按身份与许可过滤市场内容', () => {
  it('有许可用户看到对应条目，无许可用户完全看不到', async () => {
    await seedEntitlements(pool, [
      { orgId: ORG_ID, subjectType: 'org', subjectId: ORG_ID, licenseKey: 'license.base' },
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'license.pro' },
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'license.docs' },
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'role.analyst' },
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'clearance.L3' },
    ]);

    const pro = await login('u-1001');
    const proPlugins = await httpCall(gateway.baseUrl, 'GET', '/market/plugins', {
      bearer: pro.accessToken,
    });
    expect(proPlugins.status).toBe(200);
    // pc.plugin.hello 为 003 迁移登记的公开条目（required_license NULL）；
    // spec/47 F-02 判定规则「为空即公开」，与本用例既有的 pc.plugin.basic 同类，
    // 「无许可即不可见」只约束带许可键的条目，不约束公开条目
    expect(itemIds(proPlugins).sort()).toEqual([
      'pc.plugin.basic',
      'pc.plugin.docs',
      'pc.plugin.hello',
      'pc.plugin.pro',
    ]);

    const proSkills = await httpCall(gateway.baseUrl, 'GET', '/market/skills', {
      bearer: pro.accessToken,
    });
    expect(itemIds(proSkills).sort()).toEqual(['pc.skill.basic', 'pc.skill.review']);

    const basic = await login('u-1002');
    const basicPlugins = await httpCall(gateway.baseUrl, 'GET', '/market/plugins', {
      bearer: basic.accessToken,
    });
    expect(itemIds(basicPlugins)).toEqual(['pc.plugin.basic', 'pc.plugin.hello']);
    expect(basicPlugins.text).not.toContain('pc.plugin.pro');
    expect(basicPlugins.text).not.toContain('pc.plugin.docs');

    const basicSkills = await httpCall(gateway.baseUrl, 'GET', '/market/skills', {
      bearer: basic.accessToken,
    });
    expect(itemIds(basicSkills)).toEqual(['pc.skill.basic']);
    expect(basicSkills.text).not.toContain('pc.skill.review');
    // 公开条目（basic + hello）共 2 条，带许可条目对无许可身份不可见
    expect(basicPlugins.json['total']).toBe(2);

    // 组织快照的 licenses 也只含「org 级 ∪ 当前请求者」，不得泄露其他成员许可
    const basicSync = await httpCall(gateway.baseUrl, 'GET', '/org/sync/full', {
      bearer: basic.accessToken,
    });
    expect(basicSync.json['licenses']).not.toContain('license.pro');
    expect(basicSync.json['licenses']).not.toContain('license.docs');
  });

  it('身份快照包含角色、密级与许可，日志与响应不含钉钉凭证', async () => {
    await seedEntitlements(pool, [
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'license.pro' },
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'role.analyst' },
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'clearance.L3' },
    ]);
    const loginResult = await login('u-1001');
    expect(loginResult.body['roles']).toEqual(['analyst']);
    expect(loginResult.body['clearance']).toBe('L3');
    expect(loginResult.body['deptId']).toBe(7);
    expect(loginResult.body['deptPath']).toBe('示例集团/研发部');

    const current = await httpCall(gateway.baseUrl, 'GET', '/auth/session', {
      bearer: loginResult.accessToken,
    });
    expect(current.json['roles']).toEqual(['analyst']);
    expect(current.json['clearance']).toBe('L3');

    const market = await httpCall(gateway.baseUrl, 'GET', '/market/plugins', {
      bearer: loginResult.accessToken,
    });
    const haystack = market.text + current.text + gateway.logs.join('\n');
    for (const secret of [
      'appSecret',
      'appKey',
      'mock-app-secret',
      'mock-app-key',
      loginResult.deviceCode,
      loginResult.userCode,
      loginResult.accessToken,
      loginResult.refreshToken,
    ]) {
      expect(haystack).not.toContain(secret);
    }
  });

  it('许可被撤销后下一次请求立即看不到对应条目（按当前许可过滤）', async () => {
    await seedEntitlements(pool, [
      { orgId: ORG_ID, subjectType: 'user', subjectId: 'u-1001', licenseKey: 'license.pro' },
    ]);
    const loginResult = await login('u-1001');
    const before = await httpCall(gateway.baseUrl, 'GET', '/market/plugins', {
      bearer: loginResult.accessToken,
    });
    expect(itemIds(before)).toContain('pc.plugin.pro');

    await pool.query('DELETE FROM idp.entitlements WHERE license_key = $1', ['license.pro']);
    const after = await httpCall(gateway.baseUrl, 'GET', '/market/plugins', {
      bearer: loginResult.accessToken,
    });
    expect(itemIds(after)).not.toContain('pc.plugin.pro');
    expect(after.text).not.toContain('pc.plugin.pro');
  });
});

describe('组织全量同步', () => {
  it('返回部门树、成员与许可，版本号可校验', async () => {
    await seedEntitlements(pool, [
      { orgId: ORG_ID, subjectType: 'org', subjectId: ORG_ID, licenseKey: 'license.base' },
    ]);
    const loginResult = await login('u-1001');
    const sync = await httpCall(gateway.baseUrl, 'GET', '/org/sync/full', {
      bearer: loginResult.accessToken,
    });
    expect(sync.status).toBe(200);
    expect(sync.json['orgId']).toBe(ORG_ID);
    expect(sync.json['requester']).toBe('u-1001');
    expect(String(sync.json['orgVersion'])).toMatch(/^[0-9a-f]{64}$/);

    const departments = sync.json['departments'] as {
      deptId: number;
      name: string;
      parentId: number;
      path: string;
      order: number;
    }[];
    expect(departments.map((dept) => dept.deptId).sort()).toEqual([1, 7, 8]);
    expect(departments.find((dept) => dept.deptId === 7)?.path).toBe('示例集团/研发部');
    expect(departments.find((dept) => dept.deptId === 8)?.path).toBe('示例集团/研发部/运维组');

    const members = sync.json['members'] as {
      userId: string;
      displayName: string;
      status: string;
      modifiedAt: number;
    }[];
    expect(members.map((member) => member.userId).sort()).toEqual(['u-1001', 'u-1002']);
    expect(members.find((member) => member.userId === 'u-1001')?.displayName).toBe('张三');
    expect(members.every((member) => member.status === 'active')).toBe(true);
    expect(typeof members[0]?.modifiedAt).toBe('number');

    // 客户端契约：licenses 是字符串数组；syncedAt 是毫秒时间戳
    const licenses = sync.json['licenses'] as string[];
    expect(licenses).toContain('license.base');
    expect(typeof sync.json['syncedAt']).toBe('number');
  });
});

describe('响应安全头', () => {
  it('令牌与市场响应禁止缓存，核对页禁止内联脚本以外的资源', async () => {
    const loginResult = await login('u-1001');
    const market = await httpCall(gateway.baseUrl, 'GET', '/market/plugins', {
      bearer: loginResult.accessToken,
    });
    expect(market.headers.get('cache-control')).toBe('no-store');
    expect(market.headers.get('x-content-type-options')).toBe('nosniff');
    expect(market.headers.get('x-frame-options')).toBe('DENY');

    const verifyPage = await httpCall(gateway.baseUrl, 'GET', '/auth/device/verify');
    expect(verifyPage.headers.get('content-security-policy')).toContain("default-src 'none'");
  });
});
