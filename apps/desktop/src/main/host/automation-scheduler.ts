/**
 * 自动化调度器（主进程内定时器）。
 *
 * 进程内每 30s 调一次 `tick(now)`，`tick` 的时间入参可注入，验收用假时钟
 * 驱动 AC-04/06/07，不依赖 sleep。四道闸门的落点：
 * 1. 单实例：复用 `main/index.ts` 的 requestSingleInstanceLock（第二实例不启动调度）；
 * 2. 去重：`runKey = automationId:scheduledAt`，同 dueAt 只产生一条账本；
 * 3. 顺序：先推进 nextDueAt 并落盘，再写 running（崩溃后不会重复到期）；
 * 4. 时钟护栏：回拨超过 120s 只重算 nextDueAt，不触发。
 *
 * 作者：Sam（@sam）
 */
import type { AutomationRunStatus, AutomationTrigger } from '@aster/contracts';
import type { AutomationStore } from './automation-store.js';

export interface AutomationTriggerRequest {
  readonly automationId: string;
  readonly trigger: 'manual' | 'daily' | 'interval';
  readonly scheduledAtMs: number;
  readonly runKey: string;
}

export interface AutomationRunner {
  /** 尝试执行一次；busy 时抛 ASTER-AUTOMATION-BUSY；同 runKey 直接返回已有记录 */
  runOnce(input: AutomationTriggerRequest): Promise<unknown>;
  /** 错过窗口只记账不补跑 */
  recordMissed(input: AutomationTriggerRequest & { missedCount: number }): Promise<unknown>;
  /** 有运行在飞时本轮直接让路，避免把 dueAt 白白推进 */
  isBusy?(): boolean;
}

export interface AutomationSchedulerLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface AutomationSchedulerOptions {
  readonly store: AutomationStore;
  readonly runner: AutomationRunner;
  readonly now?: () => number;
  readonly logger?: AutomationSchedulerLogger;
  readonly intervalMs?: number;
  /** 晚于 dueAt 超过该时长记 missed，不补跑 */
  readonly missedGraceMs?: number;
  /** 时钟回拨护栏 */
  readonly clockBackstepMs?: number;
}

export interface AutomationScheduler {
  /** 启动对账（running → interrupted）并开始 30s 周期 */
  start(): Promise<void>;
  stop(): void;
  /** 可注入假时钟的核心入口 */
  tick(now: number): Promise<void>;
}

const MINUTE = 60_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** 解析本地时区的 HH:mm，返回 > afterMs 的第一个时刻（按本地日历日推进，兼容夏令时） */
function nextDailyDue(afterMs: number, at: string): number {
  const [hour, minute] = at.split(':').map((part) => Number(part));
  const probe = new Date(afterMs);
  probe.setHours(hour ?? 0, minute ?? 0, 0, 0);
  if (probe.getTime() > afterMs) return probe.getTime();
  const nextDay = new Date(probe);
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setHours(hour ?? 0, minute ?? 0, 0, 0);
  return nextDay.getTime();
}

/** 从 fromMs 起算下一次触发；手动返回 null */
export function computeNextDueAt(trigger: AutomationTrigger, fromMs: number): number | null {
  if (trigger.kind === 'manual') return null;
  if (trigger.kind === 'daily') return nextDailyDue(fromMs, trigger.at);
  return fromMs + trigger.everyMinutes * MINUTE;
}

/** 计算错过次数与下一次触发；间隔触发至少记 1 次 */
function countMissed(
  trigger: AutomationTrigger,
  dueMs: number,
  nowMs: number,
): { missedCount: number; nextDueMs: number } {
  if (trigger.kind === 'interval') {
    const period = trigger.everyMinutes * MINUTE;
    // 含当次 due 本身：错过 60 分钟的 5 分钟间隔 = 12 次（AC-52-07）
    const missedCount = Math.floor((nowMs - dueMs) / period) + 1;
    return { missedCount, nextDueMs: nowMs + period };
  }
  // daily：逐日推进直到越过 now，避免用固定 24h 在夏令时下算错
  let missedCount = 0;
  let cursor = dueMs;
  while (cursor <= nowMs && missedCount < 366) {
    missedCount += 1;
    cursor = nextDailyDue(cursor, trigger.kind === 'daily' ? trigger.at : '00:00');
  }
  return { missedCount, nextDueMs: cursor };
}

