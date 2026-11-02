/**
 * 编辑器区域渲染：标签栏、面包屑、空态/加载态/错误态与只读提示。
 *
 * Monaco 本体不在此处引入：`onHostReady` 把挂载点交给 editor-host 适配层，
 * 便于在无打包器环境下降级为占位视图。
 *
 * 作者：Sam（@sam）
 */
import {
  breadcrumbsForPath,
  type Breadcrumb,
  type EditorPaneView,
  type EditorTab,
  type EditorTabsState,
} from './editor-view-model.js';

export interface EditorTabsViewLabels {
  readonly closeTab: (path: string) => string;
  readonly unsaved: string;
  readonly readOnly: string;
}

export interface EditorTabsViewOptions {
  readonly labels: EditorTabsViewLabels;
  readonly onActivate: (path: string) => void;
  readonly onClose: (path: string) => void;
}

export interface EditorTabsView {
  update(state: EditorTabsState): void;
  destroy(): void;
}

export function createEditorTabsView(
  container: HTMLElement,
  options: EditorTabsViewOptions,
): EditorTabsView {
  container.classList.add('pn-tabs');
  container.setAttribute('role', 'tablist');

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.dataset['role'] !== 'tab') {
      return;
    }
    const path = target.dataset['path'];
    if (path !== undefined) {
      event.preventDefault();
      options.onActivate(path);
    }
  };
  container.addEventListener('keydown', onKeyDown);

  return {
    update(state) {
      const items = state.tabs.map((tab) => renderTab(tab, state.activePath === tab.path, options));
      if (items.length === 0) {
        container.hidden = true;
        container.replaceChildren();
        return;
      }
      container.hidden = false;
      container.replaceChildren(...items);
    },
    destroy() {
      container.removeEventListener('keydown', onKeyDown);
      container.replaceChildren();
      container.classList.remove('pn-tabs');
    },
  };
}

function renderTab(
  tab: EditorTab,
  active: boolean,
  options: EditorTabsViewOptions,
): HTMLDivElement {
  const element = document.createElement('div');
  element.className = `pn-tab${active ? ' is-active' : ''}`;
  element.dataset['role'] = 'tab';
  element.dataset['path'] = tab.path;
  element.tabIndex = active ? 0 : -1;
  element.setAttribute('role', 'tab');
  element.setAttribute('aria-selected', String(active));
  element.title = tab.path;

  const name = document.createElement('span');
  name.className = 'pn-tab__name';
  name.textContent = tab.name;
  element.append(name);

  if (tab.readOnly) {
    const lock = document.createElement('span');
    lock.className = 'pn-tab__flag';
    lock.textContent = 'RO';
    lock.title = options.labels.readOnly;
    element.append(lock);
  }
  if (tab.dirty) {
    const dot = document.createElement('span');
    dot.className = 'pn-tab__dirty';
    dot.title = options.labels.unsaved;
    dot.setAttribute('aria-label', options.labels.unsaved);
    element.append(dot);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'pn-tab__close';
  close.textContent = '×';
  close.setAttribute('aria-label', options.labels.closeTab(tab.path));
  close.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onClose(tab.path);
  });

  element.addEventListener('click', () => {
    options.onActivate(tab.path);
  });
  element.append(close);
  return element;
}

export interface BreadcrumbsView {
  update(filePath: string | null): void;
  destroy(): void;
}

export function createBreadcrumbsView(container: HTMLElement): BreadcrumbsView {
  container.className = 'pn-breadcrumbs';
  container.setAttribute('role', 'navigation');
  return {
    update(filePath) {
      if (filePath === null) {
        container.replaceChildren();
        container.hidden = true;
        return;
      }
      container.hidden = false;
      const items = renderBreadcrumbs(filePath);
      container.replaceChildren(...items);
    },
    destroy() {
      container.replaceChildren();
    },
  };
}

