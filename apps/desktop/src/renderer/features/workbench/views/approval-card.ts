/**
 * 审批卡：once | task 两档作用域；R3（或 allowTaskScope=false）只给拒绝/允许一次。
 * 300s 窗口与 90s 软提醒来自契约常量，卡片只做倒计时呈现。
 * 首次出现时焦点落在「拒绝」，Esc 不关闭卡片（必须显式决策）。
 * 作者：Sam（@sam）
 */
import type { PendingApproval, WorkbenchState } from '../types.js';
import {
  APPROVAL_SOFT_REMIND_MS,
  APPROVAL_WINDOW_MS,
  activeTask,
  remainingApprovalMs,
} from '../machine.js';
import { t } from '../i18n.js';
import { button, el, formatClock, timeRing } from './primitives.js';

export interface ApprovalCardHandlers {
  readonly deny: () => void;
  readonly allowOnce: () => void;
  readonly allowTask: () => void;
}

export interface ApprovalCardView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
}

export function createApprovalCard(handlers: ApprovalCardHandlers): ApprovalCardView {
  const element = el('section', {
    className: 'pc-approval',
    attrs: {
      role: 'dialog',
      'aria-modal': 'false',
      'aria-labelledby': 'pc-approval-title',
      'aria-describedby': 'pc-approval-summary',
    },
  });

  const main = el('div', { className: 'pc-approval__main' });
  const head = el('div', { className: 'pc-approval__head' });
  const titleWrap = el('div');
  titleWrap.append(
    el('h2', {
      className: 'pc-approval__title',
      text: t('approval.title'),
      attrs: { id: 'pc-approval-title' },
    }),
    el('p', { className: 'pc-approval__summary', attrs: { id: 'pc-approval-summary' } }),
  );
  head.append(titleWrap);

  const facts = el('dl', { className: 'pc-approval__facts' });

  const fact = (label: string): { wrap: HTMLElement; value: HTMLElement } => {
    const wrap = el('div', { className: 'pc-approval__fact' });
    const term = el('dt', { text: label });
    const value = el('dd');
    wrap.append(term, value);
    return { wrap, value };
  };

  const toolRow = fact(t('approval.tool'));
  const riskRow = fact(t('approval.risk'));
  const commandRow = fact(t('approval.command'));
  const pathsRow = fact(t('approval.paths'));
  facts.append(toolRow.wrap, riskRow.wrap, commandRow.wrap, pathsRow.wrap);

  const taskNote = t('approval.task.note');
  const soft = el('p', {
    className: 'pc-approval__soft',
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  const expired = el('p', { className: 'pc-approval__expired', text: t('approval.expired') });

  const actions = el('div', { className: 'pc-approval__actions' });
  const deny = button(t('approval.deny'), {
    variant: 'secondary',
    onClick: handlers.deny,
    ariaLabel: `${t('approval.deny')}（推荐，默认焦点）`,
  });
  const once = button(t('approval.once'), { variant: 'primary', onClick: handlers.allowOnce });
  const task = button(t('approval.task'), { variant: 'secondary', onClick: handlers.allowTask });
  // C-08：授权范围说明改为按钮 tooltip，不再占正文行
  task.title = taskNote;
  actions.append(deny, once, task);

  main.append(head, facts, soft, expired, actions);

  const ringSlot = el('div', { className: 'pc-approval__ring' });
  element.append(main, ringSlot);

  let lastRequestId: string | null = null;
  let lastScopeVisible: boolean | null = null;
  let lastRemainingBucket = -1;

  function update(state: WorkbenchState): void {
    const pending: PendingApproval | null = activeTask(state)?.pendingApproval ?? null;
    if (pending === null) {
      element.hidden = true;
      lastRequestId = null;
      return;
    }
    element.hidden = false;
    const request = pending.request;
    if (lastRequestId !== request.approvalRequestId) {
      lastRequestId = request.approvalRequestId;
      lastScopeVisible = null;
      lastRemainingBucket = -1;
      renderRequest(pending);
      deny.focus({ preventScroll: true });
    }
    const remaining = remainingApprovalMs(pending, state.now);
    const bucket = Math.ceil(remaining / 1_000);
    if (bucket !== lastRemainingBucket) {
      lastRemainingBucket = bucket;
      // C-08：可视只剩时间环；精确秒数留在读屏文本里
      ringSlot.replaceChildren(
        timeRing(remaining, APPROVAL_WINDOW_MS, ''),
        el('span', {
          className: 'pc-sr-only',
          text: t('approval.remaining', { time: formatClock(remaining) }),
        }),
      );
      const finished = remaining === 0;
      deny.disabled = finished;
      once.disabled = finished;
      task.disabled = finished;
      expired.hidden = !finished;
      soft.hidden = finished || remaining > APPROVAL_SOFT_REMIND_MS;
      if (!soft.hidden) {
        soft.textContent = t('approval.soft', { n: String(Math.ceil(remaining / 1_000)) });
      }
    }
  }

  function renderRequest(pending: PendingApproval): void {
    const request = pending.request;
    const summary = element.querySelector('.pc-approval__summary');
    if (summary !== null) summary.textContent = request.summary;
    riskRow.value.textContent = t(`risk.${request.risk}`);
    // C-07：命令存在时只留"命令"一行；没有命令预览（如文件写入）时才用"工具"行兜底
    const hasCommand = request.preview.command !== undefined;
    toolRow.wrap.hidden = hasCommand;
    commandRow.wrap.hidden = !hasCommand;
    toolRow.value.textContent = request.tool;
    commandRow.value.replaceChildren(
      request.preview.command === undefined
        ? el('span')
        : el('code', { text: request.preview.command }),
    );
    pathsRow.wrap.hidden = request.preview.paths === undefined;
    pathsRow.value.replaceChildren(
      ...(request.preview.paths ?? []).map((path) =>
        el('code', { className: 'pc-approval__path', text: path }),
      ),
    );
    const scopeVisible = request.allowTaskScope && request.risk !== 'R3';
    if (lastScopeVisible !== scopeVisible) {
      lastScopeVisible = scopeVisible;
      task.hidden = !scopeVisible;
    }
    soft.hidden = true;
    expired.hidden = true;
    deny.disabled = false;
    once.disabled = false;
    task.disabled = false;
  }

  return { element, update };
}

/** 供测试断言的常量出口，避免测试硬编码数字 */
export const approvalWindowMs = APPROVAL_WINDOW_MS;
export const approvalSoftRemindMs = APPROVAL_SOFT_REMIND_MS;
