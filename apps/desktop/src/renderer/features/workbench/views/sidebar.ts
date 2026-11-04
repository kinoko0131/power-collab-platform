/**
 * 左侧栏：新建任务、四项主导航、项目区与底部用户态。
 * 「我的产物」没有真实数据源，入口已移除，不做空态页。
 * 终端与变更审阅改为对话伴随视图，不再占独立导航行。
 * 用户态把「账户 / 设置 / 命令面板」收进一个头像按钮的弹出菜单，
 * 连接状态降级为头像角标，不再单占一行；点击外部或 Esc 关闭，Esc 后焦点回到触发按钮。
 * 作者：Sam（@sam）
 */
import type { PageId, SessionSummary, WorkbenchState } from '../types.js';
import { t } from '../i18n.js';
import { el, icon, type IconName } from './primitives.js';

export interface SidebarHandlers {
  readonly onPage: (page: PageId) => void;
  readonly onNewTask: () => void;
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
  /** 当前登录人姓名；缺省时只显示头像，不填充“未登录用户”之类的假值 */
  setAccount(name: string | null): void;
}

const PRIMARY_NAV: readonly { page: PageId; label: string; icon: IconName }[] = [
  { page: 'workbench', label: t('nav.workbench'), icon: 'grid' },
  { page: 'plugins', label: t('nav.plugins'), icon: 'plugin' },
  { page: 'automations', label: t('nav.automations'), icon: 'bolt' },
  { page: 'templates', label: t('nav.templates'), icon: 'template' },
];

