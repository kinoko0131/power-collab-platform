/**
 * 终端面板（P1）：真实命令输入、实时输出、取消。
 *
 * 只渲染主进程真实推送的行：没有输出时不占空白块，也没有任何演示数据。
 * 面板跟随当前会话（activeTask），会话切换后展示该会话自己的终端状态。
 *
 * 作者：Sam（@sam）
 */
import type { GatewayResult, TaskView, WorkbenchState } from '../types.js';
import { activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { button, el, icon } from './primitives.js';

export interface TerminalPanelHandlers {
  readonly onRun: (command: string) => Promise<GatewayResult<{ terminalId: string }>>;
  readonly onCancel: (terminalId: string) => Promise<GatewayResult<{ cancelled: boolean }>>;
}

export interface TerminalPanelView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
  setOpen(open: boolean): void;
  isOpen(): boolean;
  focus(): void;
}

export function createTerminalPanel(handlers: TerminalPanelHandlers): TerminalPanelView {
  const element = el('aside', {
    className: 'pc-terminal',
    attrs: { 'aria-label': t('terminal.title') },
  });

  const head = el('div', { className: 'pc-terminal__head' });
  const title = el('span', { className: 'pc-terminal__title' });
  title.append(
    icon('terminal', 'pc-icon pc-icon--tiny'),
    el('span', { text: t('terminal.title') }),
  );
  const status = el('span', { className: 'pc-terminal__status' });
  const close = el('button', {
    className: 'pc-iconbtn',
    attrs: { type: 'button', 'aria-label': t('terminal.close'), title: t('terminal.close') },
  });
  close.append(icon('close', 'pc-icon pc-icon--tiny'));
  close.addEventListener('click', () => setOpen(false));
  head.append(title, status, close);

  const output = el('div', {
    className: 'pc-terminal__output',
    attrs: { role: 'log', 'aria-live': 'polite' },
  });
  output.hidden = true;

  const form = el('form', { className: 'pc-terminal__form' });
  const input = el('input', {
    className: 'pc-terminal__input',
    attrs: {
      type: 'text',
      placeholder: t('terminal.placeholder'),
      'aria-label': t('terminal.input'),
      autocomplete: 'off',
      spellcheck: 'false',
    },
  });
  const run = button(t('terminal.run'), {
    variant: 'primary',
    size: 'sm',
    onClick: () => void submit(),
  });
  const cancel = button(t('terminal.cancel'), {
    variant: 'secondary',
    size: 'sm',
    onClick: () => void requestCancel(),
  });
  cancel.hidden = true;
  form.append(input, run, cancel);
  // 输入框回车等同运行；按钮本身是 type=button，不会二次触发提交
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });

  const errorNote = el('div', { className: 'pc-terminal__error', attrs: { role: 'alert' } });
  errorNote.hidden = true;

  element.append(head, output, form, errorNote);

  let open = false;
  let pending = false;
  let cancelling = false;
  let lastTask: TaskView | null = null;
  let lastSignature = '';
  let lastStatus = '';

  element.hidden = true;

  function setOpen(next: boolean): void {
    open = next;
    element.hidden = !next;
    if (next) input.focus();
  }

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    lastTask = task;
    element.hidden = !open || task === null;
    if (task === null) {
      output.replaceChildren();
      output.hidden = true;
      lastSignature = '';
      lastStatus = '';
      return;
    }
    const terminal = task.terminal;
    const running = terminal?.running === true;
    const terminalId = terminal?.terminalId ?? null;

    // 按钮只做真实动作：没有运行中的真实终端就不显示取消
    run.disabled = pending || running;
    input.disabled = pending;
    cancel.hidden = !(running && terminalId !== null);
    cancel.disabled = pending || cancelling;

    const nextStatus = cancelling
      ? t('terminal.cancelling')
      : terminal === null
        ? ''
        : running
          ? t('terminal.status.running')
          : terminal.cancelledAt !== null
            ? t('terminal.status.cancelled')
            : t('terminal.status.exit');
    if (nextStatus !== lastStatus) {
      lastStatus = nextStatus;
      status.textContent = nextStatus;
      status.hidden = nextStatus.length === 0;
    }

    const lines = terminal?.lines ?? [];
    const last = lines.at(-1);
    const signature = `${terminal?.terminalId ?? ''}|${String(lines.length)}|${String(last?.seq ?? 0)}|${String(last?.text.length ?? 0)}`;
    if (signature === lastSignature) return;
    lastSignature = signature;
    output.replaceChildren();
    // 空态不渲染空块：没有行就整块隐藏
    output.hidden = lines.length === 0;
    for (const line of lines)
      output.append(renderLine(line.stream, line.text, line.truncated === true));
    output.scrollTop = output.scrollHeight;
  }

  function renderLine(stream: string, text: string, truncated: boolean): HTMLElement {
    return el('div', {
      className: `pc-terminal__line pc-terminal__line--${stream}${truncated ? ' pc-terminal__line--truncated' : ''}`,
      // 保留命令原生空白（缩进/对齐）；不解析 ANSI，也不做 HTML 注入
      text: text.length === 0 ? ' ' : text,
    });
  }

  function showError(message: string): void {
    errorNote.textContent = message;
    errorNote.hidden = false;
  }

  async function submit(): Promise<void> {
    const command = input.value.trim();
    if (command.length === 0 || pending) return;
    pending = true;
    errorNote.hidden = true;
    syncControls();
    const result = await handlers.onRun(command);
    pending = false;
    if (!result.ok) showError(result.error.message);
    else input.value = '';
    syncControls();
  }

  async function requestCancel(): Promise<void> {
    const terminalId = lastTask?.terminal?.terminalId ?? null;
    if (terminalId === null || pending || cancelling) return;
    cancelling = true;
    errorNote.hidden = true;
    syncControls();
    const result = await handlers.onCancel(terminalId);
    cancelling = false;
    if (!result.ok) showError(result.error.message);
    else if (!result.value.cancelled) showError(t('terminal.cancel.none'));
    syncControls();
  }

  /** 本地忙碌态同步：不等下一次状态回包也能禁用按钮，避免重复点击 */
  function syncControls(): void {
    const running = lastTask?.terminal?.running === true;
    const terminalId = lastTask?.terminal?.terminalId ?? null;
    run.disabled = pending || running;
    input.disabled = pending;
    cancel.hidden = !(running && terminalId !== null);
    cancel.disabled = pending || cancelling;
    if (cancelling) {
      status.textContent = t('terminal.cancelling');
      status.hidden = false;
      lastStatus = t('terminal.cancelling');
    }
  }

  return {
    element,
    update,
    setOpen,
    isOpen: () => open,
    focus: () => input.focus(),
  };
}