function renderBreadcrumbs(filePath: string): HTMLElement[] {
  const crumbs: Breadcrumb[] = breadcrumbsForPath(filePath);
  const elements: HTMLElement[] = [];
  crumbs.forEach((crumb, index) => {
    if (index > 0) {
      const separator = document.createElement('span');
      separator.className = 'pn-breadcrumbs__sep';
      separator.textContent = '/';
      elements.push(separator);
    }
    const item = document.createElement('span');
    item.className = 'pn-breadcrumbs__item';
    item.textContent = crumb.label;
    item.title = crumb.path;
    if (index === crumbs.length - 1) {
      item.classList.add('is-current');
      item.setAttribute('aria-current', 'page');
    }
    elements.push(item);
  });
  return elements;
}

export interface EditorPaneLabels {
  readonly emptyTitle: string;
  readonly emptyHint: string;
  readonly loading: string;
  readonly error: (code: string) => string;
  readonly readOnly: string;
  readonly reason: (code: string) => string;
  readonly warning: (code: string) => string;
}

export interface EditorPolicyView {
  readonly readOnly: boolean;
  readonly reasons: readonly string[];
  readonly warnings: readonly string[];
}

export interface EditorPaneViewOptions {
  readonly labels: EditorPaneLabels;
  /** 挂载点就绪回调；每次 ready 渲染都会回调，调用方需按 path 复用 Monaco 实例 */
  readonly onHostReady?: (host: HTMLElement, path: string) => void;
}

export interface EditorPaneController {
  update(view: EditorPaneView, policy: EditorPolicyView | null): void;
  destroy(): void;
}

export function createEditorPaneView(
  container: HTMLElement,
  options: EditorPaneViewOptions,
): EditorPaneController {
  container.classList.add('pn-editor');

  return {
    update(view, policy) {
      container.replaceChildren();
      if (view.kind === 'empty') {
        container.append(renderEmptyState(options.labels));
        return;
      }
      if (view.kind === 'loading') {
        container.append(renderLoadingState(options.labels));
        return;
      }
      if (view.kind === 'error') {
        container.append(renderErrorState(view.code, options.labels));
        return;
      }

      if (policy !== null && (policy.readOnly || policy.warnings.length > 0)) {
        container.append(renderPolicyBanner(policy, options.labels));
      }
      const host = document.createElement('div');
      host.className = 'pn-editor__host';
      container.append(host);
      options.onHostReady?.(host, view.path);
    },
    destroy() {
      container.replaceChildren();
      container.classList.remove('pn-editor');
    },
  };
}

function renderEmptyState(labels: EditorPaneLabels): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'pn-editor__empty';
  const title = document.createElement('p');
  title.className = 'pn-editor__empty-title';
  title.textContent = labels.emptyTitle;
  const hint = document.createElement('p');
  hint.className = 'pn-editor__empty-hint';
  hint.textContent = labels.emptyHint;
  wrapper.append(title, hint);
  return wrapper;
}

function renderLoadingState(labels: EditorPaneLabels): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'pn-editor__loading';
  wrapper.setAttribute('aria-busy', 'true');
  wrapper.setAttribute('aria-label', labels.loading);
  for (let index = 0; index < 6; index += 1) {
    const line = document.createElement('div');
    line.className = 'pn-editor__skeleton';
    line.style.width = `${40 + (index % 3) * 15}%`;
    wrapper.append(line);
  }
  return wrapper;
}

function renderErrorState(code: string, labels: EditorPaneLabels): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'pn-editor__error';
  wrapper.setAttribute('role', 'alert');
  const text = document.createElement('p');
  text.textContent = labels.error(code);
  wrapper.append(text);
  return wrapper;
}

function renderPolicyBanner(policy: EditorPolicyView, labels: EditorPaneLabels): HTMLDivElement {
  const banner = document.createElement('div');
  banner.className = `pn-banner${policy.readOnly ? ' is-readonly' : ' is-warning'}`;
  banner.setAttribute('role', 'status');
  if (policy.readOnly) {
    const title = document.createElement('span');
    title.className = 'pn-banner__title';
    title.textContent = labels.readOnly;
    banner.append(title);
  }
  for (const reason of policy.reasons) {
    const item = document.createElement('span');
    item.className = 'pn-banner__item';
    item.textContent = labels.reason(reason);
    banner.append(item);
  }
  for (const warning of policy.warnings) {
    const item = document.createElement('span');
    item.className = 'pn-banner__item';
    item.textContent = labels.warning(warning);
    banner.append(item);
  }
  return banner;
}
