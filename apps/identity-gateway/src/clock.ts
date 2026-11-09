/**
 * 时间源：业务代码只依赖 Clock，便于测试注入固定时间；
 * 所有过期判断必须由调用方把 now 传入 SQL 参数，禁止依赖实例本地时间差。
 *
 * 作者：Sam（@sam）
 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface ManualClock extends Clock {
  advance(ms: number): void;
  set(iso: string): void;
}

export function createManualClock(startIso = '2026-11-03T10:00:00.000Z'): ManualClock {
  let current = new Date(startIso).getTime();
  return {
    now: () => new Date(current),
    advance: (ms) => {
      current += ms;
    },
    set: (iso) => {
      current = new Date(iso).getTime();
    },
  };
}
