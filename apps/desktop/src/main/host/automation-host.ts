/**
 * 自动化宿主：IPC 端口（list / apply / run / runs）+ 许可闸 + 单次执行。
 *
 * 执行引擎是 `model.chat`：一条提示词换一段文本，不建会话、不执行工具、不写工作区。
 * 模型调用不传 modelId，走用户当前选中的端点解析路径；缺密钥或端点不可用时
 * 记 `failed` + 明确错误码，IPC 仍返回成功信封（模型失败不是通道失败）。
 *
 * 作者：Sam（@sam）
 */
import {
  createAppError,
  createTraceId,
  isAppError,
  type AutomationDraft,
  type AutomationGate,
  type AutomationLastRun,
  type AutomationRun,
  type AutomationView,
  type ModelChatResult,
  type modelChat,
} from '@aster/contracts';
import type { z } from 'zod';
import {
  createAutomationScheduler,
  computeNextDueAt,
  type AutomationScheduler,
} from './automation-scheduler.js';
import {
  createAutomationStore,
  isValidAutomationId,
  type AutomationState,
  type AutomationStore,
} from './automation-store.js';

type ModelChatRequest = z.infer<typeof modelChat.request>;

/** 单次运行预算：与契约通道 210s 超时留 30s 余量 */
const RUN_BUDGET_MS = 180_000;
/** 落盘正文上限，超出截断并如实标记 truncated */
const MAX_TEXT = 20_000;
/** 许可闸缓存：避免每 30s tick 都打后台 */
const GATE_CACHE_MS = 60_000;

export interface AutomationHostDeps {
  /** userData/automation-state */
  readonly dir: string;
  readonly model: {
    chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult>;
  };
  readonly gate: {
    me(signal: AbortSignal): Promise<{ authenticated: boolean; mode: 'mock' | 'real' }>;
    /** 抛 ASTER-ACCOUNT-UNCONFIGURED 时由宿主判断 dev/mock 例外 */
    account(signal: AbortSignal): Promise<{
      licenses: readonly {
        resourceType: string;
        resourceId: string;
        effect: 'allow' | 'deny';
      }[];
    }>;
  };
  readonly now?: () => number;
  readonly logger?: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
  };
}

export interface AutomationPorts {
  list(
    request: { traceId: string },
    signal: AbortSignal,
  ): Promise<{
    automations: AutomationView[];
    gate: AutomationGate;
    storeDegraded: boolean;
  }>;
  apply(request: unknown, signal: AbortSignal): Promise<{ automation: AutomationView | null }>;
  run(
    request: { traceId: string; automationId: string },
    signal: AbortSignal,
  ): Promise<{ run: AutomationRun }>;
  runs(
    request: { traceId: string; automationId: string; limit?: number | undefined },
    signal: AbortSignal,
  ): Promise<{ runs: AutomationRun[] }>;
}

