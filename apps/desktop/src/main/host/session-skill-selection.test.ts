/**
 * 会话级技能选择：create 落库、rename 更新、load 回填、重启后仍在。
 * 作者：Sam（@sam）
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentStateStore } from './agent-state-store.js';
import { createSessionHost } from './session-host.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'skill-select-'));
  roots.push(root);
  return root;
}

describe('会话级 skill 选择', () => {
  it('session.create 落库 skillPackageIds，session.load 原样回填', async () => {
    const root = await makeRoot();
    const host = createSessionHost({ store: createAgentStateStore(root) });
    const signal = new AbortController().signal;
    const created = await host.create(
      { traceId: 't-create', skillPackageIds: ['pc.skill.json', 'pc.skill.zh'] },
      signal,
    );
    const loaded = await host.load({ taskId: created.sessionId, traceId: 't-load' }, signal);
    expect(loaded.skillPackageIds).toEqual(['pc.skill.json', 'pc.skill.zh']);
  });

  it('会话未显式选择时不回填字段（继续沿用用户级默认）', async () => {
    const root = await makeRoot();
    const host = createSessionHost({ store: createAgentStateStore(root) });
    const signal = new AbortController().signal;
    const created = await host.create({ traceId: 't-create' }, signal);
    const loaded = await host.load({ taskId: created.sessionId, traceId: 't-load' }, signal);
    expect(loaded.skillPackageIds).toBeUndefined();
  });

  it('session.rename 携带 skillPackageIds 时更新选择；缺省时保留原值', async () => {
    const root = await makeRoot();
    const host = createSessionHost({ store: createAgentStateStore(root) });
    const signal = new AbortController().signal;
    const created = await host.create(
      { traceId: 't-create', skillPackageIds: ['pc.skill.a'] },
      signal,
    );
    await host.rename(
      {
        sessionId: created.sessionId,
        name: '改名会话',
        skillPackageIds: ['pc.skill.b', 'pc.skill.c'],
        traceId: 't-rename',
      },
      signal,
    );
    const first = await host.load({ taskId: created.sessionId, traceId: 't-load-1' }, signal);
    expect(first.skillPackageIds).toEqual(['pc.skill.b', 'pc.skill.c']);
    expect(first.title).toBe('新会话');

    await host.rename(
      { sessionId: created.sessionId, name: '仅改名', traceId: 't-rename-2' },
      signal,
    );
    const second = await host.load({ taskId: created.sessionId, traceId: 't-load-2' }, signal);
    expect(second.skillPackageIds).toEqual(['pc.skill.b', 'pc.skill.c']);
  });

  it('进程重启（新存储实例）后选择仍在', async () => {
    const root = await makeRoot();
    const signal = new AbortController().signal;
    const before = createSessionHost({ store: createAgentStateStore(root) });
    const created = await before.create(
      { traceId: 't-create', skillPackageIds: ['pc.skill.persist'] },
      signal,
    );

    // 模拟重启：丢掉旧实例，从同一目录重新装配
    const after = createSessionHost({ store: createAgentStateStore(root) });
    const loaded = await after.load({ taskId: created.sessionId, traceId: 't-load' }, signal);
    expect(loaded.skillPackageIds).toEqual(['pc.skill.persist']);
  });
});
