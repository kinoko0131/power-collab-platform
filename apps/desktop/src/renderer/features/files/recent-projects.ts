/**
 * 最近项目卡片视图模型（F-WKS-01，renderer 侧）。
 *
 * 排序/去重由 main 侧完成；渲染层只负责把「路径不可用」与索引状态分组，
 * 避免 UI 自己实现去重导致列表跳动。
 *
 * 作者：Sam（@sam）
 */
export type RecentProjectStatus = 'idle' | 'indexing' | 'ready' | 'partial';
export type RecentProjectBadge = RecentProjectStatus | 'missing';

export interface RecentProjectItem {
  readonly path: string;
  readonly name: string;
  readonly lastOpenedAt: number;
  readonly indexStatus: RecentProjectStatus;
  readonly available: boolean;
}

export interface RecentProjectsView {
  readonly available: readonly RecentProjectItem[];
  readonly unavailable: readonly RecentProjectItem[];
  readonly hasAny: boolean;
}

export function toRecentProjectsView(items: readonly RecentProjectItem[]): RecentProjectsView {
  return {
    available: items.filter((item) => item.available),
    unavailable: items.filter((item) => !item.available),
    hasAny: items.length > 0,
  };
}

/** 路径失效优先展示 missing 徽标，其余沿用索引状态 */
export function recentProjectBadge(item: RecentProjectItem): RecentProjectBadge {
  return item.available ? item.indexStatus : 'missing';
}

/** 相对时间只返回数值与单位码，具体文案由 i18n 资源决定 */
export function relativeOpenedAt(
  lastOpenedAt: number,
  now: number,
): { readonly value: number; readonly unit: 'minute' | 'hour' | 'day' } {
  const deltaMs = Math.max(0, now - lastOpenedAt);
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) {
    return { value: minutes, unit: 'minute' };
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return { value: hours, unit: 'hour' };
  }
  return { value: Math.floor(hours / 24), unit: 'day' };
}
