/**
 * 左侧栏：品牌态极简结构 —— 返回、新建任务、导航区、工具区、项目区。
 * 项目行单击选中、箭头展开会话；四个项目操作图标均有真实行为。
 * 作者：Sam（@sam）
 */
import type { PageId, SessionSummary, WorkbenchState } from '../types.js';
import { t } from '../i18n.js';
import { el, icon, type IconName } from './primitives.js';

export interface SidebarHandlers {
  readonly onPage: (page: PageId) => void;
  readonly onNewTask: () => void;
  readonly onBack: () => void;
  readonly onPickProject: () => void;
  readonly onToggleFilter: () => void;
  readonly onFilter: (value: string) => void;
  readonly onRefresh: () => void;
  readonly onCollapse: (collapsed: boolean) => void;
  readonly onSelectProject: (projectId: string) => void;
  readonly onToggleProject: (projectId: string) => void;
  readonly onSelectSession: (taskId: string) => void;
  readonly onPalette: () => void;
}

export interface SidebarView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
}

const PRIMARY_NAV: readonly { page: PageId; label: string; icon: IconName }[] = [
  { page: 'workbench', label: t('nav.workbench'), icon: 'grid' },
  { page: 'plugins', label: t('nav.plugins'), icon: 'plugin' },
  { page: 'automations', label: t('nav.automations'), icon: 'bolt' },
  { page: 'templates', label: t('nav.templates'), icon: 'template' },
  { page: 'artifacts', label: t('nav.artifacts'), icon: 'box' },
];

const TOOL_NAV: readonly { page: PageId; label: string; icon: IconName }[] = [
  { page: 'diff', label: t('nav.diff'), icon: 'diff' },
  { page: 'terminal', label: t('nav.terminal'), icon: 'terminal' },
  { page: 'settings', label: t('nav.settings'), icon: 'settings' },
  // 账户固定在设置之后
  { page: 'account', label: t('nav.account'), icon: 'user' },
];

