/**
 * 检查节奏与退避（spec/29 §11.3）。
 *
 * 启动后 30s ±20% 抖动，成功后每 4h；失败按 1h/2h/4h/8h/24h 指数退避。
 * 纯函数便于用真实计时器做小延迟验证，不引入假时钟。
 *
 * 作者：Sam（@sam）
 */
export interface UpdaterTiming {
  readonly initialDelayMs: number;
  readonly jitterRatio: number;
  readonly intervalMs: number;
  readonly backoffMs: readonly number[];
}

export const DEFAULT_UPDATER_TIMING: UpdaterTiming = {
  initialDelayMs: 30_000,
  jitterRatio: 0.2,
  intervalMs: 4 * 60 * 60 * 1000,
  backoffMs: [
    60 * 60 * 1000,
    2 * 60 * 60 * 1000,
    4 * 60 * 60 * 1000,
    8 * 60 * 60 * 1000,
    24 * 60 * 60 * 1000,
  ],
};

/** 首次检查延迟：base × (1 + (random×2-1) × jitterRatio)，random ∈ [0,1) */
export function initialDelay(timing: UpdaterTiming, random: () => number = Math.random): number {
  const offset = (random() * 2 - 1) * timing.jitterRatio;
  return Math.max(0, Math.round(timing.initialDelayMs * (1 + offset)));
}

/** 连续失败次数 → 退避延迟；超过上限取最后一档（24h） */
export function backoffDelay(failures: number, timing: UpdaterTiming): number {
  if (failures <= 0 || timing.backoffMs.length === 0) {
    return timing.intervalMs;
  }
  const index = Math.min(failures - 1, timing.backoffMs.length - 1);
  return timing.backoffMs[index] as number;
}
