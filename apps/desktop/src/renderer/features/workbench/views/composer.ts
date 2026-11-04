/**
 * 输入器：单张悬浮卡片，上半文本域、下半工具条，内部不留空隙。
 * 只保留真实可用的控件（模型选择、语音提示、发送/停止）。
 * 权限档位与附件在运行时没有真实生效路径，已移除，避免承诺做不到的事。
 * 作者：Sam（@sam）
 */
import type { ComposerState, ModelOption, WorkbenchState } from '../types.js';
import { activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { button, el, icon } from './primitives.js';

export interface ComposerHandlers {
  readonly onDraft: (value: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onModel: (modelId: string) => void;
  readonly onMenu: (menu: ComposerState['openMenu']) => void;
  readonly onNotice: (message: string) => void;
}

export interface ComposerView {
  readonly element: HTMLFormElement;
  readonly input: HTMLTextAreaElement;
  update(state: WorkbenchState): void;
  focus(): void;
}

export function createComposer(handlers: ComposerHandlers): ComposerView {
  const element = el('form', {
    className: 'pc-prompt',
    attrs: { 'aria-label': t('composer.aria') },
  });
  element.addEventListener('submit', (event) => {
    event.preventDefault();
    handlers.onSend();
  });

  const input = el('textarea', {
    className: 'pc-prompt__input',
    attrs: {
      rows: '2',
      placeholder: t('composer.placeholder'),
      'aria-label': t('composer.aria'),
      // W-02：快捷键说明收进 tooltip，不占占位符
      title: t('composer.placeholder.title'),
    },
  });
  input.addEventListener('input', () => {
    handlers.onDraft(input.value);
    input.style.height = 'auto';
    input.style.height = `${String(Math.min(160, input.scrollHeight))}px`;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    handlers.onSend();
  });

  const bar = el('div', { className: 'pc-prompt__bar' });

  /* 模型选择：一个触发按钮、一张面板；不再合并权限档位（该档位没有真实读取方） */
  const optionsWrap = el('div', { className: 'pc-picker' });
  const optionsButton = el('button', {
    className: 'pc-picker__button',
    attrs: {
      type: 'button',
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      'aria-label': t('composer.model'),
    },
  });
  const optionsDot = el('span', {
    className: 'pc-picker__dot',
    attrs: { 'aria-hidden': 'true' },
  });
  const modelLabel = el('span', { className: 'pc-picker__label' });
  optionsButton.append(optionsDot, modelLabel, icon('chevron-down', 'pc-icon pc-icon--tiny'));
  optionsButton.addEventListener('click', () => handlers.onMenu('model'));

  const optionsSheet = el('div', { className: 'pc-picker__sheet' });
  optionsSheet.hidden = true;
  const modelMenu = el('div', {
    className: 'pc-popover pc-popover--model',
    attrs: { role: 'listbox', 'aria-label': t('composer.model') },
  });
  optionsSheet.append(modelMenu);
  optionsWrap.append(optionsButton, optionsSheet);

  const spacer = el('span', { className: 'pc-prompt__spacer' });

  const mic = el('button', {
    className: 'pc-prompt__tool',
    attrs: {
      type: 'button',
      'aria-label': t('composer.mic'),
      'aria-disabled': 'true',
      title: t('composer.mic'),
    },
  });
  mic.append(icon('mic', 'pc-icon'));
  mic.addEventListener('click', () => handlers.onNotice(t('composer.mic.notice')));

  const send = el('button', {
    className: 'pc-send',
    attrs: { type: 'button', 'aria-label': t('composer.send') },
  });
  send.append(icon('arrow-up', 'pc-icon'));
  send.addEventListener('click', () => {
    if (send.dataset['mode'] === 'stop') {
      handlers.onStop();
      return;
    }
    if (send.dataset['disabled'] === 'true') {
      handlers.onNotice(t('composer.send.blocked'));
      return;
    }
    handlers.onSend();
  });

  const notice = el('p', {
    className: 'pc-prompt__notice',
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  notice.hidden = true;

  bar.append(optionsWrap, spacer, mic, send);
  // 文本域与工具条同在一张卡片内，没有分隔线与外部空隙
  element.append(input, bar, notice);

  let lastDraft = '';
  let lastMenu: ComposerState['openMenu'] = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastGated = false;

  function renderModels(models: readonly ModelOption[], selected: string): void {
    const current = models.find((model) => model.id === selected);
    modelLabel.textContent = current?.label ?? selected;
    modelMenu.replaceChildren(
      el('span', { className: 'pc-popover__caption', text: t('composer.model') }),
    );
    if (models.length === 0) {
      modelMenu.append(el('p', { className: 'pc-option__desc', text: t('composer.model.empty') }));
      return;
    }
    for (const model of models) {
      const item = el('button', {
        className: `pc-option${model.id === selected ? ' pc-option--active' : ''}`,
        attrs: { type: 'button', role: 'option', 'aria-selected': String(model.id === selected) },
      });
      const head = el('span', { className: 'pc-option__head' });
      head.append(el('span', { className: 'pc-option__title', text: model.label }));
      if (model.id === selected) head.append(icon('check', 'pc-icon pc-icon--tiny'));
      item.append(head, el('span', { className: 'pc-option__desc', text: model.detail }));
      item.addEventListener('click', () => handlers.onModel(model.id));
      modelMenu.append(item);
    }
  }

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    const gated = task !== null && task.pendingApproval !== null;
    if (gated !== lastGated) {
      lastGated = gated;
      input.disabled = gated;
      input.placeholder = gated ? t('composer.placeholder.gated') : t('composer.placeholder');
    }
    if (state.draft !== lastDraft && document.activeElement !== input) {
      input.value = state.draft;
      lastDraft = state.draft;
    }
    lastDraft = state.draft;

    if (state.busy) {
      send.dataset['mode'] = 'stop';
      send.dataset['disabled'] = 'false';
      send.replaceChildren(icon('stop', 'pc-icon'));
      send.setAttribute('aria-label', t('composer.stop'));
      send.classList.add('pc-send--stop');
      send.title = t('composer.stop');
    } else {
      send.dataset['mode'] = 'send';
      send.classList.remove('pc-send--stop');
      send.replaceChildren(icon('arrow-up', 'pc-icon'));
      send.setAttribute('aria-label', t('composer.send'));
      const empty = state.draft.trim().length === 0;
      send.dataset['disabled'] = String(empty);
      send.disabled = empty;
      send.title = empty ? t('composer.send.blocked') : t('composer.send');
    }

    renderModels(state.models, state.composer.modelId);

    if (state.composer.openMenu !== lastMenu) {
      lastMenu = state.composer.openMenu;
      const open = state.composer.openMenu === 'model';
      optionsSheet.hidden = !open;
      optionsButton.setAttribute('aria-expanded', String(open));
    }
  }

  function showNotice(message: string): void {
    notice.textContent = message;
    notice.hidden = false;
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice.hidden = true;
      notice.textContent = '';
    }, 4_000);
  }

  return {
    element,
    input,
    update(state: WorkbenchState) {
      update(state);
      if (state.toast !== null && state.toast.startsWith('语音输入')) {
        showNotice(state.toast);
      }
    },
    focus() {
      input.focus({ preventScroll: true });
      const length = input.value.length;
      input.setSelectionRange(length, length);
    },
  };
}

/** 工作区入口统一由左栏项目区承担，输入卡内不再重复一行路径选择 */
export function quickActions(onPick: (prompt: string) => void): HTMLElement {
  const wrap = el('div', { className: 'pc-quick', attrs: { 'aria-label': t('empty.quick') } });
  const items: readonly { icon: Parameters<typeof icon>[0]; label: string; prompt: string }[] = [
    { icon: 'grid', label: t('quick.structure'), prompt: t('quick.structure.prompt') },
    { icon: 'play', label: t('quick.test'), prompt: t('quick.test.prompt') },
    { icon: 'diff', label: t('quick.patch'), prompt: t('quick.patch.prompt') },
    { icon: 'alert', label: t('quick.fix'), prompt: t('quick.fix.prompt') },
  ];
  for (const item of items) {
    const pill = el('button', { className: 'pc-quick__pill', attrs: { type: 'button' } });
    pill.append(icon(item.icon, 'pc-icon pc-icon--inline'), el('span', { text: item.label }));
    pill.addEventListener('click', () => onPick(item.prompt));
    wrap.append(pill);
  }
  return wrap;
}

export function actionButton(label: string, onClick: () => void): HTMLButtonElement {
  return button(label, { variant: 'secondary', onClick });
}