export function createSidebar(handlers: SidebarHandlers): SidebarView {
  const element = el('aside', { className: 'pc-sidebar', attrs: { 'aria-label': t('nav.aria') } });

  const top = el('div', { className: 'pc-sidebar__top' });
  const newTask = el('button', {
    className: 'pc-newtask',
    attrs: { type: 'button', 'aria-keyshortcuts': 'Meta+N' },
  });
  // 快捷键仍可用，但不再在按钮里常驻第二层提示
  newTask.append(
    icon('plus', 'pc-icon pc-icon--inline'),
    el('span', { className: 'pc-newtask__label', text: t('sidebar.newTask') }),
  );
  newTask.addEventListener('click', handlers.onNewTask);
  top.append(newTask);

  const primaryNav = el('nav', { className: 'pc-navlist', attrs: { 'aria-label': t('nav.aria') } });
  const navButtons = new Map<PageId, HTMLButtonElement>();
  for (const item of PRIMARY_NAV) {
    const button = navRow(item.page, item.label, item.icon, handlers.onPage);
    navButtons.set(item.page, button);
    primaryNav.append(button);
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

  /* 底部用户态：头像（姓名首字）+ 姓名 + 连接状态点，点击展开二级菜单 */
  const footer = el('div', { className: 'pc-sidebar__foot' });
  const userMenu = el('div', { className: 'pc-usermenu' });
  const trigger = el('button', {
    className: 'pc-usermenu__trigger',
    attrs: {
      type: 'button',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      title: t('sidebar.user.menu'),
    },
  });
  const avatar = el('span', { className: 'pc-usermenu__avatar', attrs: { 'aria-hidden': 'true' } });
  const avatarIcon = icon('user', 'pc-icon pc-icon--tiny');
  const avatarText = el('span', { className: 'pc-usermenu__initial' });
  avatarText.hidden = true;
  const statusDot = el('span', { className: 'pc-usermenu__dot', attrs: { 'aria-hidden': 'true' } });
  avatar.append(avatarIcon, avatarText, statusDot);
  const nameLabel = el('span', { className: 'pc-usermenu__name' });
  nameLabel.hidden = true;
  trigger.append(avatar, nameLabel);

  const menu = el('div', {
    className: 'pc-usermenu__menu',
    attrs: { role: 'menu', 'aria-label': t('sidebar.user.menu') },
  });
  menu.hidden = true;
  const accountItem = menuItem('user', t('nav.account'), () => {
    closeMenu();
    handlers.onPage('account');
    trigger.focus({ preventScroll: true });
  });
  const settingsItem = menuItem('settings', t('nav.settings'), () => {
    closeMenu();
    handlers.onPage('settings');
    trigger.focus({ preventScroll: true });
  });
  const paletteItem = menuItem(
    'search',
    t('sidebar.palette'),
    () => {
      closeMenu();
      handlers.onPalette();
    },
    '⌘K',
  );
  menu.append(accountItem, settingsItem, paletteItem);
  userMenu.append(menu, trigger);
  footer.append(userMenu);

  let menuOpen = false;

  function closeMenu(focusTrigger = false): void {
    menuOpen = false;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    userMenu.classList.remove('pc-usermenu--open');
    if (focusTrigger) trigger.focus({ preventScroll: true });
  }

  function openMenu(): void {
    menuOpen = true;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    userMenu.classList.add('pc-usermenu--open');
    accountItem.focus({ preventScroll: true });
  }

  trigger.addEventListener('click', () => {
    if (menuOpen) closeMenu(true);
    else openMenu();
  });
  userMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menuOpen) {
      event.stopPropagation();
      closeMenu(true);
    }
  });
  // 点击外部关闭；不阻止事件继续冒泡，避免影响其他浮层
  document.addEventListener('pointerdown', (event) => {
    if (!menuOpen) return;
    const target = event.target;
    if (target instanceof Element && target.closest('.pc-usermenu') !== null) return;
    closeMenu();
  });

  /* 品牌行：产品名 + 版本标记，纯文字，不放 logo（侧栏不放标记，见 report §12.6） */
  const brandRow = el('div', { className: 'pc-brandrow' });
  brandRow.append(
    el('span', { className: 'pc-brandrow__name', text: t('app.name') }),
    el('span', { className: 'pc-brandrow__badge', text: t('sidebar.brand.badge') }),
  );

  element.append(brandRow, top, primaryNav, section, footer);

  let lastRenderKey = '';
  let lastPage: PageId | null = null;
  let accountName: string | null = null;
  let statusText = t('status.connection.offline');

  function setAccount(name: string | null): void {
    accountName = name;
    const initial = name === null ? '' : (Array.from(name)[0] ?? '');
    avatarText.textContent = initial;
    avatarText.hidden = initial === '';
    avatarIcon.style.display = initial === '' ? '' : 'none';
    nameLabel.textContent = name ?? '';
    nameLabel.hidden = name === null;
    trigger.classList.toggle('pc-usermenu__trigger--named', name !== null);
    applyTriggerLabel();
  }

  function applyTriggerLabel(): void {
    const label = `${accountName ?? t('sidebar.user.menu')} · ${statusText}`;
    trigger.setAttribute('aria-label', label);
    trigger.title = label;
  }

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
        session.failed === true,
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
      trigger.classList.toggle(
        'pc-usermenu__trigger--active',
        state.page === 'settings' || state.page === 'account',
      );
    }
    element.classList.toggle('pc-sidebar--collapsed', state.projectsCollapsed);
    // 没有项目时，四个图标没有对象可操作；只保留空态里的一个可点入口
    tools.hidden = state.projects.length === 0;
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
    // 连接状态只用一个角标表达，完整语义进按钮的 aria-label / title
    statusText =
      state.dataSource === 'demo'
        ? t('status.demo')
        : state.channelAvailable
          ? t('status.connection.ok')
          : t('status.connection.offline');
    statusDot.className = `pc-usermenu__dot pc-usermenu__dot--${state.dataSource === 'demo' ? 'demo' : state.channelAvailable ? 'ok' : 'offline'}`;
    applyTriggerLabel();
  }

  function renderProjects(
    state: WorkbenchState,
    filtered: readonly WorkbenchState['projects'][number][],
  ): void {
    body.replaceChildren();
    if (filtered.length === 0) {
      // 空态收成一行：能行动时给一个入口，不能行动时只留事实
      if (state.projectFilter.trim() !== '') {
        body.append(
          el('p', { className: 'pc-projects__empty', text: t('sidebar.projects.noMatch') }),
        );
      } else if (!state.channelAvailable && state.dataSource === 'host') {
        body.append(el('p', { className: 'pc-projects__empty', text: t('error.offline.body') }));
      } else {
        const pick = el('button', {
          className: 'pc-projects__empty pc-projects__empty--action',
          attrs: { type: 'button' },
        });
        pick.append(
          icon('plus', 'pc-icon pc-icon--tiny'),
          el('span', { text: t('sidebar.projects.emptyAction') }),
        );
        pick.addEventListener('click', handlers.onPickProject);
        body.append(pick);
      }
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
    setAccount,
  };
}

function menuItem(
  iconName: IconName,
  label: string,
  onClick: () => void,
  key?: string,
): HTMLButtonElement {
  const item = el('button', {
    className: 'pc-usermenu__item',
    attrs: { type: 'button', role: 'menuitem' },
  });
  item.append(
    icon(iconName, 'pc-icon pc-icon--inline'),
    el('span', { className: 'pc-usermenu__label', text: label }),
  );
  if (key !== undefined) item.append(el('kbd', { className: 'pc-usermenu__key', text: key }));
  item.addEventListener('click', onClick);
  return item;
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
    // 失败只在展示层区分：状态点换失败色，工作态仍是“已结束”
    className: `pc-session__dot pc-session__dot--${session.failed === true ? 'failed' : session.state.toLowerCase()}`,
    attrs: { 'aria-hidden': 'true' },
  });
  // 状态文字只在会话顶栏显示一处；侧栏用状态点表达，失败另加一枚短标识（原因在详情）
  button.append(dot, el('span', { className: 'pc-session__title', text: session.title }));
  if (session.failed === true) {
    button.append(el('span', { className: 'pc-session__failed', text: t('session.failed') }));
  }
  button.addEventListener('click', () => onSelect(session.taskId));
  return button;
}
