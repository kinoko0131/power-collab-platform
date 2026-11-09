/**
 * 验收方自建对抗用例：traceId 覆盖（PR #8 r2）。
 * 目的：证明 preload 对全部 16 条通道都以生成值覆盖渲染进程传入的伪造 traceId，
 * 并用变异版（{ traceId, ...input }）证明该断言具备反向检出能力。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, createAppError } from '@aster/contracts';
import { createPreloadApi, type PreloadInvoke } from '../api';
import { createPreloadApi as createMutatedApi } from './api.mutated';

/** 必须是 schema 合法的 26 位 ULID，否则伪造值会被 schema 直接拒绝，覆盖测试就失去意义 */
const ATTACKER = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
/** Crockford Base32，26 位：不含 I/L/O/U */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const WS = '0123456789abcdef0123456789abcdef';

/** 12 条带入参通道的合法 payload（均不含 traceId，由用例注入伪造值） */
const PAYLOAD_OPEN = { path: '/tmp/demo' };
const PAYLOAD_CREATE = { parentPath: '/tmp', name: 'demo' };
const PAYLOAD_LIST = {};
const PAYLOAD_REMOVE = { path: '/tmp/demo' };
const PAYLOAD_TRUST = { workspaceId: WS, trust: 'trusted' as const };
const PAYLOAD_READDIR = { workspaceId: WS, path: 'src' };
const PAYLOAD_READFILE = { workspaceId: WS, path: 'src/a.ts' };
const PAYLOAD_SAVE = { workspaceId: WS, path: 'src/a.ts', content: 'x' };
const PAYLOAD_WATCH = { workspaceId: WS, paths: ['src'] };
const PAYLOAD_UNWATCH = { subscriptionId: 'sub_1' };
const PAYLOAD_SETTINGS_SAVE = {
  input: {
    endpointId: 'ep',
    label: 'L',
    provider: 'deepseek' as const,
    baseUrl: 'https://api.example.com',
    model: 'm',
    contextWindowLimit: 1024,
    enabled: true,
  },
};
const PAYLOAD_CHAT = {
  request: {
    requestId: 'r1',
    endpointId: 'ep',
    model: 'm',
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
    maxOutputTokens: 8,
    stream: false,
    metadata: { traceId: '01ARZ3NDEKTSV4RRFFQ69G5FAW', sessionId: 's1', purpose: 'chat' as const },
  },
};

type AnyApi = ReturnType<typeof createPreloadApi> & Record<string, any>;

/** 每条用例：[通道名, 取 payload, 调用表达式] */
const CALLS: Array<[string, unknown, (a: AnyApi) => Promise<unknown>]> = [
  ['aster.v1.app.getVersion', null, (a) => a.app.getVersion()],
  ['aster.v1.app.health', null, (a) => a.app.health()],
  ['aster.v1.agent.ping', null, (a) => a.agent.ping({ taskId: 'health' })],
  ['aster.v1.workspace.open', PAYLOAD_OPEN, (a) => a.workspace.open({ ...PAYLOAD_OPEN, traceId: ATTACKER } as any)],
  ['aster.v1.workspace.create', PAYLOAD_CREATE, (a) => a.workspace.create({ ...PAYLOAD_CREATE, traceId: ATTACKER } as any)],
  ['aster.v1.workspace.listRecent', PAYLOAD_LIST, (a) => a.workspace.listRecent({ traceId: ATTACKER } as any)],
  ['aster.v1.workspace.removeRecent', PAYLOAD_REMOVE, (a) => a.workspace.removeRecent({ ...PAYLOAD_REMOVE, traceId: ATTACKER } as any)],
  ['aster.v1.workspace.setTrust', PAYLOAD_TRUST, (a) => a.workspace.setTrust({ ...PAYLOAD_TRUST, traceId: ATTACKER } as any)],
  ['aster.v1.fs.readDir', PAYLOAD_READDIR, (a) => a.fs.readDir({ ...PAYLOAD_READDIR, traceId: ATTACKER } as any)],
  ['aster.v1.fs.readFile', PAYLOAD_READFILE, (a) => a.fs.readFile({ ...PAYLOAD_READFILE, traceId: ATTACKER } as any)],
  ['aster.v1.fs.save', PAYLOAD_SAVE, (a) => a.fs.save({ ...PAYLOAD_SAVE, traceId: ATTACKER } as any)],
  ['aster.v1.fs.watch', PAYLOAD_WATCH, (a) => a.fs.watch({ ...PAYLOAD_WATCH, traceId: ATTACKER } as any)],
  ['aster.v1.fs.unwatch', PAYLOAD_UNWATCH, (a) => a.fs.unwatch({ ...PAYLOAD_UNWATCH, traceId: ATTACKER } as any)],
  ['aster.v1.settings.get', null, (a) => a.settings.get()],
  ['aster.v1.settings.save', PAYLOAD_SETTINGS_SAVE, (a) => a.settings.save({ ...PAYLOAD_SETTINGS_SAVE, traceId: ATTACKER } as any)],
  ['aster.v1.model.chat', PAYLOAD_CHAT, (a) => a.model.chat({ ...PAYLOAD_CHAT, traceId: ATTACKER } as any)],
];

const CHANNEL_BY_NAME = new Map<string, (typeof IPC_CHANNELS)[number]>(
  Array.from(IPC_CHANNELS as readonly (typeof IPC_CHANNELS)[number][]).map((c) => [c.name, c]),
);

async function run(factory: typeof createPreloadApi) {
  const captured: Array<{ name: string; request: any }> = [];
  const invoke: PreloadInvoke = async (name, request) => {
    captured.push({ name, request });
    throw createAppError('ASTER-INTERNAL', 'fixed');
  };
  const api = factory(invoke) as AnyApi;
  for (const [, , call] of CALLS) await call(api);
  return captured;
}

describe('traceId 覆盖（16/16 通道）', () => {
  it('16 条通道 traceId 均为 preload 生成值（≠ attacker）且为合法 ULID', async () => {
    const captured = await run(createPreloadApi);
    expect(captured).toHaveLength(16);
    expect(captured.map((c) => c.name).sort()).toEqual(
      Array.from(CHANNEL_BY_NAME.keys()).sort(),
    );
    for (const { name, request } of captured) {
      expect(ULID.test(request.traceId), `${name} traceId=${request.traceId}`).toBe(true);
      expect(request.traceId, `${name} 不得等于伪造值`).not.toBe(ATTACKER);
    }
  });

  it('12 条带入参通道：伪造 traceId 的入参本身 schema 合法（证明覆盖是必要修复）', () => {
    for (const [name, payload] of CALLS) {
      if (payload === null) continue;
      const channel = CHANNEL_BY_NAME.get(name)!;
      expect(
        channel.request.safeParse({ ...(payload as object), traceId: ATTACKER }).success,
        `${name} 伪造入参应能通过 schema`,
      ).toBe(true);
    }
  });

  it('变异测试：顺序改回 { traceId, ...input } 后必须检出泄漏', async () => {
    const captured = await run(createMutatedApi);
    const leaked = captured.filter((c) => c.request.traceId === ATTACKER).map((c) => c.name);
    // 12 条带入参通道应全部被覆盖为伪造值——证明上面的断言具备反向检出能力
    expect(leaked.sort()).toEqual(
      CALLS.filter(([, p]) => p !== null).map(([n]) => n).sort(),
    );
  });
});
