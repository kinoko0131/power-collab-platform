/**
 * 最近项目卡片（renderer）。
 *
 * 排序与去重已在 main 侧完成；这里只消费投影数据，
 * 并对失效路径提供「移除 / 重新定位」入口。
 *
 * 作者：Sam（@sam）
 */
import {
  recentProjectBadge,
  relativeOpenedAt,
  toRecentProjectsView,
  type RecentProjectItem,
} from './recent-projects.js';

export interface RecentProjectsLabels {
  readonly title: string;
  readonly empty: string;
  readonly open: (name: string) => string;
  readonly remove: (name: string) => string;
  readonly missing: string;
  readonly status: (status: string) => string;
  readonly openedAgo: (value: number, unit: 'minute' | 'hour' | 'day') => string;
}

export interface RecentProjectsOptions {
  readonly labels: RecentProjectsLabels;
  readonly onOpen: (path: string) => void;
  readonly onRemove: (path: string) => void;
  readonly now?: () => number;
}

export interface RecentProjectsView {
  update(items: readonly RecentProjectItem[]): void;
  destroy(): void;
}

export function createRecentProjectsView(
  container: HTMLElement,
  options: RecentProjectsOptions,
): RecentProjectsView {
  container.classList.add('pn-recent');
  const title = document.createElement('h2');
  title.className = 'pn-recent__title';
  title.textContent = options.labels.title;
  const list = document.createElement('div');
  list.className = 'pn-recent__list';
  const empty = document.createElement('p');
  empty.className = 'pn-recent__empty';
  empty.textContent = options.labels.empty;
  container.append(title, list, empty);

  return {
    update(items) {
      const view = toRecentProjectsView(items);
      if (!view.hasAny) {
        list.replaceChildren();
        empty.hidden = false;
        return;
      }
      empty.hidden = true;
      list.replaceChildren(
        ...view.available.map((item) => renderItem(item, options, false)),
        ...view.unavailable.map((item) => renderItem(item, options, true)),
      );
    },
    destroy() {
      container.replaceChildren();
      container.classList.remove('pn-recent');
    },
  };
}

function renderItem(
  item: RecentProjectItem,
  options: RecentProjectsOptions,
  unavailable: boolean,
): HTMLElement {
  const card = document.createElement('div');
  card.className = `pn-recent__item${unavailable ? ' is-missing' : ''}`;
  card.dataset['path'] = item.path;

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'pn-recent__open';
  open.setAttribute('aria-label', options.labels.open(item.name));
  if (unavailable) {
    open.disabled = true;
  }
  open.addEventListener('click', () => {
    options.onOpen(item.path);
  });

  const name = document.createElement('span');
  name.className = 'pn-recent__name';
  name.textContent = item.name;
  const path = document.createElement('span');
  path.className = 'pn-recent__path';
  path.textContent = item.path;
  const meta = document.createElement('span');
  meta.className = 'pn-recent__meta';
  const badge = recentProjectBadge(item);
  const badgeText = badge === 'missing' ? options.labels.missing : options.labels.status(badge);
  meta.textContent = badgeText;
  if (!unavailable) {
    const relative = relativeOpenedAt(item.lastOpenedAt, (options.now ?? Date.now)());
    const time = document.createElement('span');
    time.className = 'pn-recent__time';
    time.textContent = options.labels.openedAgo(relative.value, relative.unit);
    meta.append(' · ', time);
  }
  open.append(name, path, meta);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'pn-recent__remove';
  remove.textContent = '×';
  remove.setAttribute('aria-label', options.labels.remove(item.name));
  remove.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onRemove(item.path);
  });

  card.append(open, remove);
  return card;
}
