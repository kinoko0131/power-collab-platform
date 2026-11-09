/**
 * 组织同步骨架：全量/增量、落库、游标保留与循环检测。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolveIdentityDependency } from './dependency-registry.js';
import { createOrgSyncService } from './org-sync.js';
import { createJsonOrgStore } from './org-store.js';
import type { DingTalkAdapter } from './oidc-adapter.js';
import type { Clock, Member, MemberPage } from './types.js';

const clock: Clock = { now: (): number => 1_700_000_000_000, sleep: async () => Promise.resolve() };

async function makeHarness(faultIds: readonly string[] = []): Promise<{
  readonly sync: ReturnType<typeof createOrgSyncService>;
  readonly dependency: Awaited<ReturnType<typeof resolveIdentityDependency>>;
  readonly dir: string;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-org-'));
  const dependency = await resolveIdentityDependency({
    isPackaged: false,
    mode: 'mock',
    env: { ASTER_ENV: 'development' },
    clock,
    ...(faultIds.length === 0 ? {} : { faultIds }),
  });
  const sync = createOrgSyncService({
    store: createJsonOrgStore({ dir }),
    clock,
  });
  return { sync, dependency, dir };
}

function member(userId: string): Member {
  return {
    userId,
    displayName: userId,
    title: '',
    deptIds: [1],
    status: 'active',
    modifiedAt: 1_700_000_000_000,
  };
}

describe('全量同步', () => {
  it('部门树与成员落库，路径按父子关系拼接', async () => {
    const harness = await makeHarness();
    const snapshot = await harness.sync.fullSync({
      adapter: harness.dependency.adapter,
      corpAccessToken: 'corp',
      orgId: 'synthetic-org-100',
      orgName: '合成测试组织',
      rootDeptId: 1,
      maxDepth: 8,
      now: clock.now(),
    });
    expect(snapshot.departments.map((item) => item.deptId)).toEqual([1, 2, 3, 4]);
    expect(snapshot.departments.find((item) => item.deptId === 4)?.path).toBe(
      '合成测试组织/研发中心/平台组',
    );
    expect(snapshot.members).toHaveLength(4);
    expect(snapshot.members.find((item) => item.userId === 'mock-user-1001')?.deptIds).toEqual([2]);
    expect(await harness.sync.snapshot()).toMatchObject({ orgId: 'synthetic-org-100' });
    expect(
      (await readFile(path.join(harness.dir, 'org-snapshot.json'), 'utf8')).length,
    ).toBeGreaterThan(10);
  });

  it('同步权限不足 → ORG-3004，旧快照不被覆盖', async () => {
    const harness = await makeHarness(['org-permission']);
    await expect(
      harness.sync.fullSync({
        adapter: harness.dependency.adapter,
        corpAccessToken: 'corp',
        orgId: 'o',
        orgName: 'O',
        rootDeptId: 1,
        maxDepth: 8,
        now: clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'ORG-3004' });
    expect(await harness.sync.snapshot()).toBeNull();
  });

  it('部门重复/自引用与层级超限 → ORG-3003', async () => {
    const dependency = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'mock',
      env: { ASTER_ENV: 'development' },
      clock,
    });
    const duplicated = {
      ...dependency.adapter,
      listDepartments: async () => [
        { deptId: 2, name: 'A', parentId: 1, order: 0 },
        { deptId: 2, name: 'A2', parentId: 1, order: 1 },
      ],
    } as DingTalkAdapter;
    const harness = await makeHarness();
    await expect(
      harness.sync.fullSync({
        adapter: duplicated,
        corpAccessToken: 'c',
        orgId: 'o',
        orgName: 'O',
        rootDeptId: 1,
        maxDepth: 8,
        now: clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'ORG-3003' });

    const selfParent = {
      ...dependency.adapter,
      listDepartments: async () => [{ deptId: 2, name: 'A', parentId: 2, order: 0 }],
    } as DingTalkAdapter;
    await expect(
      harness.sync.fullSync({
        adapter: selfParent,
        corpAccessToken: 'c',
        orgId: 'o',
        orgName: 'O',
        rootDeptId: 1,
        maxDepth: 8,
        now: clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'ORG-3003' });

    const deep = {
      ...dependency.adapter,
      listDepartments: async () => [{ deptId: 2, name: 'A', parentId: 1, order: 0 }],
    } as DingTalkAdapter;
    await expect(
      harness.sync.fullSync({
        adapter: deep,
        corpAccessToken: 'c',
        orgId: 'o',
        orgName: 'O',
        rootDeptId: 1,
        maxDepth: 1,
        now: clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'ORG-3003' });
  });

  it('成员分页按 cursor 推进并去重', async () => {
    const dependency = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'mock',
      env: { ASTER_ENV: 'development' },
      clock,
    });
    let calls = 0;
    const paged = {
      ...dependency.adapter,
      listDepartments: async () => [],
      listMembers: async (_token: string, _deptId: number, cursor: number): Promise<MemberPage> => {
        calls += 1;
        if (cursor === 0) return { members: [member('u-1')], hasMore: true, nextCursor: 2 };
        return { members: [member('u-1'), member('u-2')], hasMore: false, nextCursor: 0 };
      },
    } as DingTalkAdapter;
    const harness = await makeHarness();
    const snapshot = await harness.sync.fullSync({
      adapter: paged,
      corpAccessToken: 'c',
      orgId: 'o',
      orgName: 'O',
      rootDeptId: 1,
      maxDepth: 8,
      now: clock.now(),
    });
    expect(calls).toBe(2);
    expect(snapshot.members.map((item) => item.userId)).toEqual(['u-1', 'u-2']);
  });
});

describe('增量同步', () => {
  it('无快照/无游标 → ORG-3002', async () => {
    const harness = await makeHarness();
    await expect(
      harness.sync.incrementalSync({
        adapter: harness.dependency.adapter,
        corpAccessToken: 'c',
        orgId: 'o',
        orgName: 'O',
        rootDeptId: 1,
        now: clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'ORG-3002' });
  });

  it('游标缺失 → ORG-3001，且旧游标保留', async () => {
    // 先无故障全量落库，再注入故障跑增量，避免故障影响前置步骤
    const harness = await makeHarness();
    await harness.sync.fullSync({
      adapter: harness.dependency.adapter,
      corpAccessToken: 'c',
      orgId: 'o',
      orgName: 'O',
      rootDeptId: 1,
      maxDepth: 8,
      now: clock.now(),
    });
    const before = await harness.sync.snapshot();
    if (before === null) throw new Error('missing snapshot');
    const seeded = { ...before, cursor: 7 };
    const store = createJsonOrgStore({ dir: harness.dir });
    await store.save(seeded);
    const faulted = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'mock',
      env: { ASTER_ENV: 'development' },
      clock,
      faultIds: ['cursor-missing'],
    });
    await expect(
      harness.sync.incrementalSync({
        adapter: faulted.adapter,
        corpAccessToken: 'c',
        orgId: 'o',
        orgName: 'O',
        rootDeptId: 1,
        now: clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'ORG-3001' });
    expect((await harness.sync.snapshot())?.cursor).toBe(7);
  });

  it('增量成功合并成员并推进/清空游标', async () => {
    const harness = await makeHarness();
    await harness.sync.fullSync({
      adapter: harness.dependency.adapter,
      corpAccessToken: 'c',
      orgId: 'o',
      orgName: 'O',
      rootDeptId: 1,
      maxDepth: 8,
      now: clock.now(),
    });
    const before = await harness.sync.snapshot();
    if (before === null) throw new Error('missing snapshot');
    await createJsonOrgStore({ dir: harness.dir }).save({ ...before, cursor: 5 });
    const snapshot = await harness.sync.incrementalSync({
      adapter: harness.dependency.adapter,
      corpAccessToken: 'c',
      orgId: 'o',
      orgName: 'O',
      rootDeptId: 1,
      now: clock.now() + 1000,
    });
    expect(snapshot.cursor).toBeNull();
    expect(snapshot.members).toHaveLength(4);
    expect(snapshot.orgVersion).toContain('4');
  });
});

describe('OrgStore', () => {
  it('损坏文件按空快照处理，写入后可读回', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-orgstore-'));
    await writeFile(path.join(dir, 'org-snapshot.json'), '{bad');
    const store = createJsonOrgStore({ dir });
    expect(await store.load()).toBeNull();
    await store.save({
      orgId: 'o',
      orgName: 'O',
      orgVersion: 'v1',
      syncedAt: 1,
      stale: false,
      cursor: null,
      licenses: [],
      departments: [],
      members: [],
    });
    expect(await store.load()).toMatchObject({ orgVersion: 'v1' });
    expect((await readFile(path.join(dir, 'org-snapshot.json'), 'utf8')).length).toBeGreaterThan(
      10,
    );
  });
});