export function createSidebar(handlers: SidebarHandlers): SidebarView {
  const element = el('aside', { className: 'pc-sidebar', attrs: { 'aria-label': t('nav.aria') } });

  const top = el('div', { className: 'pc-sidebar__top' });
  const back = el('button', {
    className: 'pc-sidebar__back',
    attrs: { type: 'button', 'aria-label': '返回工作台', title: '返回工作台' },
  });
  back.append(icon('back', 'pc-icon'));
  back.addEventListener('click', handlers.onBack);

  const newTask = el('button', {
    className: 'pc-newtask',
    attrs: { type: 'button', 'aria-keyshortcuts': 'Meta+N' },
  });
  newTask.append(
    icon('plus', 'pc-icon pc-icon--inline'),
    el('span', { className: 'pc-newtask__label', text: t('sidebar.newTask') }),
    el('span', { className: 'pc-newtask__key', text: t('sidebar.newTask.key') }),
  );
  newTask.addEventListener('click', handlers.onNewTask);
  top.append(back, newTask);

  const primaryNav = el('nav', { className: 'pc-navlist', attrs: { 'aria-label': t('nav.aria') } });
  const navButtons = new Map<PageId, HTMLButtonElement>();
  for (const item of PRIMARY_NAV) {
    const button = navRow(item.page, item.label, item.icon, handlers.onPage);
    navButtons.set(item.page, button);
    primaryNav.append(button);
  }

  const toolNav = el('nav', {
    className: 'pc-navlist pc-navlist--tools',
    attrs: { 'aria-label': t('nav.tools') },
  });
  for (const item of TOOL_NAV) {
    const button = navRow(item.page, item.label, item.icon, handlers.onPage);
    navButtons.set(item.page, button);
    toolNav.append(button);
  }

  /* 项目区：标题 + 四个图标操作 */
  const section = el('section', {
    className: 'pc-projects',
    attrs: { 'aria-label': t('sidebar.projects') },
  });
  const sectionHead = el('div', { className: 'pc-projects__head' });
  const sectionTitle = el('h2', { className: 'pc-projects__title', text: t('sidebar.projects') });
  const tools = el('div', { className: 'pc-projects__tools' });

  const addProject = projectTool('plus', t('sidebar.projects.new'), handlers.onPickProject);
  const filterTool = projectTool('filter', t('sidebar.projects.filter'), handlers.onToggleFilter);
  const refreshTool = projectTool('refresh', t('sidebar.projects.refresh'), handlers.onRefresh);
  const collapseTool = projectTool('collapse', t('sidebar.projects.collapse'), () => {
    handlers.onCollapse(!element.classList.contains('pc-sidebar--collapsed'));
  });
  tools.append(addProject, filterTool, refreshTool, collapseTool);
  sectionHead.append(sectionTitle, tools);

  const filterRow = el('div', { className: 'pc-projects__filter' });
  const filterInput = el('input', {
    className: 'pc-input pc-projects__filterinput',
    attrs: {
      type: 'search',
      placeholder: t('sidebar.filter.placeholder'),
      'aria-label': t('sidebar.projects.filter'),
    },
  });
  filterInput.addEventListener('input', () => handlers.onFilter(filterInput.value));
  filterRow.append(icon('search', 'pc-icon pc-icon--tiny'), filterInput);
  filterRow.hidden = true;

  const body = el('div', { className: 'pc-projects__body' });
  section.append(sectionHead, filterRow, body);

  const footer = el('div', { className: 'pc-sidebar__foot' });
  const statusDot = el('span', { className: 'pc-foot__dot', attrs: { 'aria-hidden': 'true' } });
  const statusText = el('span', { className: 'pc-foot__text' });
  const paletteButton = el('button', {
    className: 'pc-foot__key',
    attrs: { type: 'button', 'aria-label': '打开命令面板', title: '⌘K 命令面板' },
    text: '⌘K',
  });
  paletteButton.addEventListener('click', handlers.onPalette);
  footer.append(statusDot, statusText, paletteButton);

  /* 品牌行：产品名 + 版本标记，纯文字，不放 logo（侧栏不放标记，见 report §12.6） */
  const brandRow = el('div', { className: 'pc-brandrow' });
  brandRow.append(
    el('span', { className: 'pc-brandrow__name', text: t('app.name') }),
    el('span', { className: 'pc-brandrow__badge', text: t('sidebar.brand.badge') }),
  );

  element.append(brandRow, top, primaryNav, toolNav, section, footer);

  let lastRenderKey = '';
  let lastPage: PageId | null = null;

  function update(state: WorkbenchState): void {
    const filtered = filterProjects(state);
    const key = JSON.stringify({
      projects: filtered.map((project) => project.projectId),
      expanded: state.expandedProjectIds,
      active: state.activeProjectId,
      sessions: state.sessions.map((session) => [
        session.taskId,
        session.state,
        session.title,
        session.updatedAt,
      ]),
      collapsed: state.projectsCollapsed,
      menu: state.composer.openMenu,
      filter: state.projectFilter,
      source: state.dataSource,
      available: state.channelAvailable,
      activeTask: state.activeTaskId,
    });
    if (key !== lastRenderKey || lastPage !== state.page) {
      lastRenderKey = key;
      renderProjects(state, filtered);
    }
    if (lastPage !== state.page) {
      lastPage = state.page;
      for (const [page, button] of navButtons) {
        const active = page === state.page || (page === 'workbench' && state.page === 'chat');
        button.classList.toggle('pc-navlist__item--active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      }
    }
    element.classList.toggle('pc-sidebar--collapsed', state.projectsCollapsed);
    collapseTool.setAttribute(
      'aria-label',
      state.projectsCollapsed ? t('sidebar.projects.expand') : t('sidebar.projects.collapse'),
    );
    filterRow.hidden = state.composer.openMenu !== 'projectFilter';
    if (!filterRow.hidden && document.activeElement !== filterInput) {
      filterInput.focus({ preventScroll: true });
    }
    if (document.activeElement !== filterInput && filterInput.value !== state.projectFilter) {
      filterInput.value = state.projectFilter;
    }
    statusText.textContent =
      state.dataSource === 'demo'
        ? t('status.demo')
        : state.channelAvailable
          ? t('status.connection.ok')
          : t('status.connection.offline');
    statusDot.className = `pc-foot__dot pc-foot__dot--${state.dataSource === 'demo' ? 'demo' : state.channelAvailable ? 'ok' : 'offline'}`;
  }

  function renderProjects(
    state: WorkbenchState,
    filtered: readonly WorkbenchState['projects'][number][],
  ): void {
    body.replaceChildren();
    if (filtered.length === 0) {
      const empty = el('p', { className: 'pc-projects__empty', text: t('sidebar.projects.empty') });
      if (!state.channelAvailable && state.dataSource === 'host') {
        empty.textContent = t('error.offline.body');
      }
      body.append(empty);
      return;
    }
    for (const project of filtered) {
      const expanded = state.expandedProjectIds.includes(project.projectId);
      const active = state.activeProjectId === project.projectId;
      const row = el('div', { className: `pc-project${active ? ' pc-project--active' : ''}` });
      const toggle = el('button', {
        className: 'pc-project__toggle',
        attrs: {
          type: 'button',
          'aria-label': expanded ? `收起 ${project.name} 的会话` : `展开 ${project.name} 的会话`,
          'aria-expanded': String(expanded),
        },
      });
      toggle.append(icon(expanded ? 'chevron-down' : 'chevron-right', 'pc-icon pc-icon--tiny'));
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        handlers.onToggleProject(project.projectId);
      });
      const main = el('button', {
        className: 'pc-project__main',
        attrs: { type: 'button' },
      });
      main.append(
        icon('box', 'pc-icon pc-icon--inline'),
        el('span', { className: 'pc-project__name', text: project.name }),
      );
      main.addEventListener('click', () => handlers.onSelectProject(project.projectId));
      row.append(toggle, main);
      body.append(row);

      if (!expanded) continue;
      const sessions = state.sessions.filter((session) => session.projectId === project.projectId);
      const list = el('div', { className: 'pc-sessions' });
      if (sessions.length === 0) {
        list.append(
          el('p', { className: 'pc-sessions__empty', text: t('sidebar.sessions.empty') }),
        );
      }
      for (const session of sessions) {
        list.append(
          sessionRow(session, state.activeTaskId === session.taskId, handlers.onSelectSession),
        );
      }
      body.append(list);
    }
  }

  return {
    element,
    update,
  };
}

