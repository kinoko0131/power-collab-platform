/**
 * 工作区文件面板视图：左侧文件树 + 右侧编辑器列。
 *
 * 只在有真实数据时渲染：
 * - 未挂载工作区时不渲染整块（不是空占位）；
 * - 未打开任何标签时不渲染编辑器列。
 *
 * 共享外壳（app-shell / pages / conversation）只做挂载，主体逻辑都在这里。
 * 作者：Sam（@sam）
 */
import {
  createBreadcrumbsView,
  createEditorPaneView,
  createEditorTabsView,
} from '../editor/editor-view.js';
import { resolveEditorPaneView } from '../editor/editor-view-model.js';
import { createFileTreeView } from '../files/file-tree-view.js';
import { t } from './i18n.js';
import type {
  WorkspaceFilesController,
  WorkspaceFilesSnapshot,
} from './workspace-files-controller.js';
import { mountTextEditor, releaseTextEditor, syncTextEditor } from './files/text-editor.js';

export interface WorkspaceFilesPane {
  readonly element: HTMLElement;
  update(snapshot: WorkspaceFilesSnapshot): void;
  destroy(): void;
}

function button(label: string, className: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = label;
  return element;
}

export function createWorkspaceFilesPane(controller: WorkspaceFilesController): WorkspaceFilesPane {
  const element = document.createElement('div');
  element.className = 'pc-files';

  const rail = document.createElement('aside');
  rail.className = 'pc-files__rail';
  const railTitle = document.createElement('p');
  railTitle.className = 'pc-files__title';
  railTitle.textContent = t('files.title');
  const refresh = button('↻', 'pc-files__refresh');
  refresh.title = t('common.retry');
  const railHeader = document.createElement('div');
  railHeader.className = 'pc-files__header';
  railHeader.append(railTitle, refresh);
  const treeHost = document.createElement('div');
  treeHost.className = 'pc-files__tree';
  rail.append(railHeader, treeHost);

  const editor = document.createElement('section');
  editor.className = 'pc-files__editor';
  const tabsHost = document.createElement('div');
  tabsHost.className = 'pc-files__tabs';
  const toolbar = document.createElement('div');
  toolbar.className = 'pc-files__toolbar';
  const crumbsHost = document.createElement('div');
  const stateLabel = document.createElement('span');
  stateLabel.className = 'pc-files__state';
  const save = button(t('editor.save'), 'pc-files__save');
  toolbar.append(crumbsHost, stateLabel, save);
  const conflictHost = document.createElement('div');
  conflictHost.className = 'pc-files__conflict';
  conflictHost.hidden = true;
  const paneHost = document.createElement('div');
  paneHost.className = 'pc-files__pane';
  editor.append(tabsHost, toolbar, conflictHost, paneHost);
  element.append(rail, editor);

  const tree = createFileTreeView(treeHost, {
    labels: {
      empty: t('files.empty'),
      loading: t('files.loading'),
      error: (code) => t('files.error', { code }),
      openDirectory: t('files.title'),
    },
    onToggle: (path) => void controller.toggleDir(path),
    onSelect: (path) => controller.selectPath(path),
  });

  // 共享文件树视图只做键盘交互，这里补鼠标点击（不修改共享模块）
  treeHost.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = target.closest('.pn-tree__row');
    if (!(row instanceof HTMLElement)) return;
    const path = row.dataset['path'];
    const kind = row.dataset['kind'];
    if (path === undefined) return;
    if (kind === 'dir') {
      void controller.toggleDir(path);
      return;
    }
    if (kind === 'file') {
      void controller.openFile(path);
    }
  });

  const tabs = createEditorTabsView(tabsHost, {
    labels: {
      closeTab: (path) => t('editor.close', { path }),
      unsaved: t('editor.unsaved'),
      readOnly: t('editor.readonly'),
    },
    onActivate: (path) => void controller.openFile(path),
    onClose: (path) => {
      controller.closeTab(path);
      releaseTextEditor(path);
    },
  });

  const crumbs = createBreadcrumbsView(crumbsHost);
  const pane = createEditorPaneView(paneHost, {
    labels: {
      emptyTitle: t('editor.empty.title'),
      emptyHint: t('editor.empty.hint'),
      loading: t('editor.loading'),
      error: (code) => t('editor.error', { code }),
      readOnly: t('editor.readonly'),
      reason: (code) => t(`editor.reason.${code}`),
      warning: (code) => t(`editor.warning.${code}`),
    },
    onHostReady: (host, path) => {
      const session = controller.getState().session;
      if (session === null || session.path !== path) return;
      mountTextEditor(host, {
        path,
        content: session.content,
        readOnly: session.readOnly,
        onChange: (content) => controller.editContent(content),
        onSave: () => void controller.save(),
      });
    },
  });

  save.addEventListener('click', () => void controller.save());
  refresh.addEventListener('click', () => void controller.refreshRoot());

  let lastPaneSignature: string | null = null;
  let lastConflictKey: string | null = null;

  const renderConflict = (snapshot: WorkspaceFilesSnapshot): void => {
    const session = snapshot.session;
    const conflict = session?.conflict ?? null;
    if (session === null || conflict === null) {
      conflictHost.hidden = true;
      conflictHost.replaceChildren();
      lastConflictKey = null;
      return;
    }
    const key = `${session.path}:${conflict.diskSha256 ?? 'missing'}:${String(conflict.exists)}`;
    if (key === lastConflictKey) return;
    lastConflictKey = key;
    const title = document.createElement('p');
    title.className = 'pc-files__conflict-title';
    title.textContent = t('editor.conflict.title');
    const body = document.createElement('p');
    body.className = 'pc-files__conflict-body';
    // 显示磁盘真实哈希前缀，证明冲突来自真实文件而不是本地推断
    const disk = conflict.exists ? `sha256:${conflict.diskSha256 ?? '?'}` : t('common.off');
    body.textContent = `${t('editor.conflict.body')}（${disk}）`;
    const reload = button(t('editor.conflict.reload'), 'pc-files__action');
    reload.addEventListener('click', () => void controller.reloadFromDisk());
    const overwrite = button(t('editor.conflict.overwrite'), 'pc-files__action is-danger');
    overwrite.addEventListener('click', () => {
      controller.keepMine();
      void controller.save({ overwrite: true });
    });
    const keep = button(t('editor.conflict.keep'), 'pc-files__action');
    keep.addEventListener('click', () => controller.keepMine());
    const actions = document.createElement('div');
    actions.className = 'pc-files__conflict-actions';
    actions.append(reload, keep, overwrite);
    conflictHost.replaceChildren(title, body, actions);
    conflictHost.hidden = false;
  };

  return {
    element,
    update(snapshot) {
      const attached = snapshot.workspaceId !== null;
      rail.hidden = !attached;
      element.hidden = !attached;
      if (!attached) return;

      railTitle.textContent =
        snapshot.rootPath === null
          ? t('files.title')
          : `${t('files.title')} · ${snapshot.rootPath}`;
      refresh.disabled = snapshot.attaching;
      tree.update(snapshot.tree);

      const session = snapshot.session;
      const hasTabs = snapshot.tabs.tabs.length > 0;
      editor.hidden = !hasTabs;
      tabs.update(snapshot.tabs);
      crumbs.update(session?.path ?? null);

      if (snapshot.loadingPath !== null) stateLabel.textContent = t('editor.loading');
      else if (snapshot.saving) stateLabel.textContent = t('editor.saving');
      else if (snapshot.saveError !== null) {
        stateLabel.textContent = t('editor.saveError', { code: snapshot.saveError });
      } else if (session !== null) {
        stateLabel.textContent =
          session.phase === 'dirty' || session.phase === 'conflict'
            ? t('editor.unsaved')
            : t('editor.saved');
      } else stateLabel.textContent = '';

      save.disabled =
        session === null ||
        session.readOnly ||
        !(session.phase === 'dirty' || session.phase === 'conflict');
      save.hidden = !hasTabs;

      const view = resolveEditorPaneView({
        activePath: snapshot.tabs.activePath,
        loadingPath: snapshot.loadingPath,
        error: snapshot.openError,
      });
      const policy =
        session === null
          ? null
          : {
              readOnly: session.readOnly,
              reasons: session.readOnlyReasons,
              warnings: session.warnings,
            };
      const signature =
        view.kind === 'empty'
          ? 'empty'
          : `${view.kind}:${'path' in view ? view.path : ''}:${'code' in view ? view.code : ''}:${
              policy?.readOnly === true ? 'ro' : 'rw'
            }:${policy?.reasons.join(',') ?? ''}:${policy?.warnings.join(',') ?? ''}`;
      if (signature !== lastPaneSignature) {
        lastPaneSignature = signature;
        pane.update(view, policy);
      }
      // 冲突后「重新加载」会替换缓冲区内容但不改变签名，需显式同步
      if (session !== null && view.kind === 'ready') {
        syncTextEditor(session.path, session.content, session.readOnly);
      }
      renderConflict(snapshot);
    },
    destroy() {
      tree.destroy();
      tabs.destroy();
      crumbs.destroy();
      pane.destroy();
      element.remove();
    },
  };
}
