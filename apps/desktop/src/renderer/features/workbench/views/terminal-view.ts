/**
 * PG-TERMINAL：只读命令输出 + 取消在途命令。
 * 渲染层不解析、不改写输出；取消只是请求，未返回前仍显示「执行中」。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { TaskView } from '../types.js';
import { button, el, formatTime } from './primitives.js';

export interface TerminalViewHandlers {
  readonly onCancel: () => void;
}

export interface TerminalView {
  readonly element: HTMLElement;
  update(task: TaskView | null, now: number): void;
}

export function createTerminalView(handlers: TerminalViewHandlers): TerminalView {
  const element = el('section', {
    className: 'pc-terminal',
    attrs: { 'aria-label': t('terminal.title') },
  });
  const header = el('header', { className: 'pc-pagehead' });
  const titles = el('div', {});
  titles.append(
    el('h1', { className: 'pc-pagehead__title', text: t('terminal.title') }),
    el('p', { className: 'pc-pagehead__sub', text: t('terminal.subtitle') }),
  );
  const cancel = button(t('terminal.cancel'), { variant: 'danger', onClick: handlers.onCancel });
  header.append(titles, cancel);

  const meta = el('div', { className: 'pc-terminal__meta' });
  const empty = el('div', { className: 'pc-terminal__empty' });
  empty.append(el('h2', { text: t('terminal.title') }), el('p', { text: t('terminal.empty') }));
  const output = el('pre', {
    className: 'pc-terminal__output',
    attrs: { role: 'log', 'aria-live': 'polite', tabindex: '0' },
  });
  const note = el('p', { className: 'pc-terminal__note', text: t('terminal.readonly') });
  element.append(header, meta, empty, output, note);

  let key = '';

  return {
    element,
    update(task: TaskView | null, now: number): void {
      const terminal = task?.terminal ?? null;
      const hasTerminal = terminal !== null;
      empty.hidden = hasTerminal;
      output.hidden = !hasTerminal;
      meta.hidden = !hasTerminal;
      cancel.disabled = terminal === null || !terminal.running;
      if (terminal === null || task === null) {
        key = '';
        output.textContent = '';
        meta.replaceChildren();
        return;
      }
      const nextKey = `${terminal.taskId}:${String(terminal.lines.length)}:${String(terminal.running)}:${String(terminal.cancelledAt)}`;
      if (nextKey !== key) {
        key = nextKey;
        output.replaceChildren(...terminal.lines.map(renderLine));
        output.scrollTop = output.scrollHeight;
      }
      const badge = terminal.running
        ? el('span', { className: 'pc-badge pc-badge--run', text: t('terminal.running') })
        : el('span', { className: 'pc-badge pc-badge--warn', text: t('terminal.cancelled') });
      const cmd = el('div', { className: 'pc-terminal__cmd' });
      cmd.append(
        el('span', { className: 'pc-terminal__label', text: t('terminal.command') }),
        el('code', { text: terminal.command }),
      );
      const cwd = el('div', { className: 'pc-terminal__cmd' });
      cwd.append(
        el('span', { className: 'pc-terminal__label', text: t('terminal.cwd') }),
        el('span', { className: 'pc-mono', text: terminal.cwd }),
      );
      meta.replaceChildren(
        badge,
        cmd,
        cwd,
        el('span', { className: 'pc-terminal__time', text: formatTime(now) }),
      );
    },
  };
}

function renderLine(line: {
  readonly seq: number;
  readonly stream: 'stdout' | 'stderr' | 'system';
  readonly text: string;
}): HTMLElement {
  if (line.stream === 'system') {
    return el('span', { className: 'pc-line pc-line--system', text: `· ${line.text}` });
  }
  return el('span', {
    className: `pc-line pc-line--${line.stream}`,
    text: `${String(line.seq).padStart(3, '0')}  ${line.text}`,
  });
}
