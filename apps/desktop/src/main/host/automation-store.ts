/**
 * 自动化定义与运行账本的 JSON 落盘。
 *
 * 目录结构（`userData/automation-state/`）：
 * - `automations.json`：`{ version, lastTickAt, automations[] }`，定义与下次触发时刻
 * - `runs/<automationId>.json`：最近 20 条运行记录，最新在前
 *
 * 时间落盘一律 ISO 字符串（UTC 带 Z），内存算术由调用方换算毫秒；
 * 写入走 tmp + rename，损坏文件重命名为 `.corrupt-<ts>` 后以空集合继续。
 * id 必须匹配白名单，避免运行文件名被路径注入。
 *
 * 作者：Sam（@sam）
 */
import {
  AutomationRunSchema,
  AutomationViewSchema,
  IsoTimeSchema,
  type AutomationRun,
  type AutomationView,
} from '@aster/contracts';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_RUNS = 20;

const StateSchema = z.object({
  version: z.literal(1),
  lastTickAt: IsoTimeSchema.nullable(),
  automations: z.array(AutomationViewSchema).max(200),
});

const RunsSchema = z.object({
  version: z.literal(1),
  runs: z.array(AutomationRunSchema).max(MAX_RUNS),
});

export interface AutomationState {
  lastTickAt: string | null;
  automations: AutomationView[];
}

export interface AutomationLoadResult {
  state: AutomationState;
  /** 文件损坏（已改名隔离）时为 true，UI 需如实提示而不是假装空列表 */
  corrupt: boolean;
}

export interface AutomationStore {
  readonly dir: string;
  load(): Promise<AutomationLoadResult>;
  save(state: AutomationState): Promise<void>;
  readRuns(automationId: string, limit?: number): Promise<AutomationRun[]>;
  appendRun(automationId: string, run: AutomationRun): Promise<void>;
  replaceRun(automationId: string, run: AutomationRun): Promise<void>;
  findRunByKey(automationId: string, runKey: string): Promise<AutomationRun | null>;
  removeRuns(automationId: string): Promise<void>;
  /** 崩溃对账：running → interrupted（finishedAt=now），返回修正条数 */
  interruptRunning(nowIso: string): Promise<number>;
}

export function isValidAutomationId(id: string): boolean {
  return ID_PATTERN.test(id);
}

function emptyState(): AutomationState {
  return { lastTickAt: null, automations: [] };
}

function isErrno(error: unknown, code: string): boolean {
  return (error as { code?: unknown }).code === code;
}

export function createAutomationStore(dir: string): AutomationStore {
  const statePath = path.join(dir, 'automations.json');
  const runsDir = path.join(dir, 'runs');
  // 所有写入串行化，避免 tick 与手动运行同时落盘互相覆盖
  let chain: Promise<void> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task, task);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const quarantine = async (file: string): Promise<void> => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await rename(file, `${file}.corrupt-${stamp}`).catch(() => undefined);
  };

  const writeAtomic = async (file: string, body: unknown): Promise<void> => {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(body), 'utf8');
    await rename(tmp, file);
  };

  const runsPath = (automationId: string): string => {
    if (!isValidAutomationId(automationId)) {
      throw new Error('invalid automation id');
    }
    return path.join(runsDir, `${automationId}.json`);
  };

  const readRunsFile = async (automationId: string): Promise<AutomationRun[]> => {
    const file = runsPath(automationId);
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = RunsSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data.runs;
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return [];
      await quarantine(file);
      return [];
    }
    await quarantine(file);
    return [];
  };

  const writeRunsFile = async (automationId: string, runs: AutomationRun[]): Promise<void> => {
    await writeAtomic(runsPath(automationId), { version: 1, runs: runs.slice(0, MAX_RUNS) });
  };

  const load = async (): Promise<AutomationLoadResult> => {
    try {
      const raw = await readFile(statePath, 'utf8');
      const parsed = StateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return {
          state: { lastTickAt: parsed.data.lastTickAt, automations: parsed.data.automations },
          corrupt: false,
        };
      }
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return { state: emptyState(), corrupt: false };
      await quarantine(statePath);
      return { state: emptyState(), corrupt: true };
    }
    await quarantine(statePath);
    return { state: emptyState(), corrupt: true };
  };

  return {
    dir,
    load,
    save: (state) =>
      enqueue(() =>
        writeAtomic(statePath, {
          version: 1,
          lastTickAt: state.lastTickAt,
          automations: state.automations,
        }),
      ),
    readRuns: (automationId, limit) =>
      enqueue(async () => {
        const runs = await readRunsFile(automationId);
        return limit === undefined ? runs : runs.slice(0, limit);
      }),
    appendRun: (automationId, run) =>
      enqueue(async () => {
        const runs = await readRunsFile(automationId);
        await writeRunsFile(automationId, [run, ...runs.filter((item) => item.id !== run.id)]);
      }),
    replaceRun: (automationId, run) =>
      enqueue(async () => {
        const runs = await readRunsFile(automationId);
        await writeRunsFile(
          automationId,
          runs.map((item) => (item.id === run.id ? run : item)),
        );
      }),
    findRunByKey: (automationId, runKey) =>
      enqueue(
        async () => (await readRunsFile(automationId)).find((run) => run.runKey === runKey) ?? null,
      ),
    removeRuns: (automationId) =>
      enqueue(async () => {
        await quarantine(runsPath(automationId));
      }),
    interruptRunning: (nowIso) =>
      enqueue(async () => {
        const state = await load();
        let fixed = 0;
        for (const automation of state.state.automations) {
          const runs = await readRunsFile(automation.id);
          const next = runs.map((run) => {
            if (run.status !== 'running') return run;
            fixed += 1;
            return { ...run, status: 'interrupted' as const, finishedAt: nowIso };
          });
          if (next.some((run, index) => run !== runs[index])) {
            await writeRunsFile(automation.id, next);
          }
        }
        return fixed;
      }),
  };
}
