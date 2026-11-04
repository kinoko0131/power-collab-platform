// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 页面级渲染与交互：设置、命令面板、工作台与只读面板。
 * 变更/终端已改为对话伴随视图，不再有独立全屏页。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import type { PageHandlers } from '../views/handlers.js';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_SETTINGS_FORM,
  createSettingsView,
  type SettingsForm,
} from '../views/settings-view.js';
import { createAccountView } from '../views/account-view.js';
import { createPalette } from '../views/palette.js';
import { createWorkbenchPage, createPanelPage } from '../views/pages.js';
import { createTaskPanel } from '../views/task-panel-view.js';
import { NOW, makeDiff, makeState, makeTask } from './fixtures.js';

function pageHandlers() {
  return {
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    onModel: vi.fn(),
    onMenu: vi.fn(),
    onQuick: vi.fn(),
    onNotice: vi.fn(),
    onApprovePlan: vi.fn(),
    onRejectPlan: vi.fn(),
    onAllowOnce: vi.fn(),
    onAllowTask: vi.fn(),
    onDeny: vi.fn(),
    onRevokePreauth: vi.fn(),
    onApplyDiff: vi.fn(),
    onRevertDiff: vi.fn(),
    onHunk: vi.fn(),
    onCancelTerminal: vi.fn(),
    onRetry: vi.fn(),
    onPage: vi.fn(),
  } satisfies PageHandlers;
}

describe('SettingsView', () => {
  beforeEach(() => document.body.replaceChildren());

  const baseHandlers = {
    onPreferences: vi.fn(),
    onProbe: vi.fn(async () => ({ ok: true as const, message: '已连通' })),
    capabilities: () => ({ available: true, pluginsInstalled: 2, skillsInstalled: 1 }),
    onOpenMarket: vi.fn(),
    onRequestAccess: vi.fn(),
  };

  it('仅开发构建渲染 apiKey 输入，保存后回显 keyRef 并清空', async () => {
    const onSave = vi.fn(async (form: SettingsForm) => {
      expect(form.apiKey).toBe('sk-test');
      return { ok: true as const, value: { keyRef: 'key-k2-001' } };
    });
    const view = createSettingsView(
      { ...baseHandlers, onSave, devBuild: true },
      DEFAULT_SETTINGS_FORM,
      DEFAULT_PREFERENCES,
    );
    document.body.append(view.element);

    const apiKey = view.element.querySelector<HTMLInputElement>('#pc-apiKey');
    expect(apiKey).not.toBeNull();
    if (apiKey !== null) apiKey.value = 'sk-test';
    view.element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(view.element.querySelector('.pc-settings__status')?.textContent).toBe(
      t('settings.saved'),
    );
    expect(apiKey?.value).toBe('');
    expect(view.element.querySelector('.pc-settings__keyref')?.textContent).toBe('密钥已配置');
    expect(view.element.textContent).not.toContain('safeStorage://');
  });

  it('生产构建不出现 apiKey 输入', () => {
    const view = createSettingsView(
      { ...baseHandlers, onSave: vi.fn() },
      DEFAULT_SETTINGS_FORM,
      DEFAULT_PREFERENCES,
    );
    document.body.append(view.element);
    expect(view.element.querySelector('#pc-apiKey')).toBeNull();
  });

  it('插件与 Skills 只展示安装状态，假开关已移除', () => {
    const view = createSettingsView(
      { ...baseHandlers, onSave: vi.fn() },
      DEFAULT_SETTINGS_FORM,
      DEFAULT_PREFERENCES,
    );
    document.body.append(view.element);

    expect(view.element.querySelector('#pc-plugins')).toBeNull();
    expect(view.element.querySelector('#pc-skills')).toBeNull();
    expect(view.element.querySelector('#pc-plugin-status')?.textContent).toContain('2');
    expect(view.element.querySelector('#pc-skills-status')?.textContent).toContain('1');

    view.element.querySelector<HTMLButtonElement>('#pc-open-market')?.click();
    expect(baseHandlers.onOpenMarket).toHaveBeenCalledTimes(1);
  });

  it('动效偏好仍立即回传', () => {
    const onPreferences = vi.fn();
    const view = createSettingsView(
      { ...baseHandlers, onSave: vi.fn(), onPreferences },
      DEFAULT_SETTINGS_FORM,
      DEFAULT_PREFERENCES,
    );
    document.body.append(view.element);

    const motion = view.element.querySelector<HTMLSelectElement>('#pc-motion');
    if (motion !== null) {
      motion.value = 'reduced';
      motion.dispatchEvent(new Event('change'));
    }
    expect(onPreferences).toHaveBeenLastCalledWith(expect.objectContaining({ motion: 'reduced' }));
  });
});

