/**
 * 命令面板：⌘K 打开，列出可执行动作并真的执行；Esc 关闭并把焦点还给原处。
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import { el, icon } from './primitives.js';

export interface PaletteAction {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly icon: Parameters<typeof icon>[0];
}

export interface PaletteHandlers {
  readonly onClose: () => void;
  readonly onRun: (id: string) => void;
}

export interface PaletteView {
  readonly element: HTMLElement;
  update(open: boolean): void;
  focus(): void;
}

const ACTIONS: readonly PaletteAction[] = [
  { id: 'new-task', label: t('palette.newTask'), hint: '⌘N', icon: 'plus' },
  { id: 'open-settings', label: t('palette.settings'), hint: '⌘,', icon: 'settings' },
  { id: 'open-diff', label: t('palette.diff'), hint: '', icon: 'diff' },
  { id: 'open-terminal', label: t('palette.terminal'), hint: '', icon: 'terminal' },
  { id: 'cancel-turn', label: t('palette.cancel'), hint: '', icon: 'stop' },
  { id: 'refresh-projects', label: t('palette.refresh'), hint: '', icon: 'refresh' },
];

export function createPalette(handlers: PaletteHandlers): PaletteView {
  const element = el('div', {
    className: 'pc-palette',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('palette.title'),
      // K-01：操作说明不占版面，移入无障碍描述
      'aria-description': t('palette.hint'),
    },
  });
  element.hidden = true;

  const box = el('div', { className: 'pc-palette__box' });
  const searchRow = el('div', { className: 'pc-palette__search' });
  searchRow.append(
    icon('search', 'pc-icon'),
    el('span', { className: 'pc-sr-only', text: t('palette.title') }),
  );
  const input = el('input', {
    className: 'pc-palette__input',
    attrs: {
      type: 'text',
      placeholder: t('palette.placeholder'),
      'aria-label': t('palette.placeholder'),
      'aria-controls': 'pc-palette-list',
    },
  });
  searchRow.append(input);
  const list = el('ul', {
    className: 'pc-palette__list',
    attrs: { id: 'pc-palette-list', role: 'listbox' },
  });
  const hint = el('p', { className: 'pc-sr-only', text: t('palette.hint') });
  box.append(searchRow, list, hint);
  element.append(box);

  let activeIndex = 0;
  let filtered = ACTIONS;

  element.addEventListener('mousedown', (event) => {
    if (event.target === element) handlers.onClose();
  });

  // 焦点陷阱：面板内只有输入框可聚焦，Tab/Shift+Tab 一律回到输入框，避免焦点逃到背景。
  // 用 box 级监听（事件冒泡）既拦截输入框自身的 Tab，也拦截列表项等未来可聚焦元素。
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    input.focus({ preventScroll: true });
  });

  input.addEventListener('input', () => {
    const keyword = input.value.trim().toLowerCase();
    filtered = ACTIONS.filter((action) => action.label.toLowerCase().includes(keyword));
    activeIndex = 0;
    renderList();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      handlers.onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length === 0) return;
      activeIndex =
        (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length;
      renderList();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const action = filtered[activeIndex];
      if (action !== undefined) handlers.onRun(action.id);
    }
  });

  function renderList(): void {
    list.replaceChildren();
    if (filtered.length === 0) {
      list.append(el('li', { className: 'pc-palette__empty', text: t('palette.empty') }));
      return;
    }
    filtered.forEach((action, index) => {
      const item = el('li', {
        className: 'pc-palette__item',
        attrs: { role: 'option', 'aria-selected': String(index === activeIndex) },
      });
      item.append(
        icon(action.icon, 'pc-icon pc-icon--inline'),
        el('span', { className: 'pc-palette__label', text: action.label }),
      );
      if (action.hint !== '') item.append(el('kbd', { className: 'pc-kbd', text: action.hint }));
      if (index === activeIndex) item.classList.add('pc-palette__item--active');
      item.addEventListener('mousemove', () => {
        activeIndex = index;
        renderList();
      });
      item.addEventListener('click', () => handlers.onRun(action.id));
      list.append(item);
    });
  }

  renderList();

  return {
    element,
    update(open: boolean) {
      element.hidden = !open;
      if (open) {
        input.value = '';
        filtered = ACTIONS;
        activeIndex = 0;
        renderList();
      }
    },
    focus() {
      input.focus({ preventScroll: true });
    },
  };
}
