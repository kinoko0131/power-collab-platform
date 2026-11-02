/**
 * 最近项目视图模型测试。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  recentProjectBadge,
  relativeOpenedAt,
  toRecentProjectsView,
  type RecentProjectItem,
} from './recent-projects.js';

function item(overrides: Partial<RecentProjectItem> = {}): RecentProjectItem {
  return {
    path: '/p/demo',
    name: 'demo',
    lastOpenedAt: 0,
    indexStatus: 'ready',
    available: true,
    ...overrides,
  };
}

describe('toRecentProjectsView', () => {
  it('按可用性分组并保留顺序', () => {
    const view = toRecentProjectsView([
      item({ path: '/p/a', available: false }),
      item({ path: '/p/b' }),
    ]);
    expect(view.available.map((entry) => entry.path)).toEqual(['/p/b']);
    expect(view.unavailable.map((entry) => entry.path)).toEqual(['/p/a']);
    expect(view.hasAny).toBe(true);
  });

  it('空列表给出空态标记', () => {
    expect(toRecentProjectsView([])).toEqual({ available: [], unavailable: [], hasAny: false });
  });
});

describe('recentProjectBadge', () => {
  it('失效路径优先展示 missing', () => {
    expect(recentProjectBadge(item({ available: false, indexStatus: 'indexing' }))).toBe('missing');
    expect(recentProjectBadge(item({ indexStatus: 'partial' }))).toBe('partial');
  });
});

describe('relativeOpenedAt', () => {
  it('按分钟/小时/天切分且不出现负数', () => {
    const now = 1_000_000_000;
    expect(relativeOpenedAt(now - 5 * 60_000, now)).toEqual({ value: 5, unit: 'minute' });
    expect(relativeOpenedAt(now - 3 * 3_600_000, now)).toEqual({ value: 3, unit: 'hour' });
    expect(relativeOpenedAt(now - 2 * 86_400_000, now)).toEqual({ value: 2, unit: 'day' });
    expect(relativeOpenedAt(now + 60_000, now)).toEqual({ value: 0, unit: 'minute' });
  });
});
