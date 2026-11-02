/**
 * 文件树渲染（renderer）。
 *
 * 只渲染虚拟窗口内的行：10k 条目时 DOM 节点数保持在 30 个左右，
 * 渲染耗时与总条目数解耦（对应 PBC-WKS-04 的虚拟滚动数据接口）。
 *
 * 作者：Sam（@sam）
 */
import {
  buildFileTreeRows,
  computeVirtualWindow,
  createFileTreeState,
  nextFocusPath,
  type FileTreeRow,
  type FileTreeState,
} from './file-tree-model.js';

/** 行高与缩进对齐 spec/21 §6.10：行高 24、层级缩进 12 */
export const FILE_TREE_ROW_HEIGHT = 24;

export interface FileTreeViewLabels {
  readonly empty: string;
  readonly loading: string;
  readonly error: (code: string) => string;
  readonly openDirectory: string;
}

export interface FileTreeViewOptions {
  readonly labels: FileTreeViewLabels;
  readonly onToggle: (path: string) => void;
  readonly onSelect: (path: string) => void;
}

export interface FileTreeView {
  update(state: FileTreeState): void;
  destroy(): void;
}

function createRow(row: FileTreeRow, index: number): HTMLDivElement {
  const element = document.createElement('div');
  element.className = 'pn-tree__row';
  element.dataset['path'] = row.path;
  element.dataset['kind'] = row.kind;
  element.style.top = `${index * FILE_TREE_ROW_HEIGHT}px`;
  element.style.paddingLeft = `${8 + row.depth * 12}px`;
  element.setAttribute('role', 'treeitem');
  element.setAttribute('aria-level', String(row.depth + 1));
  element.setAttribute('aria-selected', String(row.selected));
  if (row.kind === 'dir') {
    element.setAttribute('aria-expanded', String(row.expanded));
  }
  if (row.kind === 'loading') {
    element.classList.add('is-loading');
    element.setAttribute('aria-hidden', 'true');
    return element;
  }
  if (row.selected) {
    element.classList.add('is-selected');
  }
  element.classList.add(`is-${row.kind}`);

  const chevron = document.createElement('span');
  chevron.className = 'pn-tree__chevron';
  if (row.kind === 'dir') {
    chevron.textContent = row.expanded ? '▾' : '▸';
  }
  element.append(chevron);

  const name = document.createElement('span');
  name.className = 'pn-tree__name';
  name.textContent = row.name;
  element.append(name);

  if (row.kind === 'symlink') {
    const mark = document.createElement('span');
    mark.className = 'pn-tree__symlink';
    mark.textContent = '↗';
    element.append(mark);
  }
  return element;
}

export function createFileTreeView(
  container: HTMLElement,
  options: FileTreeViewOptions,
): FileTreeView {
  let state = createFileTreeState();
  let rows: FileTreeRow[] = [];

  container.replaceChildren();
  container.classList.add('pn-tree');

  const scroll = document.createElement('div');
  scroll.className = 'pn-tree__scroll';
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'tree');
  scroll.setAttribute('aria-label', options.labels.openDirectory);

  const inner = document.createElement('div');
  inner.className = 'pn-tree__inner';
  scroll.append(inner);

  const status = document.createElement('div');
  status.className = 'pn-tree__status';

  container.append(scroll, status);

  function renderRows(): void {
    const viewportHeight = scroll.clientHeight || 320;
    const window = computeVirtualWindow({
      total: rows.length,
      rowHeight: FILE_TREE_ROW_HEIGHT,
      viewportHeight,
      scrollTop: scroll.scrollTop,
      overscan: 4,
    });
    inner.style.height = `${window.totalHeight}px`;
    const visible: HTMLDivElement[] = [];
    for (let index = window.start; index < window.end; index += 1) {
      const row = rows[index];
      if (row !== undefined) {
        visible.push(createRow(row, index));
      }
    }
    inner.replaceChildren(...visible);
    scroll.setAttribute('aria-setsize', String(rows.length));
  }

  function renderStatus(): void {
    if (!state.loaded) {
      status.replaceChildren();
      status.hidden = false;
      const label = document.createElement('span');
      label.textContent = options.labels.loading;
      label.className = 'pn-tree__status-text';
      status.append(label);
      for (let index = 0; index < 3; index += 1) {
        const skeleton = document.createElement('div');
        skeleton.className = 'pn-tree__skeleton';
        skeleton.style.width = `${60 + index * 12}%`;
        status.append(skeleton);
      }
      return;
    }
    if (state.error !== null) {
      status.replaceChildren();
      status.hidden = false;
      const text = document.createElement('span');
      text.className = 'pn-tree__status-text is-error';
      text.textContent = options.labels.error(state.error.code);
      status.append(text);
      return;
    }
    if (rows.length === 0) {
      status.replaceChildren();
      status.hidden = false;
      const text = document.createElement('span');
      text.className = 'pn-tree__status-text';
      text.textContent = options.labels.empty;
      status.append(text);
      return;
    }
    status.hidden = true;
  }

  function render(): void {
    rows = buildFileTreeRows(state);
    inner.hidden = rows.length === 0 && !state.loaded;
    renderRows();
    renderStatus();
  }

  function scrollRowIntoView(row: FileTreeRow): void {
    const index = rows.findIndex((item) => item.path === row.path);
    if (index < 0) {
      return;
    }
    const top = index * FILE_TREE_ROW_HEIGHT;
    const bottom = top + FILE_TREE_ROW_HEIGHT;
    const viewport = scroll.clientHeight || 320;
    if (top < scroll.scrollTop) {
      scroll.scrollTop = top;
    } else if (bottom > scroll.scrollTop + viewport) {
      scroll.scrollTop = bottom - viewport;
    }
  }

  const onScroll = (): void => {
    renderRows();
  };
  scroll.addEventListener('scroll', onScroll);

  const onKeyDown = (event: KeyboardEvent): void => {
    const current = state.selectedPath;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = nextFocusPath(rows, current, event.key === 'ArrowDown' ? 'down' : 'up');
      if (next !== null) {
        options.onSelect(next);
      }
      return;
    }
    if (current === null) {
      return;
    }
    const row = rows.find((item) => item.path === current);
    if (row === undefined) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (row.kind === 'dir') {
        options.onToggle(row.path);
      } else if (row.kind === 'file') {
        options.onSelect(row.path);
      }
      return;
    }
    if (event.key === 'ArrowRight' && row.kind === 'dir' && !row.expanded) {
      event.preventDefault();
      options.onToggle(row.path);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.kind === 'dir' && row.expanded) {
        options.onToggle(row.path);
        return;
      }
      const index = rows.findIndex((item) => item.path === current);
      const parent = rows
        .slice(0, index)
        .reverse()
        .find((item) => item.kind === 'dir' && item.depth < row.depth);
      if (parent !== undefined) {
        options.onSelect(parent.path);
      }
    }
  };
  scroll.addEventListener('keydown', onKeyDown);

  render();

  return {
    update(next: FileTreeState) {
      state = next;
      render();
      const selected = rows.find((row) => row.selected);
      if (selected !== undefined) {
        scrollRowIntoView(selected);
      }
    },
    destroy() {
      scroll.removeEventListener('scroll', onScroll);
      scroll.removeEventListener('keydown', onKeyDown);
      container.replaceChildren();
      container.classList.remove('pn-tree');
    },
  };
}
