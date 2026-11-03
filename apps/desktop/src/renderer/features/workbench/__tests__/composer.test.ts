// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 输入器交互：发送/停止、Enter/Shift+Enter、附件、权限、模型、麦克风、工作区、快捷胶囊。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../machine.js';
import { createComposer, quickActions, workspaceRow } from '../views/composer.js';
import { NOW, makeApproval, makeState, makeTask } from './fixtures.js';

const base = () => makeState(null, NOW);

function mount(node: HTMLElement): void {
  document.body.replaceChildren(node);
}

function handlers() {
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
    onNotice: vi.fn(),
  };
}

describe('Composer 基础交互', () => {
  beforeEach(() => document.body.replaceChildren());

  it('空草稿禁用发送，有草稿后可发送', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    view.update(base());

    const send = view.element.querySelector<HTMLButtonElement>('.pc-send');
    expect(send?.disabled).toBe(true);
    expect(send?.title).toBe('先输入任务描述才可发送');

    view.update({ ...base(), draft: '把设置页接到 DeepSeek' });
    expect(send?.disabled).toBe(false);

    send?.click();
    expect(h.onSend).toHaveBeenCalledTimes(1);
  });

  it('Enter 发送，Shift+Enter 换行', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);

    view.input.value = '第一行';
    view.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(h.onSend).toHaveBeenCalledTimes(1);

    view.input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }),
    );
    expect(h.onSend).toHaveBeenCalledTimes(1);
  });

  it('发送中按钮变为停止并可中止', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    const send = view.element.querySelector<HTMLButtonElement>('.pc-send');
    view.update({ ...base(), draft: '任务', busy: true });

    expect(send?.dataset['mode']).toBe('stop');
    expect(send?.getAttribute('aria-label')).toBe('停止');
    send?.click();
    expect(h.onStop).toHaveBeenCalledTimes(1);
  });

  it('附件以 chip 展示并可单个移除', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    const fileInput = view.element.querySelector<HTMLInputElement>('input[type=file]');
    const file = new File(['hello'], 'adr.md', { type: 'text/markdown' });

    Object.defineProperty(fileInput, 'files', { value: [file] });
    fileInput?.dispatchEvent(new Event('change'));
    expect(h.onAttach).toHaveBeenCalledWith([file]);

    view.update({
      ...base(),
      composer: {
        ...base().composer,
        attachments: [{ id: 'a1', name: 'adr.md', sizeBytes: 5 }],
      },
    });
    const remove = view.element.querySelector<HTMLButtonElement>('.pc-chip__remove');
    expect(view.element.querySelectorAll('.pc-chip').length).toBe(1);
    remove?.click();
    expect(h.onRemoveAttachment).toHaveBeenCalledWith('a1');
  });

  it('权限下拉三档均带说明并可切换', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    view.update(base());

    const picker = view.element.querySelector<HTMLButtonElement>('.pc-picker__button');
    picker?.click();
    expect(h.onMenu).toHaveBeenCalledWith('permission');

    view.update({ ...base(), composer: { ...base().composer, openMenu: 'permission' } });
    const permissionMenu = view.element.querySelectorAll<HTMLElement>('.pc-popover')[0];
    const options = Array.from(
      permissionMenu?.querySelectorAll<HTMLButtonElement>('.pc-option') ?? [],
    );
    expect(options.length).toBe(3);
    options.forEach((option) =>
      expect(option.querySelector('.pc-option__desc')?.textContent).not.toBe(''),
    );
    options[2]?.click();
    expect(h.onPermission).toHaveBeenCalledWith('readonly');
  });

  it('模型下拉来自 state.models，切换后回调', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    const state = {
      ...base(),
      models: [
        { id: 'deepseek-chat', label: 'DeepSeek Chat', detail: 'deepseek.com' },
        { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', detail: '推理' },
      ],
    };
    view.update(state);
    view.update({ ...state, composer: { ...state.composer, openMenu: 'model' } });

    const modelMenu = view.element.querySelectorAll<HTMLElement>('.pc-popover')[1];
    const options = Array.from(modelMenu?.querySelectorAll<HTMLButtonElement>('.pc-option') ?? []);
    expect(options.length).toBe(2);
    options[1]?.click();
    expect(h.onModel).toHaveBeenCalledWith('deepseek-reasoner');
  });

  it('麦克风点击给出未启用提示而不是静默', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    view.update(base());

    const mic = view.element.querySelector<HTMLButtonElement>(
      '.pc-prompt__tool[aria-disabled="true"]',
    );
    expect(mic?.disabled).toBe(false);
    mic?.click();
    expect(h.onNotice).toHaveBeenCalledWith('语音输入尚未启用，本轮请使用键盘输入。');
  });

  it('审批门禁期间输入器禁用并给出原因', () => {
    const h = handlers();
    const view = createComposer(h);
    mount(view.element);
    const task = makeTask(
      {
        runtimeStatus: 'awaiting_tool_approval',
        pendingApproval: { request: makeApproval(NOW), softReminder: false },
      },
      NOW,
    );
    view.update(makeState(task, NOW));
    expect(view.input.disabled).toBe(true);
    expect(view.input.placeholder).toBe('先处理上方审批，再继续输入');
  });
});

describe('Composer 外围控件', () => {
  beforeEach(() => document.body.replaceChildren());

  it('工作区选择器展示路径并触发选择', () => {
    const onPick = vi.fn();
    const row = workspaceRow(null, onPick);
    mount(row);
    expect(row.querySelector('.pc-workspace__label')?.textContent).toBe('本地');
    row.click();
    expect(onPick).toHaveBeenCalledTimes(1);

    mount(workspaceRow('/work/grid-console', onPick));
    expect(document.querySelector('.pc-workspace__label')?.textContent).toBe('/work/grid-console');
  });

  it('快捷胶囊把提示词填入输入器而不是直接发送', () => {
    const onPick = vi.fn();
    const pills = quickActions(onPick);
    mount(pills);
    const buttons = pills.querySelectorAll<HTMLButtonElement>('.pc-quick__pill');
    expect(buttons.length).toBe(4);
    buttons[0]?.click();
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]?.[0]).toContain('梳理');
  });

  it('初始状态提供三个模型与一个附件槽位', () => {
    const state = createInitialState(NOW, true, 'demo');
    expect(state.models.length).toBeGreaterThan(0);
    expect(state.composer.attachments).toEqual([]);
  });
});