export function createAutomationScheduler(
  options: AutomationSchedulerOptions,
): AutomationScheduler {
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? 30_000;
  const missedGraceMs = options.missedGraceMs ?? 5 * MINUTE;
  const clockBackstepMs = options.clockBackstepMs ?? 120_000;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;

  const tick = async (at: number): Promise<void> => {
    // 上一轮未结束（模型调用可能超出 30s）时跳过本轮，避免同一定义被并发执行
    if (inFlight) return;
    // 手动运行占用单并发时整个 tick 让路，不推进任何 dueAt
    if (options.runner.isBusy?.() === true) return;
    inFlight = true;
    try {
      const loaded = await options.store.load();
      const state = loaded.state;
      const lastTickMs = state.lastTickAt === null ? null : Date.parse(state.lastTickAt);

      // 闸门四：时钟回拨只重算，不触发
      if (lastTickMs !== null && at < lastTickMs - clockBackstepMs) {
        options.logger?.warn('automation.clock_backstep', {
          lastTickAt: state.lastTickAt,
          now: iso(at),
        });
        for (const automation of state.automations) {
          if (automation.trigger.kind === 'manual') {
            automation.nextDueAt = null;
          } else {
            automation.nextDueAt = iso(computeNextDueAt(automation.trigger, at) ?? at);
          }
        }
        state.lastTickAt = iso(at);
        await options.store.save(state);
        return;
      }

      for (const automation of state.automations) {
        if (!automation.enabled || automation.nextDueAt === null) continue;
        const dueMs = Date.parse(automation.nextDueAt);
        if (!Number.isFinite(dueMs) || dueMs > at) continue;

        const trigger = automation.trigger.kind;
        const runKey = `${automation.id}:${automation.nextDueAt}`;
        const late = at - dueMs;

        if (late > missedGraceMs) {
          // 错过的窗口只记一条 skipped(missed)，随后从 now 重算，绝不补跑
          const { missedCount, nextDueMs } = countMissed(automation.trigger, dueMs, at);
          automation.nextDueAt = iso(nextDueMs);
          // 闸门三：先推进并落盘，再写账本
          await options.store.save(state);
          try {
            await options.runner.recordMissed({
              automationId: automation.id,
              trigger,
              scheduledAtMs: dueMs,
              runKey,
              missedCount,
            });
          } catch (error) {
            options.logger?.warn('automation.missed_record_failed', {
              automationId: automation.id,
              error: String(error),
            });
          }
          continue;
        }

        const nextDueMs = computeNextDueAt(automation.trigger, dueMs);
        automation.nextDueAt = nextDueMs === null ? null : iso(nextDueMs);
        // 闸门三：先推进并落盘，再写 running
        await options.store.save(state);
        try {
          await options.runner.runOnce({
            automationId: automation.id,
            trigger,
            scheduledAtMs: dueMs,
            runKey,
          });
        } catch (error) {
          // 单条执行失败不得中断整轮 tick（其他自动化仍应照常调度）
          options.logger?.warn('automation.run_failed', {
            automationId: automation.id,
            error: String(error),
          });
        }
      }

      // 只更新心跳：运行账本由 runner 同步写入，整体覆盖会把 lastRun 冲掉
      const latest = await options.store.load();
      latest.state.lastTickAt = iso(at);
      await options.store.save(latest.state);
    } finally {
      inFlight = false;
    }
  };

  return {
    async start() {
      // 崩溃对账：上次进程退出时仍为 running 的记录标记为 interrupted
      const fixed = await options.store.interruptRunning(iso(now()));
      if (fixed > 0) options.logger?.warn('automation.interrupted_reconciled', { count: fixed });
      const loaded = await options.store.load();
      if (loaded.corrupt) options.logger?.warn('automation.store_corrupt', {});
      // 首轮立即对账一次到期项，之后按 30s 周期
      await tick(now());
      timer = setInterval(() => {
        void tick(now()).catch((error: unknown) => {
          options.logger?.warn('automation.tick_failed', { error: String(error) });
        });
      }, intervalMs);
      // 定时器不得阻塞进程退出
      timer.unref?.();
    },
    stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    tick,
  };
}

/** 供界面展示的触发描述（人类可读，不含 UTC） */
export function describeTrigger(trigger: AutomationTrigger): string {
  if (trigger.kind === 'manual') return '仅手动';
  if (trigger.kind === 'daily') return `每天 ${trigger.at}`;
  return `每 ${trigger.everyMinutes} 分钟`;
}

/** 运行状态的中文短标签 */
export function describeRunStatus(status: AutomationRunStatus): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'succeeded':
      return '成功';
    case 'failed':
      return '失败';
    case 'skipped':
      return '已跳过';
    case 'interrupted':
      return '已中断';
  }
}
