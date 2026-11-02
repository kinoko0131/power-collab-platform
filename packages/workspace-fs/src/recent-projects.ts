/**
 * 最近项目列表（F-WKS-01）的纯逻辑。
 *
 * 持久化由 main/storage 负责；本包只保证排序、去重、上限与「路径失效」标记，
 * 避免 UI 各自实现导致同一项目重复出现或顺序抖动。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import { isCaseInsensitivePlatform } from './path-guard.js';

export const MAX_RECENT_PROJECTS = 10;

export type RecentProjectIndexStatus = 'idle' | 'indexing' | 'ready' | 'partial';

export interface RecentProjectEntry {
  /** 展示用路径；不进入遥测与日志明文 */
  readonly path: string;
  readonly name: string;
  readonly lastOpenedAt: number;
  readonly indexStatus: RecentProjectIndexStatus;
  /** 路径当前是否可用；失效时 UI 标「路径不可用」并给出移除/重新定位 */
  readonly available: boolean;
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return isCaseInsensitivePlatform() ? resolved.toLowerCase() : resolved;
}

/** 按最近打开时间倒序；时间相同按名称稳定排序，避免列表跳动 */
export function sortRecentProjects(list: readonly RecentProjectEntry[]): RecentProjectEntry[] {
  return [...list].sort((left, right) => {
    if (right.lastOpenedAt !== left.lastOpenedAt) {
      return right.lastOpenedAt - left.lastOpenedAt;
    }
    return left.name.localeCompare(right.name, 'zh-Hans-CN');
  });
}

/** 去重键：大小写不敏感平台按小写比较，但保留原始展示路径 */
export function recentProjectKey(entry: Pick<RecentProjectEntry, 'path'>): string {
  return normalizeForCompare(entry.path);
}

/**
 * 插入/更新一条最近项目。
 * 同一路径只保留一条并刷新时间与状态；超出上限时丢弃最旧条目。
 */
export function upsertRecentProject(
  list: readonly RecentProjectEntry[],
  entry: RecentProjectEntry,
): RecentProjectEntry[] {
  const key = recentProjectKey(entry);
  const merged = list.filter((item) => recentProjectKey(item) !== key);
  merged.push({
    ...entry,
    name: entry.name.trim() === '' ? path.basename(entry.path) : entry.name,
  });
  return sortRecentProjects(merged).slice(0, MAX_RECENT_PROJECTS);
}

export function removeRecentProject(
  list: readonly RecentProjectEntry[],
  projectPath: string,
): RecentProjectEntry[] {
  const key = normalizeForCompare(projectPath);
  return list.filter((item) => recentProjectKey(item) !== key);
}

/**
 * 打开前刷新可用性：注入检查函数而非直接读盘，便于测试与上层复用路径守卫。
 */
export async function refreshRecentProjectAvailability(
  list: readonly RecentProjectEntry[],
  isAvailable: (projectPath: string) => Promise<boolean>,
): Promise<RecentProjectEntry[]> {
  const refreshed = await Promise.all(
    list.map(async (item) => ({ ...item, available: await isAvailable(item.path) })),
  );
  return sortRecentProjects(refreshed);
}

/** 从打开结果构造条目；name 默认取目录名，避免 UI 硬编码 */
export function toRecentProjectEntry(input: {
  readonly path: string;
  readonly name?: string;
  readonly lastOpenedAt: number;
  readonly indexStatus?: RecentProjectIndexStatus;
}): RecentProjectEntry {
  return {
    path: input.path,
    name: input.name ?? path.basename(input.path),
    lastOpenedAt: input.lastOpenedAt,
    indexStatus: input.indexStatus ?? 'idle',
    available: true,
  };
}