export interface AutomationHost {
  readonly ports: AutomationPorts;
  readonly scheduler: AutomationScheduler;
  readonly store: AutomationStore;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

const LICENSE_REF = { resourceType: 'feature' as const, resourceId: 'automation' as const };

export function createAutomationHost(deps: AutomationHostDeps): AutomationHost {
  const now = deps.now ?? Date.now;
  const store = createAutomationStore(deps.dir);
  let activeRun: string | null = null;
  let gateCache: { at: number; value: AutomationGate } | null = null;

  const resolveGate = async (signal: AbortSignal): Promise<AutomationGate> => {
    const cached = gateCache;
    if (cached !== null && now() - cached.at < GATE_CACHE_MS) return cached.value;

    const me = await deps.gate.me(signal).catch(() => null);
    if (me === null || !me.authenticated) {
      const value: AutomationGate = { allowed: false, reason: 'unauthenticated' };
      gateCache = { at: now(), value };
      return value;
    }

    let licenses: readonly { resourceType: string; resourceId: string; effect: 'allow' | 'deny' }[];
    try {
      licenses = (await deps.gate.account(signal)).licenses;
    } catch (error) {
      // 后台地址未配置时 mock/dev 例外放行；其余一律 fail-closed 按许可拒绝
      const code = (error as { code?: unknown }).code;
      const value: AutomationGate =
        code === 'ASTER-ACCOUNT-UNCONFIGURED' && me.mode === 'mock'
          ? { allowed: true, reason: null }
          : { allowed: false, reason: 'license' };
      gateCache = { at: now(), value };
      return value;
    }

    const entry = licenses.find(
      (item) => item.resourceType === 'feature' && item.resourceId === 'automation',
    );
    const value: AutomationGate =
      entry !== undefined && entry.effect === 'allow'
        ? { allowed: true, reason: null }
        : { allowed: false, reason: 'license' };
    gateCache = { at: now(), value };
    return value;
  };

  const requireAutomation = async (id: string, traceId: string): Promise<AutomationView> => {
    if (!isValidAutomationId(id)) throw createAppError('ASTER-AUTOMATION-NOT-FOUND', traceId);
    const loaded = await store.load();
    const found = loaded.state.automations.find((item) => item.id === id);
    if (found === undefined) throw createAppError('ASTER-AUTOMATION-NOT-FOUND', traceId);
    return found;
  };

  const writeLastRun = async (automationId: string, run: AutomationRun): Promise<void> => {
    const loaded = await store.load();
    const target = loaded.state.automations.find((item) => item.id === automationId);
    if (target === undefined) return;
    const lastRun: AutomationLastRun = {
      runId: run.id,
      at: run.finishedAt ?? run.startedAt,
      status: run.status,
      errorCode: run.errorCode,
    };
    target.lastRun = lastRun;
    target.updatedAt = iso(now());
    await store.save(loaded.state);
  };

  const finishRun = async (run: AutomationRun): Promise<AutomationRun> => {
    await store.replaceRun(run.automationId, run);
    await writeLastRun(run.automationId, run);
    return run;
  };

  // 单并发闸门：同一时刻只允许一个自动化运行（手动与定时共用）
  const runOnce = async (
    input: {
      automationId: string;
      trigger: 'manual' | 'daily' | 'interval';
      scheduledAtMs: number;
      runKey: string;
    },
    traceId: string,
    signal: AbortSignal,
    manual: boolean,
  ): Promise<AutomationRun> => {
    if (activeRun !== null) {
      throw createAppError('ASTER-AUTOMATION-BUSY', traceId, {
        running: activeRun,
        requested: input.automationId,
      });
    }
    // 先占位再 await：两个并发调用不得同时通过忙检查（AC-52-13）
    activeRun = input.automationId;

    const startedAtMs = now();
    const runBase = {
      id: newId('run'),
      automationId: input.automationId,
      runKey: input.runKey,
      trigger: input.trigger,
      scheduledAt: iso(input.scheduledAtMs),
      startedAt: iso(startedAtMs),
    } as const;

    try {
      // 闸门二：同 runKey 直接返回已有账本，不重复写
      const existing = await store.findRunByKey(input.automationId, input.runKey);
      if (existing !== null) return existing;
      const automation = await requireAutomation(input.automationId, traceId);

      const gate = await resolveGate(signal);
      if (!gate.allowed) {
        // 手动点击必须给出可读原因；定时触发如实记一条 skipped
        if (manual) {
          throw createAppError('ASTER-AUTOMATION-DENIED', traceId, {
            reason: gate.reason ?? 'license',
          });
        }
        // 闸门拒绝时还没写入 running，必须先追加再更新 lastRun（AC-52-08/09）
        const skipped: AutomationRun = {
          ...runBase,
          finishedAt: iso(now()),
          status: 'skipped',
          skipReason: gate.reason === 'unauthenticated' ? 'unauthenticated' : 'license',
          missedCount: null,
          errorCode: null,
          text: null,
          truncated: false,
          modelId: null,
        };
        await store.appendRun(input.automationId, skipped);
        await writeLastRun(input.automationId, skipped);
        return skipped;
      }

      const running: AutomationRun = {
        ...runBase,
        finishedAt: null,
        status: 'running',
        skipReason: null,
        missedCount: null,
        errorCode: null,
        text: null,
        truncated: false,
        modelId: null,
      };
      await store.appendRun(input.automationId, running);

      const budget = AbortSignal.timeout(RUN_BUDGET_MS);
      const combined = AbortSignal.any([budget, signal]);
      try {
        const result = await deps.model.chat(
          {
            traceId,
            messages: [{ role: 'user', content: [{ type: 'text', text: automation.prompt }] }],
          },
          combined,
        );
        const truncated = result.text.length > MAX_TEXT;
        return await finishRun({
          ...running,
          finishedAt: iso(now()),
          status: 'succeeded',
          text: truncated ? result.text.slice(0, MAX_TEXT) : result.text,
          truncated,
          modelId: result.modelId,
        });
      } catch (error) {
        const code = isAppError(error)
          ? error.code
          : ((error as { code?: unknown }).code ?? 'ASTER-MODEL-UNKNOWN');
        return await finishRun({
          ...running,
          finishedAt: iso(now()),
          status: 'failed',
          errorCode: typeof code === 'string' ? code : 'ASTER-MODEL-UNKNOWN',
        });
      }
    } finally {
      activeRun = null;
    }
  };

  const recordMissed = async (input: {
    automationId: string;
    trigger: 'manual' | 'daily' | 'interval';
    scheduledAtMs: number;
    runKey: string;
    missedCount: number;
  }): Promise<AutomationRun | null> => {
    // 同 dueAt 已记过就不再写（与 tick 的去重闸门同源）
    const existing = await store.findRunByKey(input.automationId, input.runKey);
    if (existing !== null) return existing;
    const automation = await store
      .load()
      .then((loaded) => loaded.state.automations.find((item) => item.id === input.automationId));
    if (automation === undefined) return null;

    const at = now();
    const run: AutomationRun = {
      id: newId('run'),
      automationId: input.automationId,
      runKey: input.runKey,
      trigger: input.trigger,
      scheduledAt: iso(input.scheduledAtMs),
      startedAt: iso(at),
      finishedAt: iso(at),
      status: 'skipped',
      skipReason: 'missed',
      missedCount: input.missedCount,
      errorCode: null,
      text: null,
      truncated: false,
      modelId: null,
    };
    await store.appendRun(input.automationId, run);
    await writeLastRun(input.automationId, run);
    return run;
  };

  const applyNextDue = (
    draft: AutomationDraft,
    previous: AutomationView | null,
    at: number,
  ): string | null => {
    if (draft.trigger.kind === 'manual' || !draft.enabled) return null;
    // 触发条件或启停发生变化才重算，避免每次保存都把时间往后推
    const changed =
      previous === null ||
      previous.enabled !== draft.enabled ||
      JSON.stringify(previous.trigger) !== JSON.stringify(draft.trigger);
    if (!changed && previous !== null) return previous.nextDueAt;
    const next = computeNextDueAt(draft.trigger, at);
    return next === null ? null : iso(next);
  };

  const ports: AutomationPorts = {
    async list(_request, signal) {
      const loaded = await store.load();
      const gate = await resolveGate(signal);
      const automations = [...loaded.state.automations].sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : -1,
      );
      return { automations, gate, storeDegraded: loaded.corrupt };
    },

    async apply(rawRequest) {
      const request = rawRequest as
        | { op: 'create'; traceId: string; draft: AutomationDraft }
        | { op: 'update'; traceId: string; id: string; draft: AutomationDraft }
        | { op: 'remove'; traceId: string; id: string };
      const traceId = request.traceId;
      const loaded = await store.load();
      const state: AutomationState = loaded.state;
      const at = now();

      if (request.op === 'create') {
        if (state.automations.length >= 200) {
          throw createAppError('ASTER-AUTOMATION-DENIED', traceId, { reason: 'limit' });
        }
        const view: AutomationView = {
          id: newId('aut'),
          ...request.draft,
          license: LICENSE_REF,
          nextDueAt: applyNextDue(request.draft, null, at),
          lastRun: null,
          createdAt: iso(at),
          updatedAt: iso(at),
        };
        state.automations.push(view);
        await store.save(state);
        return { automation: view };
      }

      if (!isValidAutomationId(request.id)) {
        throw createAppError('ASTER-AUTOMATION-NOT-FOUND', traceId);
      }
      const index = state.automations.findIndex((item) => item.id === request.id);
      if (index < 0) throw createAppError('ASTER-AUTOMATION-NOT-FOUND', traceId);

      if (request.op === 'remove') {
        state.automations.splice(index, 1);
        await store.save(state);
        // 删除级联清理运行历史，避免留下无主账本
        await store.removeRuns(request.id);
        return { automation: null };
      }

      const previous = state.automations[index] as AutomationView;
      const view: AutomationView = {
        ...previous,
        ...request.draft,
        nextDueAt: applyNextDue(request.draft, previous, at),
        updatedAt: iso(at),
      };
      state.automations[index] = view;
      await store.save(state);
      return { automation: view };
    },

    async run(request, signal) {
      const traceId = request.traceId;
      await requireAutomation(request.automationId, traceId);
      const at = now();
      const runId = newId('run');
      const run = await runOnce(
        {
          automationId: request.automationId,
          trigger: 'manual',
          scheduledAtMs: at,
          // 手动运行不参与定时去重，用 runId 保证唯一
          runKey: `${request.automationId}:manual:${runId}`,
        },
        traceId,
        signal,
        true,
      );
      return { run };
    },

    async runs(request) {
      await requireAutomation(request.automationId, request.traceId);
      const runs = await store.readRuns(request.automationId, request.limit ?? 20);
      return { runs };
    },
  };

  const scheduler = createAutomationScheduler({
    store,
    runner: {
      runOnce: async (input) =>
        runOnce(input, createTraceId(), new AbortController().signal, false),
      recordMissed,
      isBusy: () => activeRun !== null,
    },
    now,
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });

  return { ports, scheduler, store };
}
