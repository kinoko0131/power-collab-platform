/**
 * 自动化主进程链路验收（假时钟 + 假模型端点，不 sleep）。
 *
 * 覆盖 AC-52-01/02/04/05/06/07/08/09/10/11/12/13/14：
 * - 到点 tick 调 model.chat，账本一条 succeeded，列表 lastRun 同步；
 * - 停用后到点不触发；同 dueAt 重复 tick 不重复记账；
 * - 错过窗口只记一条 skipped(missed)，missedCount 按 due 次数计；
 * - 许可闸三态（未登录 / deny / mock 例外）与时钟回拨护栏；
 * - 崩溃对账、模型失败信封、单并发 BUSY、删除级联清理。
 *
 * 作者：Sam（@sam）
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isAppError, type AutomationDraft, type ModelChatResult } from '@aster/contracts';
import {
  createAutomationHost,
  type AutomationHost,
  type AutomationHostDeps,
} from './automation-host.js';

const MINUTE = 60_000;
const T0 = Date.parse('2026-03-04T01:00:00.000Z');
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

const DRAFT: AutomationDraft = {
  name: '每日摘要',
  prompt: '汇总今天的工作进展。',
  trigger: { kind: 'interval', everyMinutes: 60 },
  enabled: true,
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function okResult(text = '今天的进展：接口联调完成。'): ModelChatResult {
  return {
    text,
    finishReason: 'stop',
    usage: { promptTokens: 12, completionTokens: 8 },
    modelId: 'fake-endpoint',
  };
}

interface Harness {
  readonly host: AutomationHost;
  readonly clock: { value: number };
  readonly dir: string;
  readonly signal: AbortSignal;
  readonly calls: Array<{ messages: unknown }>;
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness(
  options: {
    gate?: Partial<AutomationHostDeps['gate']>;
    model?: AutomationHostDeps['model'];
    dir?: string;
  } = {},
): Harness {
  const dir = options.dir ?? mkdtempSync(path.join(os.tmpdir(), 'automation-host-'));
  if (options.dir === undefined) dirs.push(dir);
  const clock = { value: T0 };
  const calls: Array<{ messages: unknown }> = [];
  const model: AutomationHostDeps['model'] = options.model ?? {
    chat: async (request) => {
      calls.push({ messages: request.messages });
      return okResult();
    },
  };
  const host = createAutomationHost({
    dir,
    model,
    gate: {
      me: options.gate?.me ?? (async () => ({ authenticated: true, mode: 'real' as const })),
      account:
        options.gate?.account ??
        (async () => ({
          licenses: [
            { resourceType: 'feature', resourceId: 'automation', effect: 'allow' as const },
          ],
        })),
    },
    now: () => clock.value,
  });
  return { host, clock, dir, signal: new AbortController().signal, calls };
}

async function create(h: Harness, draft: Partial<AutomationDraft> = {}): Promise<string> {
  const result = await h.host.ports.apply(
    { op: 'create', traceId: TRACE_ID, draft: { ...DRAFT, ...draft } },
    h.signal,
  );
  return result.automation?.id ?? '';
}

async function runsOf(h: Harness, id: string) {
  return (await h.host.ports.runs({ traceId: TRACE_ID, automationId: id }, h.signal)).runs;
}

describe('automation host: 到点触发与账本', () => {
  it('AC-52-01/02/05: 到点调 model.chat，账本 success，列表显示上次运行', async () => {
    const h = harness();
    const id = await create(h);
    expect(id).toMatch(/^aut_/);

    const due = T0 + 60 * MINUTE;
    h.clock.value = due;
    await h.host.scheduler.tick(h.clock.value);

    expect(h.calls).toHaveLength(1);
    const [run] = await runsOf(h, id);
    expect(run?.status).toBe('succeeded');
    expect(run?.text).toContain('接口联调完成');
    expect(run?.modelId).toBe('fake-endpoint');
    expect(run?.truncated).toBe(false);
    expect(run?.runKey).toBe(`${id}:${iso(due)}`);

    const list = await h.host.ports.list({ traceId: TRACE_ID }, h.signal);
    expect(list.automations[0]?.lastRun?.status).toBe('succeeded');
    expect(list.automations[0]?.lastRun?.at).toBe(iso(due));
    // 闸门三：先推进 nextDueAt，再写 running（nextDueAt 已越过本次 due）
    expect(list.automations[0]?.nextDueAt).toBe(iso(due + 60 * MINUTE));

    // AC-52-05：新实例读同一目录，定义与 lastRun 仍在
    const reopened = harness({ dir: h.dir });
    const again = await reopened.host.ports.list({ traceId: TRACE_ID }, reopened.signal);
    expect(again.automations[0]?.id).toBe(id);
    expect(again.automations[0]?.name).toBe(DRAFT.name);
    expect(again.automations[0]?.lastRun?.status).toBe('succeeded');
  });

  it('AC-52-04: 停用后连续 tick 不再触发', async () => {
    const h = harness();
    const id = await create(h, { trigger: { kind: 'interval', everyMinutes: 5 } });

    h.clock.value = T0 + 5 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);
    expect(await runsOf(h, id)).toHaveLength(1);

    await h.host.ports.apply(
      {
        op: 'update',
        traceId: TRACE_ID,
        id,
        draft: { ...DRAFT, trigger: { kind: 'interval', everyMinutes: 5 }, enabled: false },
      },
      h.signal,
    );

    for (let step = 1; step <= 3; step += 1) {
      h.clock.value = T0 + (5 + step * 5) * MINUTE;
      await h.host.scheduler.tick(h.clock.value);
    }
    expect(await runsOf(h, id)).toHaveLength(1);
  });

  it('AC-52-06: 同 dueAt 重复 tick 不重复记账（runKey 去重）', async () => {
    const h = harness();
    const id = await create(h, { trigger: { kind: 'interval', everyMinutes: 5 } });
    const due = T0 + 5 * MINUTE;
    h.clock.value = due;

    await h.host.scheduler.tick(due);
    await h.host.scheduler.tick(due);
    expect(await runsOf(h, id)).toHaveLength(1);

    // 模拟崩溃后 nextDueAt 回退到同一 due：runKey 去重必须拦住第二条
    const loaded = await h.host.store.load();
    const target = loaded.state.automations.find((item) => item.id === id);
    expect(target).toBeDefined();
    if (target !== undefined) target.nextDueAt = iso(due);
    await h.host.store.save(loaded.state);

    await h.host.scheduler.tick(due);
    expect(await runsOf(h, id)).toHaveLength(1);
    expect(h.calls).toHaveLength(1);
  });

  it('AC-52-07: 错过窗口只记一条 skipped，missedCount=12（60 分钟 / 5 分钟）', async () => {
    const h = harness();
    const id = await create(h, { trigger: { kind: 'interval', everyMinutes: 5 } });

    await h.host.scheduler.tick(T0);
    h.clock.value = T0 + 60 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);

    const runs = await runsOf(h, id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('skipped');
    expect(runs[0]?.skipReason).toBe('missed');
    expect(runs[0]?.missedCount).toBe(12);
    expect(h.calls).toHaveLength(0);

    // 下一轮同一时刻不再补记
    await h.host.scheduler.tick(h.clock.value);
    expect(await runsOf(h, id)).toHaveLength(1);
  });

  it('AC-52-07 变体：错过 2 次只记 1 条 skipped(missedCount=2)', async () => {
    const h = harness();
    const id = await create(h, { trigger: { kind: 'interval', everyMinutes: 5 } });
    await h.host.scheduler.tick(T0);

    // due=T0+5，now=T0+14：覆盖 T0+5 / T0+10 两次，未到 T0+15
    h.clock.value = T0 + 14 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);

    const runs = await runsOf(h, id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('skipped');
    expect(runs[0]?.missedCount).toBe(2);
    expect(h.calls).toHaveLength(0);
  });

  it('闸门四：时钟回拨 3 分钟不触发，只重算 nextDueAt', async () => {
    const h = harness();
    const id = await create(h);
    await h.host.scheduler.tick(T0);

    h.clock.value = T0 - 3 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);

    const runs = await runsOf(h, id);
    expect(runs).toHaveLength(0);
    const list = await h.host.ports.list({ traceId: TRACE_ID }, h.signal);
    expect(list.automations[0]?.nextDueAt).toBe(iso(T0 - 3 * MINUTE + 60 * MINUTE));

    // 回拨重算后，新 due 到点仍能正常触发
    h.clock.value = T0 + 57 * MINUTE + 1;
    await h.host.scheduler.tick(h.clock.value);
    expect((await runsOf(h, id))[0]?.status).toBe('succeeded');
  });
});

describe('automation host: 许可闸与异常路径', () => {
  it('AC-52-08: 未登录记 skipped(unauthenticated)，定义仍启用', async () => {
    const h = harness({
      gate: { me: async () => ({ authenticated: false, mode: 'mock' as const }) },
    });
    const id = await create(h);
    h.clock.value = T0 + 60 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);

    const [run] = await runsOf(h, id);
    expect(run?.status).toBe('skipped');
    expect(run?.skipReason).toBe('unauthenticated');
    const list = await h.host.ports.list({ traceId: TRACE_ID }, h.signal);
    expect(list.automations[0]?.enabled).toBe(true);
    expect(list.gate.reason).toBe('unauthenticated');
  });

  it('AC-52-09: 许可 deny 时定时记 skipped(license)，手动抛 DENIED', async () => {
    const h = harness({
      gate: {
        account: async () => ({
          licenses: [
            { resourceType: 'feature', resourceId: 'automation', effect: 'deny' as const },
          ],
        }),
      },
    });
    const id = await create(h);
    h.clock.value = T0 + 60 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);

    const [run] = await runsOf(h, id);
    expect(run?.status).toBe('skipped');
    expect(run?.skipReason).toBe('license');

    const error = await h.host.ports
      .run({ traceId: TRACE_ID, automationId: id }, h.signal)
      .catch((reason: unknown) => reason);
    expect(isAppError(error)).toBe(true);
    expect((error as { code?: string }).code).toBe('ASTER-AUTOMATION-DENIED');
  });

  it('AC-52-10: mock 模式下后台未配置属开发例外，正常产生 succeeded', async () => {
    const h = harness({
      gate: {
        me: async () => ({ authenticated: true, mode: 'mock' as const }),
        account: async () => {
          throw Object.assign(new Error('account unconfigured'), {
            code: 'ASTER-ACCOUNT-UNCONFIGURED',
          });
        },
      },
    });
    const id = await create(h);
    h.clock.value = T0 + 60 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);

    expect((await runsOf(h, id))[0]?.status).toBe('succeeded');
  });

  it('AC-52-11: 启动对账把残留 running 标为 interrupted，不重跑', async () => {
    const h = harness();
    const id = await create(h, { trigger: { kind: 'manual' } });
    const started = T0 - 10 * MINUTE;
    await h.host.store.appendRun(id, {
      id: 'run_stale',
      automationId: id,
      runKey: `${id}:stale`,
      trigger: 'manual',
      scheduledAt: iso(started),
      startedAt: iso(started),
      finishedAt: null,
      status: 'running',
      skipReason: null,
      missedCount: null,
      errorCode: null,
      text: null,
      truncated: false,
      modelId: null,
    });

    await h.host.scheduler.start();
    h.host.scheduler.stop();

    const runs = await runsOf(h, id);
    expect(runs[0]?.status).toBe('interrupted');
    expect(runs[0]?.finishedAt).not.toBeNull();
    expect(runs.filter((run) => run.status === 'succeeded')).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
  });

  it('AC-52-12: 模型缺密钥记 failed + errorCode，IPC 仍返回成功信封', async () => {
    const h = harness({
      model: {
        chat: async () => {
          throw Object.assign(new Error('secret missing'), { code: 'ASTER-SECRET-UNAVAILABLE' });
        },
      },
    });
    const id = await create(h, { trigger: { kind: 'manual' } });

    const result = await h.host.ports.run({ traceId: TRACE_ID, automationId: id }, h.signal);
    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('ASTER-SECRET-UNAVAILABLE');
    expect(result.run.text).toBeNull();
  });

  it('AC-52-13: 单并发，第二个手动运行抛 BUSY', async () => {
    // 用对象持有回调，避免 TS 把闭包内的赋值窄化为 null
    const latch: { started: (() => void) | null; release: (() => void) | null } = {
      started: null,
      release: null,
    };
    const started = new Promise<void>((resolve) => {
      latch.started = resolve;
    });
    const h = harness({
      model: {
        chat: async () => {
          latch.started?.();
          await new Promise<void>((resolve) => {
            latch.release = resolve;
          });
          return okResult();
        },
      },
    });
    const id = await create(h, { trigger: { kind: 'manual' } });

    const first = h.host.ports.run({ traceId: TRACE_ID, automationId: id }, h.signal);
    await started;
    const error = await h.host.ports
      .run({ traceId: TRACE_ID, automationId: id }, h.signal)
      .catch((reason: unknown) => reason);
    expect(isAppError(error)).toBe(true);
    expect((error as { code?: string }).code).toBe('ASTER-AUTOMATION-BUSY');

    latch.release?.();
    const done = await first;
    expect(done.run.status).toBe('succeeded');
  });

  it('AC-52-14: 删除定义同时清理运行历史', async () => {
    const h = harness();
    const id = await create(h);
    h.clock.value = T0 + 60 * MINUTE;
    await h.host.scheduler.tick(h.clock.value);
    expect(await runsOf(h, id)).toHaveLength(1);

    await h.host.ports.apply({ op: 'remove', traceId: TRACE_ID, id }, h.signal);

    expect(existsSync(path.join(h.dir, 'runs', `${id}.json`))).toBe(false);
    const error = await h.host.ports
      .runs({ traceId: TRACE_ID, automationId: id }, h.signal)
      .catch((reason: unknown) => reason);
    expect(isAppError(error)).toBe(true);
    expect((error as { code?: string }).code).toBe('ASTER-AUTOMATION-NOT-FOUND');
  });
});