/** 账户页测试夹具：字段与 account.get 契约一致，roles 可按用例替换 */
function accountFixture(roles: string[]) {
  return {
    userId: 'u-1',
    name: '张三',
    title: '工程师',
    orgId: 'org-1',
    orgName: '示例组织',
    orgStatus: 'active' as const,
    deptId: 'dept-7',
    deptName: '安全合规部',
    deptPath: '示例组织/安全合规部',
    roles,
    licenses: [],
    loginAt: '2026-04-01T00:00:00.000Z',
  };
}

describe('AccountView', () => {
  beforeEach(() => document.body.replaceChildren());

  it('角色枚举展示为中文标签，未知枚举回落原值', async () => {
    const known = createAccountView({
      load: vi.fn(async () => ({ ok: true as const, value: accountFixture(['ADM-USER']) })),
      onLogout: vi.fn(),
      onLoggedOut: vi.fn(),
    });
    document.body.append(known.element);
    known.update({});
    await Promise.resolve();
    await Promise.resolve();
    expect(known.element.textContent).toContain('普通用户');
    expect(known.element.textContent).not.toContain('ADM-USER');

    document.body.replaceChildren();
    const unknown = createAccountView({
      load: vi.fn(async () => ({ ok: true as const, value: accountFixture(['LEGACY-ROLE']) })),
      onLogout: vi.fn(),
      onLoggedOut: vi.fn(),
    });
    document.body.append(unknown.element);
    unknown.update({});
    await Promise.resolve();
    await Promise.resolve();
    expect(unknown.element.textContent).toContain('LEGACY-ROLE');
  });

  it('只读展示许可与被拒原因，页面没有写入控件', async () => {
    const load = vi.fn(async () => ({
      ok: true as const,
      value: {
        userId: 'u-1',
        name: '张三',
        title: '工程师',
        orgId: 'org-1',
        orgName: '示例组织',
        orgStatus: 'active' as const,
        deptId: 'dept-7',
        deptName: '安全合规部',
        deptPath: '示例组织/安全合规部',
        roles: ['employee'],
        licenses: [
          {
            resourceType: 'model',
            resourceId: 'endpoint-a',
            label: '端点 A',
            effect: 'deny' as const,
            reason: '部门未申请该许可',
          },
        ],
        loginAt: '2026-04-01T00:00:00.000Z',
      },
    }));
    const view = createAccountView({ load, onLogout: vi.fn(), onLoggedOut: vi.fn() });
    document.body.append(view.element);
    view.update({});

    await Promise.resolve();
    await Promise.resolve();

    expect(load).toHaveBeenCalledTimes(1);
    expect(view.element.textContent).toContain('示例组织');
    expect(view.element.textContent).toContain('部门未申请该许可');
    expect(view.element.querySelector('input, textarea, select')).toBeNull();
    expect(view.element.querySelectorAll('button')).toHaveLength(1);
  });
});

