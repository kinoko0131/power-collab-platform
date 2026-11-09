/**
 * `@文件引用` 弹出层（renderer）。
 *
 * 候选来自 controller 对真实目录的查询；选中后由输入框插入相对路径。
 * 文件正文不在这里读取，回合时由主进程展开（见 file-ref-expander）。
 *
 * 作者：Sam（@sam）
 */
import type { MentionItem } from '../workspace-files-controller.js';

export interface MentionMenuOptions {
  readonly labels: { readonly empty: string; readonly loading: string };
  readonly query: (prefix: string) => Promise<readonly MentionItem[]>;
  readonly onPick: (item: MentionItem) => void;
}

export interface MentionMenu {
  readonly element: HTMLElement;
  /** 打开/刷新候选；prefix 为 `@` 之后的文本 */
  open(prefix: string): void;
  close(): void;
  readonly isOpen: () => boolean;
  /** 返回 true 表示事件已被弹出层消费 */
  handleKey(event: KeyboardEvent): boolean;
  destroy(): void;
}

export function createMentionMenu(options: MentionMenuOptions): MentionMenu {
  const element = document.createElement('div');
  element.className = 'pc-mention';
  element.hidden = true;
  element.setAttribute('role', 'listbox');

  let items: readonly MentionItem[] = [];
  let activeIndex = 0;
  let requestToken = 0;
  let open = false;

  const render = (): void => {
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'pc-mention__empty';
      empty.textContent = options.labels.empty;
      element.replaceChildren(empty);
      return;
    }
    const rows = items.map((item, index) => {
      const row = document.createElement('div');
      row.className = `pc-mention__row${index === activeIndex ? ' is-active' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === activeIndex));
      row.dataset['path'] = item.path;
      const name = document.createElement('span');
      name.className = 'pc-mention__name';
      name.textContent = item.path;
      const kind = document.createElement('span');
      kind.className = 'pc-mention__kind';
      kind.textContent = item.kind === 'dir' ? '目录' : '文件';
      row.append(name, kind);
      row.addEventListener('mousedown', (event) => {
        // 阻止输入框失焦，保证插入仍发生在当前光标处
        event.preventDefault();
        options.onPick(item);
        close();
      });
      return row;
    });
    element.replaceChildren(...rows);
  };

  const close = (): void => {
    open = false;
    element.hidden = true;
    element.replaceChildren();
  };

  return {
    element,
    open(prefix) {
      requestToken += 1;
      const current = requestToken;
      open = true;
      element.hidden = false;
      const loading = document.createElement('p');
      loading.className = 'pc-mention__empty';
      loading.textContent = options.labels.loading;
      element.replaceChildren(loading);
      void options.query(prefix).then((next) => {
        // 丢弃过期结果，避免快速输入时旧候选覆盖新候选
        if (current !== requestToken || !open) return;
        items = next;
        activeIndex = 0;
        render();
      });
    },
    close,
    isOpen: () => open,
    handleKey(event) {
      if (!open) return false;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return true;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (items.length > 0) {
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          activeIndex = (activeIndex + delta + items.length) % items.length;
          render();
        }
        return true;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        // 没有候选时不吞回车，交由发送逻辑处理
        if (items.length === 0) {
          close();
          return false;
        }
        event.preventDefault();
        const item = items[activeIndex];
        if (item !== undefined) {
          options.onPick(item);
          close();
        }
        return true;
      }
      return false;
    },
    destroy() {
      close();
      element.remove();
    },
  };
}
