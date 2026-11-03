/**
 * 页面装配：工作台（空状态 / 对话 + 任务面板）、只读面板。
 * 空状态与对话共用同一个主元素，避免两套输入器争抢焦点。
 * 作者：Sam（@sam）
 */
import type { PageId, WorkbenchState } from '../types.js';
import { activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { createConversationView } from './conversation-view.js';
import { createEmptyState } from './empty-state.js';
import type { PageHandlers } from './handlers.js';
import { logoMark } from './brand-mark.js';
import { button, el, icon, stateBadge } from './primitives.js';
import { createTaskPanel } from './task-panel-view.js';

export interface WorkbenchPageView {
  readonly element: HTMLElement;
  readonly conversation: ReturnType<typeof createConversationView>;
  readonly hero: ReturnType<typeof createEmptyState>;
  update(state: WorkbenchState): void;
  focus(): void;
}

export function createWorkbenchPage(handlers: PageHandlers): WorkbenchPageView {
  const element = el('section', {
    className: 'pc-workbench',
    attrs: { 'aria-label': t('workbench.title') },
  });

  const hero = createEmptyState(handlers);
  const conversation = createConversationView(handlers);
  const taskPanel = createTaskPanel({ onRevoke: handlers.onRevokePreauth });

  const work = el('div', { className: 'pc-work' });
  work.append(conversation.element, taskPanel.element);
  element.append(hero.element, work);

  return {
    element,
    conversation,
    hero,
    update(state: WorkbenchState) {
      const hasTask = activeTask(state) !== null;
      hero.element.hidden = hasTask;
      work.hidden = !hasTask;
      if (hasTask) {
        conversation.update(state);
        taskPanel.update(state);
      } else {
        hero.update(state);
      }
    },
    focus() {
      if (!work.hidden) conversation.focus();
      else hero.focus();
    },
  };
}

export interface PanelHandlers {
  readonly onTemplate: (prompt: string) => void;
  readonly onSettings: () => void;
  readonly onRefresh: () => void;
  readonly onSelectSession: (taskId: string) => void;
}

export interface PanelView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
}

const TEMPLATES: readonly { title: string; desc: string; prompt: string }[] = [
  {
    title: '梳理项目结构',
    desc: '输出目录树与关键入口，标出最值得先读的文件。',
    prompt: '梳理这个项目的目录结构与关键入口，列出最值得先读的 5 个文件，并说明原因。',
  },
  {
    title: '补全单元测试',
    desc: '为新增模块补最小可回归的测试。',
    prompt: '为当前改动补最小可回归的单元测试，先列出缺口，再给出测试文件。',
  },
  {
    title: '生成变更说明',
    desc: '把改动整理成可评审的说明与验收点。',
    prompt: '把当前改动整理成可评审的变更说明，包含动机、影响面与验收点。',
  },
  {
    title: '排查构建失败',
    desc: '定位失败根因，给出最小修复。',
    prompt: '排查最近的构建失败，定位根因并给出最小修复方案，不要顺手重构。',
  },
];

export function createPanelPage(
  page: Extract<PageId, 'plugins' | 'automations' | 'templates' | 'artifacts'>,
  handlers: PanelHandlers,
): PanelView {
  const element = el('section', {
    className: 'pc-panel',
    attrs: { 'aria-label': t(`panel.${page}.title`) },
  });
  const head = el('header', { className: 'pc-panel__head' });
  head.append(
    el('h1', { className: 'pc-panel__title', text: t(`panel.${page}.title`) }),
    el('p', { className: 'pc-panel__sub', text: t(`panel.${page}.body`) }),
  );
  const body = el('div', { className: 'pc-panel__body' });
  element.append(head, body);

  const refresh = button(t('common.retry'), {
    variant: 'secondary',
    size: 'sm',
    onClick: handlers.onRefresh,
  });
  const settings = button(t('nav.settings'), {
    variant: 'secondary',
    size: 'sm',
    onClick: handlers.onSettings,
  });

  function update(state: WorkbenchState): void {
    body.replaceChildren();
    if (page === 'templates') {
      const grid = el('div', { className: 'pc-panel__list' });
      for (const template of TEMPLATES) {
        const row = el('button', { className: 'pc-panel__row', attrs: { type: 'button' } });
        row.append(
          icon('template', 'pc-icon pc-icon--inline'),
          el('span', { className: 'pc-panel__rowmain' }),
          icon('arrow-right', 'pc-icon pc-icon--tiny'),
        );
        const main = row.querySelector('.pc-panel__rowmain');
        if (main !== null) {
          main.append(el('strong', { text: template.title }), el('span', { text: template.desc }));
        }
        row.addEventListener('click', () => handlers.onTemplate(template.prompt));
        grid.append(row);
      }
      body.append(grid);
      return;
    }

    if (page === 'artifacts') {
      // 产物按当前项目归属统计，避免把其他项目的已完成会话混入
      const completed = state.sessions.filter(
        (session) => session.state === 'W-SETTLED' && session.projectId === state.activeProjectId,
      );
      if (completed.length === 0) {
        body.append(el('div', { className: 'pc-panel__empty' }));
        const empty = body.querySelector('.pc-panel__empty');
        if (empty !== null) {
          empty.append(
            logoMark('pc-logo pc-logo--sm'),
            el('p', { text: '还没有已完成的产物。' }),
            el('p', { className: 'pc-panel__note', text: t('panel.placeholder.note') }),
          );
        }
        return;
      }
      const list = el('div', { className: 'pc-panel__list' });
      for (const session of completed) {
        const row = el('button', { className: 'pc-panel__row', attrs: { type: 'button' } });
        row.append(
          icon('file', 'pc-icon pc-icon--inline'),
          el('span', { className: 'pc-panel__rowmain' }),
          stateBadge(session.state),
        );
        const main = row.querySelector('.pc-panel__rowmain');
        if (main !== null) {
          main.append(
            el('strong', { text: session.title }),
            el('span', { text: session.projectId }),
          );
        }
        row.addEventListener('click', () => handlers.onSelectSession(session.taskId));
        list.append(row);
      }
      body.append(list);
      return;
    }

    const unavailable = el('div', { className: 'pc-unavailable' });
    unavailable.append(
      icon('alert', 'pc-icon'),
      el('h2', { text: t('panel.unavailable') }),
      el('p', {
        text:
          page === 'plugins'
            ? '插件清单需要宿主提供只读插件目录通道；K1 尚未提供，当前仅保留入口。'
            : '自动化调度需要宿主提供调度通道；K1 尚未提供，当前仅保留入口。',
      }),
      el('div', { className: 'pc-unavailable__actions' }),
    );
    const actions = unavailable.querySelector('.pc-unavailable__actions');
    if (actions !== null) actions.append(refresh, settings);
    body.append(unavailable);
  }

  return { element, update };
}