describe('Palette', () => {
  beforeEach(() => document.body.replaceChildren());

  it('列出动作、按关键字筛选并执行选中项', () => {
    const onRun = vi.fn();
    const onClose = vi.fn();
    const view = createPalette({ onRun, onClose });
    document.body.append(view.element);
    view.update(true);

    // 终端/变更已改为对话伴随视图，命令面板只剩四个真实动作
    expect(view.element.querySelectorAll('.pc-palette__item').length).toBe(4);
    const input = view.element.querySelector<HTMLInputElement>('.pc-palette__input');
    if (input === null) return;
    input.value = '设置';
    input.dispatchEvent(new Event('input'));
    expect(view.element.querySelectorAll('.pc-palette__item').length).toBe(1);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onRun).toHaveBeenCalledWith('open-settings');
  });

  it('Esc 关闭并把焦点交回调用方', () => {
    const onClose = vi.fn();
    const view = createPalette({ onRun: vi.fn(), onClose });
    document.body.append(view.element);
    view.update(true);
    const input = view.element.querySelector<HTMLInputElement>('.pc-palette__input');
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('WorkbenchPage 与只读面板', () => {
  beforeEach(() => document.body.replaceChildren());

  it('无任务显示空状态，有任务切到对话并渲染计划', () => {
    const view = createWorkbenchPage(pageHandlers());
    document.body.append(view.element);

    const state = makeState(null, NOW);
    view.update(state);
    expect(view.hero.element.hidden).toBe(false);

    const task = makeTask({}, NOW);
    view.update(makeState(task, NOW));
    expect(view.hero.element.hidden).toBe(true);
    expect(view.conversation.element.hidden).toBe(false);
    expect(view.conversation.element.querySelectorAll('.pc-msg').length).toBeGreaterThanOrEqual(2);
    expect(view.conversation.element.querySelectorAll('.pc-plan__step').length).toBe(5);
  });

  it('伴随面板呈现待办、时间线与预授权撤销入口', () => {
    const onRevoke = vi.fn();
    const view = createTaskPanel({
      onRevoke,
      onClose: vi.fn(),
      onOpenChange: vi.fn(),
      onApplyDiff: vi.fn(),
      onRevertDiff: vi.fn(),
      onCancelTerminal: vi.fn(),
    });
    document.body.append(view.element);
    const task = makeTask(
      {
        preauth: {
          tool: 'term.run',
          risk: 'R2',
          grantedAt: NOW,
          expiresAt: NOW + 30 * 60 * 1000,
        },
      },
      NOW,
    );
    view.update(makeState(task, NOW));

    expect(view.element.querySelectorAll('.pc-step').length).toBe(5);
    expect(view.element.querySelectorAll('.pc-timeline__item').length).toBeGreaterThan(0);
    expect(view.element.querySelector('.pc-preauth__remaining')?.textContent).toContain('30:00');
    view.element.querySelector<HTMLButtonElement>('.pc-link')?.click();
    expect(onRevoke).toHaveBeenCalledTimes(1);
  });

  it('伴随面板只在有真实数据时出现对应视图', () => {
    const handlers = {
      onRevoke: vi.fn(),
      onClose: vi.fn(),
      onOpenChange: vi.fn(),
      onApplyDiff: vi.fn(),
      onRevertDiff: vi.fn(),
      onCancelTerminal: vi.fn(),
    };
    const view = createTaskPanel(handlers);
    document.body.append(view.element);

    view.update(makeState(null, NOW));
    // 没有任务时整块不渲染，避免空壳
    expect(view.element.hidden).toBe(true);

    view.update(makeState(makeTask({}, NOW), NOW));
    const diffTab = Array.from(
      view.element.querySelectorAll<HTMLButtonElement>('.pc-companion__tab'),
    ).find((node) => node.textContent?.trim() === t('panel.tab.diff'));
    // 没有 diff 时不出现变更视图
    expect(diffTab?.hidden).toBe(true);

    view.update(makeState(makeTask({ diff: makeDiff(NOW) }, NOW), NOW));
    expect(diffTab?.hidden).toBe(false);
  });

  it('插件面板明确显示通道未接通，模板面板可把提示词回传', () => {
    const onTemplate = vi.fn();
    const handlers = {
      onTemplate,
      onSettings: vi.fn(),
      onRefresh: vi.fn(),
      onSelectSession: vi.fn(),
    };

    const plugins = createPanelPage('plugins', handlers);
    document.body.append(plugins.element);
    plugins.update(makeState(null, NOW));
    expect(plugins.element.querySelector('.pc-unavailable')?.textContent).toContain(
      t('panel.plugins.unavailable'),
    );

    const templates = createPanelPage('templates', handlers);
    templates.update(makeState(null, NOW));
    const rows = templates.element.querySelectorAll<HTMLButtonElement>('.pc-panel__row');
    expect(rows.length).toBe(4);
    rows[0]?.click();
    expect(onTemplate).toHaveBeenCalledWith(expect.stringContaining('目录结构'));
  });
});
