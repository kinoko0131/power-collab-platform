/**
 * 输入器：参考稿的「上下文行 / 输入 / 分隔线 / 控件条」四段结构。
 * 所有控件都有真实行为；依赖宿主的动作在不可用时给出明确原因，不静默。
 * 作者：Sam（@sam）
 */
import type { ComposerState, ModelOption, PermissionMode, WorkbenchState } from '../types.js';
import { activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { button, el, formatBytes, icon } from './primitives.js';

export interface ComposerHandlers {
  readonly onDraft: (value: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onAttach: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPermission: (mode: PermissionMode) => void;
  readonly onModel: (modelId: string) => void;
  readonly onMenu: (menu: ComposerState['openMenu']) => void;
  readonly onWorkspace: () => void;
  readonly onNotice: (message: string) => void;
}

export interface ComposerView {
  readonly element: HTMLFormElement;
  readonly input: HTMLTextAreaElement;
  update(state: WorkbenchState): void;
  focus(): void;
}

const STANDARD_PERMISSION: { id: PermissionMode; label: string; desc: string } = {
  id: 'standard',
  label: t('composer.permission.standard'),
  desc: t('composer.permission.standard.desc'),
};

const PERMISSIONS: readonly { id: PermissionMode; label: string; desc: string }[] = [
  { id: 'full', label: t('composer.permission.full'), desc: t('composer.permission.full.desc') },
  STANDARD_PERMISSION,
  {
    id: 'readonly',
    label: t('composer.permission.readonly'),
    desc: t('composer.permission.readonly.desc'),
  },
];

export function createComposer(handlers: ComposerHandlers): ComposerView {
  const element = el('form', {
    className: 'pc-prompt',
    attrs: { 'aria-label': t('composer.aria') },
  });
  element.addEventListener('submit', (event) => {
    event.preventDefault();
    handlers.onSend();
  });

  /* 附件 chip 行：位于输入区上方 */
  const chips = el('div', {
    className: 'pc-prompt__chips',
    attrs: { 'aria-label': t('composer.attachments') },
  });
  chips.hidden = true;

  /* 工作区行：位于卡片内，点击直接打开原生目录选择，并显示当前路径 */
  const context = el('button', {
    className: 'pc-prompt__context',
    attrs: { type: 'button', 'aria-label': t('composer.workspace.pick') },
  });
  const contextIcon = icon('folder', 'pc-icon');
  const contextText = el('span', {
    className: 'pc-prompt__context-text',
    text: t('composer.workspace.pick'),
  });
  context.append(contextIcon, contextText, icon('chevron-right', 'pc-icon pc-icon--tiny'));
  context.addEventListener('click', handlers.onWorkspace);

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

  const divider = el('div', { className: 'pc-prompt__divider' });

  const bar = el('div', { className: 'pc-prompt__bar' });
  const plus = el('button', {
    className: 'pc-prompt__tool',
    attrs: { type: 'button', 'aria-label': t('composer.attach'), title: t('composer.attach') },
  });
  plus.append(icon('plus', 'pc-icon'));
  const fileInput = el('input', {
    className: 'pc-sr-only',
    attrs: { type: 'file', multiple: '', tabindex: '-1' },
  });
  fileInput.addEventListener('change', () => {
    const files = fileInput.files === null ? [] : Array.from(fileInput.files);
    if (files.length > 0) handlers.onAttach(files);
    fileInput.value = '';
  });
  plus.addEventListener('click', () => fileInput.click());

  /* 权限选择器：按钮 + 说明型菜单 */
  const permissionWrap = el('div', { className: 'pc-picker' });
  const permissionButton = el('button', {
    className: 'pc-picker__button',
    attrs: { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' },
  });
  const permissionDot = el('span', {
    className: 'pc-picker__dot',
    attrs: { 'aria-hidden': 'true' },
  });
  const permissionLabel = el('span', { className: 'pc-picker__label' });
  permissionButton.append(
    permissionDot,
    permissionLabel,
    icon('chevron-down', 'pc-icon pc-icon--tiny'),
  );
  permissionButton.addEventListener('click', () => handlers.onMenu('permission'));
  const permissionMenu = el('div', {
    className: 'pc-popover',
    attrs: { role: 'listbox', 'aria-label': t('composer.permission') },
  });
  permissionMenu.hidden = true;

  /* 模型选择器 */
  const modelWrap = el('div', { className: 'pc-picker' });
  const modelButton = el('button', {
    className: 'pc-picker__button',
    attrs: { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' },
  });
  const modelLabel = el('span', { className: 'pc-picker__label' });
  modelButton.append(modelLabel, icon('chevron-down', 'pc-icon pc-icon--tiny'));
  modelButton.addEventListener('click', () => handlers.onMenu('model'));
  const modelMenu = el('div', {
    className: 'pc-popover pc-popover--model',
    attrs: { role: 'listbox', 'aria-label': t('composer.model') },
  });
  modelMenu.hidden = true;

  permissionWrap.append(permissionButton, permissionMenu);
  modelWrap.append(modelButton, modelMenu);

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

  bar.append(plus, permissionWrap, modelWrap, spacer, mic, send);
  element.append(chips, context, input, divider, bar, notice);
  element.append(fileInput);

  let lastDraft = '';
  let lastMenu: ComposerState['openMenu'] = null;
  let lastAttachments = '';
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastGated = false;

  function renderChips(state: WorkbenchState): void {
    const signature = state.composer.attachments.map((chip) => chip.id).join('|');
    if (signature === lastAttachments) return;
    lastAttachments = signature;
    chips.replaceChildren();
    if (state.composer.attachments.length === 0) {
      chips.hidden = true;
      return;
    }
    chips.hidden = false;
    for (const chip of state.composer.attachments) {
      const item = el('span', { className: 'pc-chip' });
      const remove = el('button', {
        className: 'pc-chip__remove',
        attrs: {
          type: 'button',
          'aria-label': `${t('composer.attachment.remove')} ${chip.name}`,
          title: t('composer.attachment.remove'),
        },
      });
      remove.append(icon('close', 'pc-icon pc-icon--tiny'));
      remove.addEventListener('click', () => handlers.onRemoveAttachment(chip.id));
      item.append(
        icon('file', 'pc-icon pc-icon--tiny'),
        el('span', { className: 'pc-chip__name', text: chip.name }),
        el('span', { className: 'pc-chip__size', text: formatBytes(chip.sizeBytes) }),
        remove,
      );
      chips.append(item);
    }
  }

  function renderPermission(state: WorkbenchState): void {
    const active =
      PERMISSIONS.find((item) => item.id === state.composer.permission) ?? STANDARD_PERMISSION;
    permissionLabel.textContent = active.label;
    permissionMenu.replaceChildren();
    for (const option of PERMISSIONS) {
      const item = el('button', {
        className: `pc-option${option.id === state.composer.permission ? ' pc-option--active' : ''}`,
        attrs: {
          type: 'button',
          role: 'option',
          'aria-selected': String(option.id === state.composer.permission),
        },
      });
      const head = el('span', { className: 'pc-option__head' });
      head.append(el('span', { className: 'pc-option__title', text: option.label }));
      if (option.id === state.composer.permission) {
        head.append(icon('check', 'pc-icon pc-icon--tiny'));
      }
      item.append(head, el('span', { className: 'pc-option__desc', text: option.desc }));
      item.addEventListener('click', () => handlers.onPermission(option.id));
      permissionMenu.append(item);
    }
  }

  function renderModels(models: readonly ModelOption[], selected: string): void {
    const current = models.find((model) => model.id === selected);
    modelLabel.textContent = current?.label ?? selected;
    modelMenu.replaceChildren();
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

    const workspace = state.composer.workspacePath;
    contextText.textContent =
      state.composer.attachments.length > 0
        ? `${workspace ?? t('composer.context.local')} · ${t('composer.context.files', { n: state.composer.attachments.length })}`
        : (workspace ?? t('composer.workspace.pick'));
    contextIcon.setAttribute('title', workspace ?? t('composer.context.local'));

    renderChips(state);
    renderPermission(state);
    renderModels(state.models, state.composer.modelId);

    if (state.composer.openMenu !== lastMenu) {
      lastMenu = state.composer.openMenu;
      permissionMenu.hidden = state.composer.openMenu !== 'permission';
      modelMenu.hidden = state.composer.openMenu !== 'model';
      permissionButton.setAttribute(
        'aria-expanded',
        String(state.composer.openMenu === 'permission'),
      );
      modelButton.setAttribute('aria-expanded', String(state.composer.openMenu === 'model'));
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

/** 工作区选择器：单击直接打开原生目录选择（不弹二级菜单） */
export function workspaceRow(path: string | null, onPick: () => void): HTMLButtonElement {
  const row = el('button', {
    className: 'pc-workspace',
    attrs: {
      type: 'button',
      'aria-label': t('empty.workspace.pick'),
      title: t('empty.workspace.pick'),
    },
  });
  row.append(
    icon('folder', 'pc-icon pc-icon--tiny'),
    el('span', { className: 'pc-workspace__label', text: path ?? t('empty.workspace') }),
    icon('chevron-down', 'pc-icon pc-icon--tiny'),
  );
  row.addEventListener('click', onPick);
  return row;
}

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
