// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 页面级渲染与交互：变更审阅、终端、设置、命令面板、工作台与只读面板。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import type { PageHandlers } from '../views/handlers.js';
import { createDiffView } from '../views/diff-view.js';
import { createTerminalView } from '../views/terminal-view.js';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_SETTINGS_FORM,
  createSettingsView,
  type SettingsForm,
} from '../views/settings-view.js';
import { createPalette } from '../views/palette.js';
import { createWorkbenchPage, createPanelPage } from '../views/pages.js';
import { createTaskPanel } from '../views/task-panel-view.js';
import { NOW, makeDiff, makeState, makeTask, makeTerminal } from './fixtures.js';

function pageHandlers() {
  return {
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    onAttach: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onPermission: vi.fn(),
    onModel: vi.fn(),
    onMenu: vi.fn(),
    onWorkspace: vi.fn(),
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

describe('DiffView', () => {
  beforeEach(() => document.body.replaceChildren());

  const task = () => makeTask({ runtimeStatus: 'reviewing_diff', diff: makeDiff(NOW) }, NOW);

  it('列出文件、默认打开首个文件并展示逐行差异', () => {
    const handlers = { onHunk: vi.fn(), onApply: vi.fn(), onRevert: vi.fn() };
    const view = createDiffView(handlers);
    document.body.append(view.element);
    view.update(task(), NOW);

    expect(view.element.querySelectorAll('.pc-file').length).toBe(3);
    expect(view.element.querySelector('.pc-file--active .pc-file__path')?.textContent).toContain(
      'settings-view.ts',
    );
    expect(view.element.querySelector('.pc-diffpane__path')?.textContent).toContain(
      'settings-view.ts',
    );
    expect(view.element.querySelectorAll('.pc-diffline--add').length).toBeGreaterThan(0);
    expect(view.element.querySelector('.pc-diff__checkpoint code')?.textContent).toBe('cp-k2-0001');
  });

  it('切换文件、接受 hunk、应用变更都走回调', () => {
    const handlers = { onHunk: vi.fn(), onApply: vi.fn(), onRevert: vi.fn() };
    const view = createDiffView(handlers);
    document.body.append(view.element);
    view.update(task(), NOW);

    const files = view.element.querySelectorAll<HTMLButtonElement>('.pc-file');
    files[1]?.click();
    expect(view.element.querySelector('.pc-diffpane__path')?.textContent).toContain(
      'settings-client.ts',
    );

    const accept = Array.from(
      view.element.querySelectorAll<HTMLButtonElement>('.pc-hunk__bar button'),
    ).find((node) => node.textContent?.trim() === t('diff.hunk.accept'));
    accept?.click();
    expect(handlers.onHunk).toHaveBeenCalledWith('h2', 'accepted');

    const apply = Array.from(
      view.element.querySelectorAll<HTMLButtonElement>('.pc-pagehead__actions button'),
    ).find((node) => node.textContent?.trim() === t('diff.apply'));
    expect(apply?.disabled).toBe(false);
    apply?.click();
    expect(handlers.onApply).toHaveBeenCalledTimes(1);
  });

  it('已应用后禁用应用、启用回退；缺少回退点时不能应用', () => {
    const handlers = { onHunk: vi.fn(), onApply: vi.fn(), onRevert: vi.fn() };
    const view = createDiffView(handlers);
    document.body.append(view.element);

    const applied = makeTask(
      { runtimeStatus: 'executing', diff: makeDiff(NOW), diffAppliedAt: NOW + 1_000 },
      NOW,
    );
    view.update(applied, NOW);
    const buttons = () =>
      Array.from(
        view.element.querySelectorAll<HTMLButtonElement>('.pc-pagehead__actions button'),
      ).map((node) => ({
        text: node.textContent?.trim(),
        disabled: node.disabled,
      }));
    expect(buttons()).toEqual([
      { text: t('diff.revert'), disabled: false },
      { text: t('diff.apply'), disabled: true },
    ]);

    const noCheckpoint = makeTask(
      { runtimeStatus: 'reviewing_diff', diff: { ...makeDiff(NOW), checkpointId: '' } },
      NOW,
    );
    view.update(noCheckpoint, NOW);
    expect(buttons()[1]?.disabled).toBe(true);
  });

  it('没有变更时展示空态', () => {
    const handlers = { onHunk: vi.fn(), onApply: vi.fn(), onRevert: vi.fn() };
    const view = createDiffView(handlers);
    document.body.append(view.element);
    view.update(makeTask({}, NOW), NOW);
    expect(view.element.querySelector<HTMLElement>('.pc-diff__empty')?.hidden).toBe(false);
    expect(view.element.querySelector<HTMLElement>('.pc-diff__files')?.hidden).toBe(true);
  });
});

describe('TerminalView', () => {
  beforeEach(() => document.body.replaceChildren());

  it('只读呈现命令输出，运行中可取消', () => {
    const onCancel = vi.fn();
    const view = createTerminalView({ onCancel });
    document.body.append(view.element);
    view.update(makeTask({ terminal: makeTerminal(NOW) }, NOW), NOW);

    expect(view.element.querySelectorAll('.pc-terminal__output .pc-line').length).toBe(5);
    expect(view.element.querySelector('.pc-terminal__cmd code')?.textContent).toBe(
      'pnpm typecheck',
    );
    const cancel = view.element.querySelector<HTMLButtonElement>('.pc-pagehead button');
    expect(cancel?.disabled).toBe(false);
    cancel?.click();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('命令结束后取消按钮禁用并标注已取消', () => {
    const view = createTerminalView({ onCancel: vi.fn() });
    document.body.append(view.element);
    view.update(makeTask({ terminal: makeTerminal(NOW, false) }, NOW), NOW);

    expect(view.element.querySelector<HTMLButtonElement>('.pc-pagehead button')?.disabled).toBe(
      true,
    );
    expect(view.element.querySelector('.pc-badge')?.textContent).toBe(t('terminal.cancelled'));
  });
});

describe('SettingsView', () => {
  beforeEach(() => document.body.replaceChildren());

  it('保存模型设置后回显密钥引用并清空输入', async () => {
    const onSave = vi.fn(async (form: SettingsForm) => {
      expect(form.apiKey).toBe('sk-test');
      return { ok: true as const, value: { keyRef: 'key-k2-001' } };
    });
    const view = createSettingsView(
      { onSave, onPreferences: vi.fn() },
      DEFAULT_SETTINGS_FORM,
      DEFAULT_PREFERENCES,
    );
    document.body.append(view.element);

    const apiKey = view.element.querySelector<HTMLInputElement>('#pc-apiKey');
    if (apiKey !== null) apiKey.value = 'sk-test';
    view.element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(view.element.querySelector('.pc-settings__status')?.textContent).toBe(
      t('settings.saved'),
    );
    expect(apiKey?.value).toBe('');
    expect(view.element.querySelector('.pc-settings__keyref')?.textContent).toContain('key-k2-001');
  });

  it('插件开关与动效偏好立即回传并写入本机偏好', () => {
    const onPreferences = vi.fn();
    const view = createSettingsView(
      { onSave: vi.fn(), onPreferences },
      DEFAULT_SETTINGS_FORM,
      DEFAULT_PREFERENCES,
    );
    document.body.append(view.element);

    view.element.querySelector<HTMLInputElement>('#pc-plugins')?.click();
    expect(onPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ plugins: false, skills: true, theme: 'light', motion: 'full' }),
    );

    const motion = view.element.querySelector<HTMLSelectElement>('#pc-motion');
    if (motion !== null) {
      motion.value = 'reduced';
      motion.dispatchEvent(new Event('change'));
    }
    expect(onPreferences).toHaveBeenLastCalledWith(expect.objectContaining({ motion: 'reduced' }));
    expect(
      view.element
        .querySelector('.pc-settings__local')
        ?.classList.contains('pc-settings__local--saved'),
    ).toBe(true);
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

    expect(view.element.querySelectorAll('.pc-palette__item').length).toBe(6);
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

  it('任务面板呈现步骤、时间线与预授权撤销入口', () => {
    const onRevoke = vi.fn();
    const view = createTaskPanel({ onRevoke });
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
      t('panel.unavailable'),
    );

    const templates = createPanelPage('templates', handlers);
    templates.update(makeState(null, NOW));
    const rows = templates.element.querySelectorAll<HTMLButtonElement>('.pc-panel__row');
    expect(rows.length).toBe(4);
    rows[0]?.click();
    expect(onTemplate).toHaveBeenCalledWith(expect.stringContaining('目录结构'));
  });
});
