/**
 * 左侧会话列表：状态徽标 + 待决策计数 + 更新时间。
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { SessionSummary } from '../types.js';
import { el, formatTime, icon } from './primitives.js';

export interface SessionListHandlers {
  readonly onSelect: (taskId: string) => void;
  readonly onNew: () => void;
}

export interface SessionListView {
  readonly element: HTMLElement;
  update(sessions: readonly SessionSummary[], activeTaskId: string | null): void;
}

export function createSessionList(handlers: SessionListHandlers): SessionListView {
  const element = el('aside', {
    className: 'pc-sessions',
    attrs: { 'aria-label': t('session.title') },
  });
  const head = el('div', { className: 'pc-sessions__head' });
  head.append(
    el('h2', { className: 'pc-sessions__title', text: t('session.title') }),
    el('span', { className: 'pc-sessions__count' }),
  );
  const create = el('button', {
    className: 'pc-btn pc-btn--primary pc-btn--block',
    attrs: { type: 'button' },
  });
  create.append(icon('chat', 'pc-icon pc-icon--inline'), el('span', { text: t('session.new') }));
  create.addEventListener('click', handlers.onNew);
  const empty = el('p', { className: 'pc-sessions__empty', text: t('session.empty') });
  const list = el('ol', { className: 'pc-sessions__list' });
  element.append(head, create, empty, list);

  let key = '';

  return {
    element,
    update(sessions: readonly SessionSummary[], activeTaskId: string | null): void {
      const nextKey = sessions
        .map(
          (item) =>
            `${item.taskId}:${item.state}:${String(item.updatedAt)}:${String(item.pendingDecision)}`,
        )
        .join('|');
      if (nextKey !== key) {
        key = nextKey;
        list.replaceChildren(...sessions.map((item) => renderSession(item, handlers)));
      }
      for (const node of list.querySelectorAll<HTMLElement>('[data-task-id]')) {
        const active = node.dataset['taskId'] === activeTaskId;
        node.classList.toggle('pc-session--active', active);
        node.setAttribute('aria-current', active ? 'true' : 'false');
      }
      empty.hidden = sessions.length > 0;
      const count = element.querySelector('.pc-sessions__count');
      if (count !== null) count.textContent = String(sessions.length);
    },
  };
}

function renderSession(item: SessionSummary, handlers: SessionListHandlers): HTMLElement {
  const row = el('li', {});
  const node = el('button', {
    className: 'pc-session',
    attrs: { type: 'button', 'data-task-id': item.taskId },
  });
  node.addEventListener('click', () => handlers.onSelect(item.taskId));
  const top = el('span', { className: 'pc-session__top' });
  top.append(
    el('span', { className: 'pc-session__title', text: item.title }),
    item.pendingDecision > 0
      ? el('span', {
          className: 'pc-session__pending',
          text: `${t('session.pending')} ${String(item.pendingDecision)}`,
        })
      : el('span', {
          className: `pc-session__state pc-session__state--${item.state.toLowerCase()}`,
          text: t(`state.${item.state}`),
        }),
  );
  node.append(top, el('span', { className: 'pc-session__meta', text: formatTime(item.updatedAt) }));
  row.appendChild(node);
  return row;
}
