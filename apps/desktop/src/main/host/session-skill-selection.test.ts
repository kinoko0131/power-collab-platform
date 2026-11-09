/**
 * 会话级技能选择：create 落库、update 更新、load 回填、重启后仍在；
 * 并锁定通道语义：rename 不得夹带技能、update 不得改名。
 * 作者：Sam（@sam）
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { sessionRename, sessionUpdate } from '@aster/contracts';
import { createIpcHandlers, type IpcChannelHandler } from '../ipc/handlers.js';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import { createAgentStateStore } from './agent-state-store.js';
import { createSessionHost, type SessionPort } from './session-host.js';

const roots: string[] = [];
/** handler 层会按契约校验 traceId，必须是合法 ULID */
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'skill-select-'));
  roots.push(root);
  return root;
}

/** 构造只读依赖的 handlers，并按通道名取出处理器 */
function createHandlerGetter(sessions: SessionPort): (name: string) => IpcChannelHandler {
  const agent = {
    snapshot: () => ({ state: 'ready', restarts: 0, lastHeartbeatAt: 1, pid: 1 }),
    request: async () => ({ pong: true, seq: 1, agentPid: 1, echo: TRACE_ID }),
  } as unknown as AgentSupervisor;
  const handlers = createIpcHandlers({
    version: '0.1.0',
    buildId: 'test',
    startedAt: 0,
    agent,
    sessions,
  });
  return (name: string) => {
    const handler = handlers.get(name);
    if (handler === undefined) throw new Error(`缺少处理器：${name}`);
    return handler;
  };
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

  it('session.update 写入选择并落库，session.load 回填且改名不受影响', async () => {
    const root = await makeRoot();
    const store = createAgentStateStore(root);
    const host = createSessionHost({ store });
    const signal = new AbortController().signal;
    const created = await host.create(
      { traceId: 't-create', skillPackageIds: ['pc.skill.a'] },
      signal,
    );
    await host.update(
      {
        sessionId: created.sessionId,
        skillPackageIds: ['pc.skill.b', 'pc.skill.c'],
        traceId: 't-update',
      },
      signal,
    );
    const loaded = await host.load({ taskId: created.sessionId, traceId: 't-load' }, signal);
    expect(loaded.skillPackageIds).toEqual(['pc.skill.b', 'pc.skill.c']);

    // 改名仍只走 rename，且不触碰技能选择
    await host.rename(
      { sessionId: created.sessionId, name: '仅改名', traceId: 't-rename' },
      signal,
    );
    const renamed = await host.load({ taskId: created.sessionId, traceId: 't-load-2' }, signal);
    expect(renamed.skillPackageIds).toEqual(['pc.skill.b', 'pc.skill.c']);
    // 会话索引里的名字已更新；任务视图标题不随改名变化（保持原语义）
    const record = (await store.readSessions()).find((item) => item.id === created.sessionId);
    expect(record?.name).toBe('仅改名');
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

describe('通道语义隔离', () => {
  it('session.rename 夹带 skillPackageIds 被拒、不调用端口，session.load 结果不变', async () => {
    const root = await makeRoot();
    const store = createAgentStateStore(root);
    const host = createSessionHost({ store });
    const signal = new AbortController().signal;
    const created = await host.create(
      { traceId: 't-create', skillPackageIds: ['pc.skill.keep'] },
      signal,
    );

    const calls: string[] = [];
    const sessions: SessionPort = {
      ...host,
      rename: async (input, innerSignal) => {
        calls.push('rename');
        return host.rename(input, innerSignal);
      },
    };
    const handler = createHandlerGetter(sessions)(sessionRename.name);

    await expect(
      handler(
        {
          traceId: TRACE_ID,
          sessionId: created.sessionId,
          name: '偷偷改名',
          skillPackageIds: ['pc.skill.evil'],
        },
        { traceId: TRACE_ID, signal },
      ),
    ).rejects.toBeInstanceOf(ZodError);
    expect(calls).toEqual([]);

    // 落库未变：名字与技能都保持原值
    const record = (await store.readSessions()).find((item) => item.id === created.sessionId);
    expect(record?.name).toBe('新会话');
    expect(record?.skillPackageIds).toEqual(['pc.skill.keep']);
    const loaded = await host.load({ taskId: created.sessionId, traceId: 't-load' }, signal);
    expect(loaded.skillPackageIds).toEqual(['pc.skill.keep']);
    expect(loaded.title).toBe('新会话');
  });

  it('session.update 只传 name 被拒（不是改名通道）、不调用端口，库与 session.load 不变', async () => {
    const root = await makeRoot();
    const store = createAgentStateStore(root);
    const host = createSessionHost({ store });
    const signal = new AbortController().signal;
    const created = await host.create(
      { traceId: 't-create', skillPackageIds: ['pc.skill.keep'] },
      signal,
    );

    const calls: string[] = [];
    const sessions: SessionPort = {
      ...host,
      update: async (input, innerSignal) => {
        calls.push('update');
        return host.update(input, innerSignal);
      },
    };
    const handler = createHandlerGetter(sessions)(sessionUpdate.name);

    await expect(
      handler(
        { traceId: TRACE_ID, sessionId: created.sessionId, name: '新名字' },
        { traceId: TRACE_ID, signal },
      ),
    ).rejects.toBeInstanceOf(ZodError);
    expect(calls).toEqual([]);

    const record = (await store.readSessions()).find((item) => item.id === created.sessionId);
    expect(record?.name).toBe('新会话');
    expect(record?.skillPackageIds).toEqual(['pc.skill.keep']);
    const loaded = await host.load({ taskId: created.sessionId, traceId: 't-load' }, signal);
    expect(loaded.skillPackageIds).toEqual(['pc.skill.keep']);
    expect(loaded.title).toBe('新会话');
  });
});