function filterProjects(state: WorkbenchState): readonly WorkbenchState['projects'][number][] {
  const keyword = state.projectFilter.trim().toLowerCase();
  if (keyword.length === 0) return state.projects;
  return state.projects.filter((project) => {
    const sessions = state.sessions.filter((session) => session.projectId === project.projectId);
    return (
      project.name.toLowerCase().includes(keyword) ||
      sessions.some((session) => session.title.toLowerCase().includes(keyword))
    );
  });
}

function navRow(
  page: PageId,
  label: string,
  iconName: IconName,
  onPage: (page: PageId) => void,
): HTMLButtonElement {
  const button = el('button', { className: 'pc-navlist__item', attrs: { type: 'button' } });
  button.append(icon(iconName, 'pc-icon pc-icon--nav'), el('span', { text: label }));
  button.addEventListener('click', () => onPage(page));
  return button;
}

function projectTool(iconName: IconName, label: string, onClick: () => void): HTMLButtonElement {
  const button = el('button', {
    className: 'pc-projects__tool',
    attrs: { type: 'button', 'aria-label': label, title: label },
  });
  button.append(icon(iconName, 'pc-icon pc-icon--tiny'));
  button.addEventListener('click', onClick);
  return button;
}

function sessionRow(
  session: SessionSummary,
  active: boolean,
  onSelect: (taskId: string) => void,
): HTMLButtonElement {
  const button = el('button', {
    className: `pc-session${active ? ' pc-session--active' : ''}`,
    attrs: { type: 'button' },
  });
  const dot = el('span', {
    className: `pc-session__dot pc-session__dot--${session.state.toLowerCase()}`,
    attrs: { 'aria-hidden': 'true' },
  });
  button.append(
    dot,
    el('span', { className: 'pc-session__title', text: session.title }),
    el('span', { className: 'pc-session__meta', text: t(`state.${session.state}`) }),
  );
  button.addEventListener('click', () => onSelect(session.taskId));
  return button;
}
