/**
 * 对话主区：消息流 + 计划 + 审批 + 变更入口 + 输入器。
 * 流式文本只做渐入；审批出现后输入器禁用（spec/37 §4.3）。
 * 作者：Sam（@sam）
 */
import type { ChatMessage, TaskView, WorkbenchState } from '../types.js';
import { activeTask, toWorkState } from '../machine.js';
import { t } from '../i18n.js';
import { createApprovalCard } from './approval-card.js';
import { createComposer, type ComposerView } from './composer.js';
import { createPlanCard } from './plan-card.js';
import type { PageHandlers } from './handlers.js';
import { button, el, formatTime, icon, skeleton, stateBadge } from './primitives.js';

export interface ConversationView {
  readonly element: HTMLElement;
  readonly composer: ComposerView;
  update(state: WorkbenchState): void;
  focus(): void;
}

export function createConversationView(handlers: PageHandlers): ConversationView {
  const element = el('section', { className: 'pc-chat', attrs: { 'aria-label': t('chat.title') } });

  const head = el('header', { className: 'pc-chat__head' });
  const headMain = el('div', { className: 'pc-chat__headmain' });
  const title = el('h1', { className: 'pc-chat__title', text: t('chat.title') });
  const badgeSlot = el('span', { className: 'pc-chat__badge' });
  headMain.append(title, badgeSlot);
  const headActions = el('div', { className: 'pc-chat__headactions' });
  const openDiff = button(t('nav.diff'), {
    variant: 'ghost',
    size: 'sm',
    onClick: () => handlers.onPage('diff'),
  });
  const openTerminal = button(t('nav.terminal'), {
    variant: 'ghost',
    size: 'sm',
    onClick: () => handlers.onPage('terminal'),
  });
  headActions.append(openTerminal, openDiff);
  head.append(headMain, headActions);

  const scroll = el('div', { className: 'pc-chat__scroll' });
  const thread = el('div', {
    className: 'pc-thread',
    attrs: { role: 'log', 'aria-live': 'polite' },
  });
  const empty = el('div', { className: 'pc-chat__empty' });
  empty.append(
    el('h2', { text: t('chat.empty.title') }),
    el('p', { text: t('chat.empty.body') }),
    button(t('empty.title'), { variant: 'secondary', onClick: () => handlers.onPage('workbench') }),
  );
  const planSlot = el('div', { className: 'pc-chat__plan' });
  const approvalSlot = el('div', { className: 'pc-chat__approval' });
  const diffSlot = el('div', { className: 'pc-chat__diff' });
  const errorSlot = el('div', { className: 'pc-chat__error' });
  scroll.append(thread, empty, planSlot, approvalSlot, diffSlot, errorSlot);

  const composer = createComposer({
    onDraft: handlers.onDraft,
    onSend: handlers.onSend,
    onStop: handlers.onStop,
    onAttach: handlers.onAttach,
    onRemoveAttachment: handlers.onRemoveAttachment,
    onPermission: handlers.onPermission,
    onModel: handlers.onModel,
    onMenu: handlers.onMenu,
    onWorkspace: handlers.onWorkspace,
    onNotice: handlers.onNotice,
  });
  const composerWrap = el('div', { className: 'pc-chat__composer' });
  composerWrap.append(composer.element);

  element.append(head, scroll, composerWrap);

  const planCard = createPlanCard({
    approve: handlers.onApprovePlan,
    reject: handlers.onRejectPlan,
  });
  planSlot.append(planCard.element);

  const approvalCard = createApprovalCard({
    deny: handlers.onDeny,
    allowOnce: handlers.onAllowOnce,
    allowTask: handlers.onAllowTask,
  });
  approvalSlot.append(approvalCard.element);

  let lastMessageSignature = '';
  let lastBadgeState = '';
  let lastDiffId: string | null = null;
  let lastApprovalId: string | null = null;

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    const hasTask = task !== null;
    empty.hidden = hasTask;
    thread.hidden = !hasTask;
    headActions.hidden = !hasTask;
    composerWrap.hidden = !hasTask;
    composer.update(state);
    approvalCard.update(state);
    planCard.update(task ?? emptyTask());
    renderError(state);

    if (task === null) {
      title.textContent = t('chat.title');
      badgeSlot.replaceChildren();
      thread.replaceChildren();
      lastMessageSignature = '';
      lastApprovalId = null;
      diffSlot.replaceChildren();
      return;
    }

    title.textContent = task.title;
    // 取消落地后状态处直接显示“已取消”，不再叠加第二层说明
    const badgeState = `${task.runtimeStatus}|${task.cancelledAt === null || task.cancelledAt === undefined ? '' : 'cancelled'}`;
    if (badgeState !== lastBadgeState) {
      lastBadgeState = badgeState;
      badgeSlot.replaceChildren(
        stateBadge(
          toWorkState(task),
          task.cancelledAt !== null && task.cancelledAt !== undefined
            ? t('chat.cancelled')
            : undefined,
        ),
      );
    }

    // 审批请求出现时把卡片滚入视口，避免关键决策被计划卡挤出屏幕
    const approvalId = task.pendingApproval?.request.approvalRequestId ?? null;
    if (approvalId !== lastApprovalId) {
      lastApprovalId = approvalId;
      if (approvalId !== null) requestAnimationFrame(scrollToBottom);
    }

    const retry = state.retrying?.taskId === task.taskId ? state.retrying : null;
    const signature = `${messageSignature(task)}|${retry === null ? '' : `retry:${String(retry.attempt)}`}`;
    if (signature !== lastMessageSignature) {
      lastMessageSignature = signature;
      renderThread(task, state);
      scrollToBottom();
    } else if (task.messages.at(-1)?.streaming === true) {
      scrollToBottom();
    }

    if (task.diff?.diffId !== lastDiffId) {
      lastDiffId = task.diff?.diffId ?? null;
      renderDiffHint(task);
    }
  }

  function renderThread(task: TaskView, state: WorkbenchState): void {
    thread.replaceChildren();
    const retry = state.retrying?.taskId === task.taskId ? state.retrying : null;
    if (state.busy && task.messages.length === 0 && retry === null) {
      thread.append(skeleton(3, t('chat.skeleton')));
    }
    for (const message of task.messages) {
      thread.append(renderMessage(message));
    }
    if (retry !== null) {
      // 重试只占消息流一行，成功/失败清除后不留任何说明
      thread.append(
        el('div', {
          className: 'pc-msg pc-msg--assistant pc-msg__retrying',
          text: t('chat.retrying', { attempt: retry.attempt }),
        }),
      );
    } else if (state.busy && task.runtimeStatus !== 'awaiting_tool_approval') {
      const row = el('div', { className: 'pc-msg pc-msg--assistant pc-msg--thinking' });
      row.append(skeleton(2, t('chat.skeleton')));
      thread.append(row);
    }
  }

  function renderMessage(message: ChatMessage): HTMLElement {
    const article = el('article', {
      className: `pc-msg pc-msg--${message.role}${message.streaming === true ? ' pc-msg--streaming' : ''}`,
    });
    const meta = el('div', { className: 'pc-msg__meta' });
    const role =
      message.role === 'user'
        ? t('chat.you')
        : message.role === 'assistant'
          ? t('chat.assistant')
          : '系统';
    meta.append(
      el('span', { className: 'pc-msg__role', text: role }),
      el('span', { className: 'pc-msg__time', text: formatTime(message.at) }),
    );
    const body = el('div', { className: 'pc-msg__body' });
    body.textContent = message.text;
    if (message.streaming === true) {
      const caret = el('span', { className: 'pc-caret', attrs: { 'aria-hidden': 'true' } });
      body.append(caret);
      meta.append(el('span', { className: 'pc-msg__streaming', text: t('chat.streaming') }));
    }
    article.append(meta, body);
    if (message.truncated === true) {
      // 极简一行，不提供二级解释（避免噪音）
      article.append(el('div', { className: 'pc-msg__truncated', text: t('chat.truncated') }));
    }
    return article;
  }

  function renderDiffHint(task: TaskView): void {
    diffSlot.replaceChildren();
    if (task.diff === null) return;
    const files = `${String(task.diff.files.length)} 个文件`;
    const hint =
      task.diffAppliedAt !== null
        ? `${t('diff.applied')} · ${files}`
        : task.diffRevertedAt !== null
          ? `${t('diff.reverted')} · ${files}`
          : `变更集已生成 · ${files}`;
    const row = el('div', { className: 'pc-diffhint' });
    row.append(
      icon('diff', 'pc-icon pc-icon--inline'),
      el('span', { className: 'pc-diffhint__text', text: hint }),
      button(t('diff.apply'), {
        variant: 'primary',
        size: 'sm',
        disabled: task.diffAppliedAt !== null || task.diffRevertedAt !== null,
        onClick: handlers.onApplyDiff,
      }),
      button(t('nav.diff'), {
        variant: 'ghost',
        size: 'sm',
        onClick: () => handlers.onPage('diff'),
      }),
    );
    diffSlot.append(row);
  }

  function renderError(state: WorkbenchState): void {
    errorSlot.replaceChildren();
    if (state.error === null) return;
    const card = el('div', { className: 'pc-error', attrs: { role: 'alert' } });
    const body = el('div');
    body.append(
      el('strong', { text: t('error.title') }),
      el('span', { className: 'pc-error__message', text: state.error.message }),
      el('span', { className: 'pc-error__code', text: state.error.code }),
    );
    card.append(
      body,
      button(t('common.retry'), { variant: 'secondary', size: 'sm', onClick: handlers.onRetry }),
    );
    errorSlot.append(card);
  }

  function scrollToBottom(): void {
    scroll.scrollTop = scroll.scrollHeight;
  }

  return {
    element,
    composer,
    update,
    focus() {
      composer.focus();
    },
  };
}

function messageSignature(task: TaskView): string {
  const last = task.messages.at(-1);
  return [
    task.taskId,
    String(task.messages.length),
    last === undefined ? '' : String(last.text.length),
    last?.streaming === true ? '1' : '0',
  ].join('|');
}

/** 无任务时给计划卡一个空壳，避免上次的计划残留 */
function emptyTask(): TaskView {
  return {
    taskId: '',
    title: '',
    goal: '',
    createdAt: 0,
    updatedAt: 0,
    runtimeStatus: 'created',
    plan: null,
    messages: [],
    activities: [],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: null,
    pendingApproval: null,
  };
}
