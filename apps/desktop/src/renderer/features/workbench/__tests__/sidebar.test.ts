// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 左侧栏交互：新建任务、五项导航、项目区四个操作、项目展开与会话恢复。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import { createInitialState } from '../machine.js';
import { createSidebar } from '../views/sidebar.js';
import type { WorkbenchState } from '../types.js';
import { NOW } from './fixtures.js';

function state(): WorkbenchState {
  return {
    ...createInitialState(NOW, true, 'demo'),
    projects: [
      { projectId: 'grid-console', name: '电网调度中台', path: '/work/grid-console' },
      { projectId: 'patrol', name: '配网巡检工具', path: '/work/patrol' },
    ],
    activeProjectId: 'grid-console',
    expandedProjectIds: ['grid-console'],
    sessions: [
      {
        taskId: 'demo-1',
        projectId: 'grid-console',
        title: '梳理调度告警链路',
        state: 'W-SETTLED',
        updatedAt: NOW,
        pendingDecision: 0,
      },
      {
        taskId: 'demo-2',
        projectId: 'grid-console',
        title: '补全巡检报告导出',
        state: 'W-GATE',
        updatedAt: NOW - 1000,
        pendingDecision: 1,
      },
    ],
    activeTaskId: 'demo-1',
  };
}

function handlers() {
  return {
    onPage: vi.fn(),
    onNewTask: vi.fn(),
    onBack: vi.fn(),
    onPickProject: vi.fn(),
    onToggleFilter: vi.fn(),
    onFilter: vi.fn(),
    onRefresh: vi.fn(),
    onCollapse: vi.fn(),
    onSelectProject: vi.fn(),
    onToggleProject: vi.fn(),
    onSelectSession: vi.fn(),
    onPalette: vi.fn(),
  };
}

const byLabel = (root: HTMLElement, label: string): HTMLButtonElement | null =>
  root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

describe('Sidebar', () => {
  beforeEach(() => document.body.replaceChildren());

  it('渲染五项主入口与新建任务快捷键', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update(state());

    const navLabels = Array.from(view.element.querySelectorAll('.pc-navlist__item')).map((node) =>
      node.textContent?.trim(),
    );
    expect(navLabels.slice(0, 5)).toEqual([
      t('nav.workbench'),
      t('nav.plugins'),
      t('nav.automations'),
      t('nav.templates'),
      t('nav.artifacts'),
    ]);

    const newTask = view.element.querySelector<HTMLButtonElement>('.pc-newtask');
    expect(newTask?.textContent).toContain('⌘N');
    newTask?.click();
    expect(h.onNewTask).toHaveBeenCalledTimes(1);
  });

  it('点击导航真实切换页面', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update(state());

    const plugins = Array.from(
      view.element.querySelectorAll<HTMLButtonElement>('.pc-navlist__item'),
    ).find((node) => node.textContent?.trim() === t('nav.plugins'));
    plugins?.click();
    expect(h.onPage).toHaveBeenCalledWith('plugins');

    const settings = Array.from(
      view.element.querySelectorAll<HTMLButtonElement>('.pc-navlist__item'),
    ).find((node) => node.textContent?.trim() === t('nav.settings'));
    settings?.click();
    expect(h.onPage).toHaveBeenCalledWith('settings');
  });

  it('项目区四个图标操作各自触发', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update(state());

    byLabel(view.element, t('sidebar.projects.new'))?.click();
    byLabel(view.element, t('sidebar.projects.filter'))?.click();
    byLabel(view.element, t('sidebar.projects.refresh'))?.click();
    byLabel(view.element, t('sidebar.projects.collapse'))?.click();

    expect(h.onPickProject).toHaveBeenCalledTimes(1);
    expect(h.onToggleFilter).toHaveBeenCalledTimes(1);
    expect(h.onRefresh).toHaveBeenCalledTimes(1);
    expect(h.onCollapse).toHaveBeenCalledWith(true);
  });

  it('筛选输入行按状态显隐并回传关键字', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update(state());

    const row = view.element.querySelector<HTMLElement>('.pc-projects__filter');
    expect(row?.hidden).toBe(true);

    view.update({ ...state(), composer: { ...state().composer, openMenu: 'projectFilter' } });
    expect(row?.hidden).toBe(false);
    const input = view.element.querySelector<HTMLInputElement>('.pc-projects__filterinput');
    if (input !== null) {
      input.value = '配网';
      input.dispatchEvent(new Event('input'));
    }
    expect(h.onFilter).toHaveBeenCalledWith('配网');
  });

  it('项目行选中与箭头展开分别回调', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update(state());

    const main = view.element.querySelector<HTMLButtonElement>(
      '.pc-project--active .pc-project__main',
    );
    main?.click();
    expect(h.onSelectProject).toHaveBeenCalledWith('grid-console');

    byLabel(view.element, '收起 电网调度中台 的会话')?.click();
    expect(h.onToggleProject).toHaveBeenCalledWith('grid-console');
  });

  it('展开后会话行可点击恢复', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update(state());

    const sessions = view.element.querySelectorAll<HTMLButtonElement>('.pc-session');
    expect(sessions.length).toBe(2);
    sessions[0]?.click();
    expect(h.onSelectSession).toHaveBeenCalledWith('demo-1');
    expect(sessions[1]?.textContent).toContain('补全巡检报告导出');
  });

  it('收起后按钮标签切换为展开', () => {
    const h = handlers();
    const view = createSidebar(h);
    document.body.append(view.element);
    view.update({ ...state(), projectsCollapsed: true });

    expect(view.element.classList.contains('pc-sidebar--collapsed')).toBe(true);
    byLabel(view.element, t('sidebar.projects.expand'))?.click();
    expect(h.onCollapse).toHaveBeenCalledWith(false);
  });
});
