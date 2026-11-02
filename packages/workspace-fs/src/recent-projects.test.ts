/**
 * 最近项目列表测试：去重、排序、上限、失效刷新与移除。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_RECENT_PROJECTS,
  refreshRecentProjectAvailability,
  removeRecentProject,
  sortRecentProjects,
  toRecentProjectEntry,
  upsertRecentProject,
  type RecentProjectEntry,
} from './recent-projects.js';

function entry(projectPath: string, lastOpenedAt: number): RecentProjectEntry {
  return toRecentProjectEntry({ path: projectPath, lastOpenedAt });
}

describe('recent projects', () => {
  it('按最近打开时间倒序', () => {
    const sorted = sortRecentProjects([entry('/p/a', 1), entry('/p/c', 3), entry('/p/b', 2)]);
    expect(sorted.map((item) => item.path)).toEqual(['/p/c', '/p/b', '/p/a']);
  });

  it('同一路径只保留一条并刷新时间', () => {
    let list = [entry('/p/a', 1), entry('/p/b', 2)];
    list = upsertRecentProject(list, entry('/p/a', 5));
    expect(list).toHaveLength(2);
    expect(list[0]?.path).toBe('/p/a');
    expect(list[0]?.lastOpenedAt).toBe(5);
  });

  it('超过上限丢弃最旧条目', () => {
    let list: RecentProjectEntry[] = [];
    for (let index = 0; index < MAX_RECENT_PROJECTS + 3; index += 1) {
      list = upsertRecentProject(list, entry(`/p/${index}`, index));
    }
    expect(list).toHaveLength(MAX_RECENT_PROJECTS);
    expect(list[0]?.path).toBe(`/p/${MAX_RECENT_PROJECTS + 2}`);
  });

  it('名称缺省时取目录名', () => {
    const item = toRecentProjectEntry({ path: '/p/demo', lastOpenedAt: 1 });
    expect(item.name).toBe('demo');
    expect(item.available).toBe(true);
    expect(item.indexStatus).toBe('idle');
  });

  it('刷新可用性并保持排序', async () => {
    const list = [entry('/p/a', 1), entry('/p/b', 2)];
    const refreshed = await refreshRecentProjectAvailability(list, async (p) => p === '/p/a');
    expect(refreshed[0]?.path).toBe('/p/b');
    expect(refreshed[1]?.path).toBe('/p/a');
    expect(refreshed[1]?.available).toBe(true);
    expect(refreshed[0]?.available).toBe(false);
  });

  it('移除指定项目', () => {
    const list = removeRecentProject([entry('/p/a', 1), entry('/p/b', 2)], '/p/a');
    expect(list.map((item) => item.path)).toEqual(['/p/b']);
  });
});
