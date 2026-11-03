/**
 * 虚拟时钟：时序断言不依赖真实等待（spec/30 §3.6 第 3 条）。
 *
 * 真实实现由主进程注入 `performance.now()`；仿真与测试注入本类，
 * 由传输层按 `timing.json` 推进，禁止 `sleep`。
 *
 * 作者：Sam（@sam）
 */
import type { Clock } from './types.js';

export class VirtualClock implements Clock {
  private current: number;

  constructor(startAt = 0) {
    this.current = startAt;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    if (ms < 0) {
      throw new RangeError('虚拟时钟只能前进');
    }
    this.current += ms;
  }
}
