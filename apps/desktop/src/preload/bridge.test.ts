/**
 * BRIDGE_PATHS_ALIGNED 运行时守卫（T3-2）。
 *
 * 与 `gate:bridge-shape` 脚本相互独立：
 * - 本用例在 vitest 中真实构造 preload API 与桥对象，直接比较浮出的方法路径；
 * - 删除 preload 中任意一个方法会让这里的双向差集非空，用例必红；
 * - 编译期另有 `AsterBridge` 类型约束与 `BRIDGE_PATHS_ALIGNED` 断言兜底。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { BRIDGE_PATHS_ALIGNED, IPC_CHANNEL_NAMES, type PreloadApi } from '@aster/contracts';

import { createPreloadApi } from './api.js';
import { createAsterBridge } from './bridge.js';

const fakeInvoke = async (): Promise<unknown> => ({ ok: true, value: {}, traceId: 'fake' });

/** 递归收集 `aster.v1.<domain>.<method>` 级别的可调用路径 */
function collectPaths(prefix: string, node: Record<string, unknown>, out: string[]): void {
  for (const [key, value] of Object.entries(node)) {
    const path = `${prefix}.${key}`;
    if (typeof value === 'function') {
      out.push(path);
      // 可调用对象上的子方法（如 auth.login.cancel）同样计入暴露面
      for (const [subKey, subValue] of Object.entries(value)) {
        if (typeof subValue === 'function') out.push(`${path}.${subKey}`);
      }
    } else if (typeof value === 'object' && value !== null) {
      collectPaths(path, value as Record<string, unknown>, out);
    }
  }
}

function bridgePaths(api: PreloadApi): string[] {
  const paths: string[] = [];
  collectPaths('aster.v1', createAsterBridge(api).v1 as unknown as Record<string, unknown>, paths);
  return paths.sort();
}

describe('BRIDGE_PATHS_ALIGNED', () => {
  it('类型断言为 true，且桥路径与契约通道双向差集为 0', () => {
    expect(BRIDGE_PATHS_ALIGNED).toBe(true);
    const actual = bridgePaths(createPreloadApi(fakeInvoke));
    const expected = [...IPC_CHANNEL_NAMES].sort();
    const missing = expected.filter((path) => !actual.includes(path));
    const extra = actual.filter((path) => !expected.includes(path));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    expect(actual).toEqual(expected);
  });

  it('反例：删掉任意一个 preload 方法后该守卫必然报红', () => {
    const api = createPreloadApi(fakeInvoke);
    const bridge = createAsterBridge(api);
    // 只删一个方法（而非整个命名空间），模拟“少暴露一条通道”的最小回归
    const tampered = { ...bridge.v1, session: { ...bridge.v1.session } } as Record<string, unknown>;
    delete (tampered['session'] as Record<string, unknown>)['load'];

    const paths: string[] = [];
    collectPaths('aster.v1', tampered, paths);
    const expected = [...IPC_CHANNEL_NAMES].sort();
    const missing = expected.filter((path) => !paths.sort().includes(path));
    expect(missing).toContain('aster.v1.session.load');
    expect(missing.length).toBeGreaterThan(0);
  });
});
