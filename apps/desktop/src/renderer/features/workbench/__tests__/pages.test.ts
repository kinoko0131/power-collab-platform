// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 页面级渲染与交互：设置、命令面板、工作台与只读面板。
 * 变更/终端没有可达的真实事件，相关卡片、视图与入口已移除。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import type { PageHandlers } from '../views/handlers.js';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_SETTINGS_FORM,
  createSettingsView,
} from '../views/settings-view.js';
import { createAccountView } from '../views/account-view.js';
import { createPalette } from '../views/palette.js';
import { createWorkbenchPage, createPanelPage } from '../views/pages.js';
import { createTaskPanel } from '../views/task-panel-view.js';
import { NOW, makeDiff, makePlan, makeState, makeTask } from './fixtures.js';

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
    onRetry: vi.fn(),
    onPage: vi.fn(),
  } satisfies PageHandlers;
}

describe('SettingsView', () => {
  beforeEach(() => document.body.replaceChildren());

  const baseAccount = {
    userId: 'u-1234567890',
    name: '张三',
    title: '工程师',
    orgId: 'org-1',
    orgName: '示例组织',
    deptId: 'dept-1',
    deptName: '研发部',
    deptPath: '示例组织 / 研发部',
    roles: ['member'],
    licenses: [],
    orgStatus: 'active' as const,
    loginAt: null,
  };

  const baseHandlers = {
    onBack: vi.fn(),
    onPreferences: vi.fn(),
    capabilities: () => ({ available: true, pluginsInstalled: 2, skillsInstalled: 1 }),
    onOpenMarket: vi.fn(),
    onRequestAccess: vi.fn(),
    account: {
      load: async () => ({ ok: true as const, value: baseAccount }),
      onLogout: async () => ({ ok: true as const, value: { ok: true as const } }),
      onLoggedOut: vi.fn(),
    },
    model: {
      catalog: async () => ({ ok: true as const, value: [] }),
      licenses: async () => ({ ok: true as const, value: baseAccount }),
      save: async () => ({ ok: true as const, value: {} as never }),
      remove: async () => ({ ok: true as const, value: {} as never }),
      probe: async () => ({ ok: true as const, message: '已连通' }),
      select: async () => ({ ok: true as const, value: { keyRef: null } }),
    },
    version: async () => ({ ok: true as const, value: { version: '1.0.0' } }),
  };

  it('插件与 Skills 只展示安装状态，假开关已移除', () => {
    const view = createSettingsView(baseHandlers, DEFAULT_SETTINGS_FORM, DEFAULT_PREFERENCES);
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
      { ...baseHandlers, onPreferences },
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

  it('未信任错误卡给出“允许写入”入口，而不是“重试”', () => {
    const onTrustWorkspace = vi.fn();
    const onRetry = vi.fn();
    const view = createWorkbenchPage({ ...pageHandlers(), onTrustWorkspace, onRetry });
    document.body.append(view.element);
    view.update({
      ...makeState(makeTask({ runtimeStatus: 'failed' }, NOW), NOW),
      error: {
        code: 'ASTER-WORKSPACE-UNTRUSTED',
        message: '工作区尚未信任，写入被拒绝',
        recoverAction: 'trust-workspace',
      },
    });

    const buttons =
      view.conversation.element.querySelectorAll<HTMLButtonElement>('.pc-error button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe(t('error.trust'));
    buttons[0]?.click();
    expect(onTrustWorkspace).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('伴随面板呈现待办、时间线与预授权撤销入口', () => {
    const onRevoke = vi.fn();
    const view = createTaskPanel({
      onRevoke,
      onClose: vi.fn(),
      onOpenChange: vi.fn(),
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

  it('失败任务在详情显示失败步骤与错误码，不新增工作态', () => {
    const view = createTaskPanel({
      onRevoke: vi.fn(),
      onClose: vi.fn(),
      onOpenChange: vi.fn(),
    });
    document.body.append(view.element);
    const plan = makePlan(NOW);
    const task = makeTask(
      {
        runtimeStatus: 'failed',
        lastErrorCode: 'ASTER-WORKSPACE-UNTRUSTED',
        plan: {
          ...plan,
          steps: plan.steps.map((step, index) =>
            index === 0 ? { ...step, status: 'failed' as const } : step,
          ),
        },
      },
      NOW,
    );
    view.update(makeState(task, NOW));

    const failure = view.element.querySelector('.pc-failure');
    expect(failure?.textContent).toContain(t('task.failed'));
    expect(failure?.textContent).toContain('ASTER-WORKSPACE-UNTRUSTED');
    expect(failure?.textContent).toContain(plan.steps[0]?.title ?? '');
  });

  it('变更与终端没有可达事件，面板不提供任何入口', () => {
    const view = createTaskPanel({
      onRevoke: vi.fn(),
      onClose: vi.fn(),
      onOpenChange: vi.fn(),
    });
    document.body.append(view.element);

    view.update(makeState(null, NOW));
    // 没有任务时整块不渲染，避免空壳
    expect(view.element.hidden).toBe(true);

    // 即便视图模型里带着 diff，也不再出现 tab、文件列表或差异内容
    view.update(makeState(makeTask({ diff: makeDiff(NOW) }, NOW), NOW));
    expect(view.element.querySelector('.pc-companion__tab')).toBeNull();
    expect(view.element.querySelector('[role="tablist"]')).toBeNull();
    expect(view.element.querySelector('.pc-companion__diff')).toBeNull();
    // 任务摘要本身仍有真实数据
    expect(view.element.querySelectorAll('.pc-step').length).toBe(5);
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
