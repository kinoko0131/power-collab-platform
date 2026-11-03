/**
 * 空状态工作台：居中大标题 + 固定宽度输入器 + 工作区行 + 快捷胶囊。
 * 不做插画、不加渐变；留白与发丝线承担层级。
 * 作者：Sam（@sam）
 */
import type { WorkbenchState } from '../types.js';
import { t } from '../i18n.js';
import { logoMark } from './brand-mark.js';
import { createComposer, quickActions, workspaceRow, type ComposerView } from './composer.js';
import type { PageHandlers } from './handlers.js';
import { el } from './primitives.js';

export interface EmptyStateView {
  readonly element: HTMLElement;
  readonly composer: ComposerView;
  update(state: WorkbenchState): void;
  focus(): void;
}

export function createEmptyState(handlers: PageHandlers): EmptyStateView {
  const element = el('section', {
    className: 'pc-hero',
    attrs: { 'aria-label': t('workbench.title') },
  });
  const title = el('h1', { className: 'pc-hero__title', text: t('empty.title') });
  const stack = el('div', { className: 'pc-hero__stack' });

  const composer = createComposer({
    onDraft: handlers.onDraft,
    onSend: handlers.onSend,
    onStop: handlers.onStop,
    onAttach: handlers.onAttach,
    onRemoveAttachment: handlers.onRemoveAttachment,
    onPermission: handlers.onPermission,
    onModel: handlers.onModel,
    onMenu: handlers.onMenu,
    onWorkspace: handlers.onWorkspace,
    onNotice: handlers.onNotice,
  });

  const workspace = el('div', { className: 'pc-hero__workspace' });
  const workspaceButton = workspaceRow(null, handlers.onWorkspace);
  workspace.append(workspaceButton);

  const quick = quickActions(handlers.onQuick);

  stack.append(composer.element, workspace, quick);
  // 首屏唯一的品牌元素：28px 标记，位于标题上方，不与插画叠加
  element.append(logoMark('pc-logo pc-logo--sm pc-hero__brand'), title, stack);

  return {
    element,
    composer,
    update(state: WorkbenchState) {
      composer.update(state);
      const label = workspaceButton.querySelector('.pc-workspace__label');
      if (label !== null) {
        label.textContent = state.composer.workspacePath ?? t('empty.workspace');
      }
    },
    focus() {
      composer.focus();
    },
  };
}
