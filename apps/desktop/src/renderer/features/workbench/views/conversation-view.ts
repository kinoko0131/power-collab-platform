/**
 * 对话主区：消息流 + 计划 + 审批 + 变更/终端卡片 + 悬浮输入器 + 右侧伴随面板。
 * 变更与终端不再独立成页，只在对话流出现入口，详情在伴随面板里看。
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
import { createTaskPanel, diffContent } from './task-panel-view.js';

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
  // 面板关闭后唯一的重开入口：图标 + 文字，避免只留一个难以发现的点
  const panelToggle = el('button', {
    className: 'pc-chat__panelbtn',
    attrs: { type: 'button', 'aria-label': t('panel.open'), title: t('panel.open') },
  });
  panelToggle.append(
    icon('panel', 'pc-icon pc-icon--inline'),
    el('span', { text: t('panel.open') }),
  );
  headActions.append(panelToggle);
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
  const terminalSlot = el('div', { className: 'pc-chat__diff' });
  const errorSlot = el('div', { className: 'pc-chat__error' });
  scroll.append(thread, empty, planSlot, approvalSlot, diffSlot, terminalSlot, errorSlot);

  const composer = createComposer({
    onDraft: handlers.onDraft,
    onSend: handlers.onSend,
    onStop: handlers.onStop,
    onModel: handlers.onModel,
    onMenu: handlers.onMenu,
    onNotice: handlers.onNotice,
  });
  const composerWrap = el('div', { className: 'pc-chat__composer' });
  composerWrap.append(composer.element);

  const panel = createTaskPanel({
    onRevoke: handlers.onRevokePreauth,
    onClose: () => panel.setOpen(false),
    onOpenChange: (open) => {
      panelToggle.hidden = open;
    },
    onApplyDiff: handlers.onApplyDiff,
    onRevertDiff: handlers.onRevertDiff,
    onCancelTerminal: handlers.onCancelTerminal,
  });
  panelToggle.addEventListener('click', () => panel.setOpen(true));
  panel.element.hidden = true;
  panelToggle.hidden = true;

  const col = el('div', { className: 'pc-chat__col' });
  col.append(scroll, composerWrap);
  const body = el('div', { className: 'pc-chat__body' });
  body.append(col, panel.element);

  element.append(head, body);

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
  let lastDiffKey = '';
  let lastTerminalKey = '';
  let lastApprovalId: string | null = null;
  let diffExpanded = false;

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    const hasTask = task !== null;
    empty.hidden = hasTask;
    thread.hidden = !hasTask;
    headActions.hidden = !hasTask;
    composerWrap.hidden = !hasTask;
    // 无任务时面板整块不出现；有任务时按用户上次的折叠状态显示
    if (!hasTask) panel.element.hidden = true;
    else panel.element.hidden = !panel.isOpen();
    panelToggle.hidden = !hasTask || panel.isOpen();
    composer.update(state);
    panel.update(state);
    approvalCard.update(state);
    planCard.update(task ?? emptyTask());
    renderError(state);

    if (task === null) {
      title.textContent = t('chat.title');
      badgeSlot.replaceChildren();
      thread.replaceChildren();
      lastMessageSignature = '';
      lastApprovalId = null;
      lastDiffKey = '';
      lastTerminalKey = '';
      diffSlot.replaceChildren();
      terminalSlot.replaceChildren();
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

    renderDiffCard(task);
    renderTerminalCard(task);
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
    if (message.role === 'system') {
      // 系统态压成一行弱化文字，不再占一整块气泡
      const line = el('div', {
        className: 'pc-msg pc-msg--system',
        text: `${message.text} · ${formatTime(message.at)}`,
      });
      return line;
    }
    const article = el('article', {
      className: `pc-msg pc-msg--${message.role}${message.streaming === true ? ' pc-msg--streaming' : ''}`,
    });
    const meta = el('div', { className: 'pc-msg__meta' });
    if (message.role === 'assistant') {
      const avatar = el('span', { className: 'pc-msg__avatar', attrs: { 'aria-hidden': 'true' } });
      avatar.append(icon('spark', 'pc-icon pc-icon--tiny'));
      meta.append(
        avatar,
        el('span', { className: 'pc-msg__role', text: t('chat.assistant') }),
        el('span', { className: 'pc-msg__time', text: formatTime(message.at) }),
      );
    } else {
      meta.append(
        el('span', { className: 'pc-msg__role', text: t('chat.you') }),
        el('span', { className: 'pc-msg__time', text: formatTime(message.at) }),
      );
    }
    const text = el('div', { className: 'pc-msg__body' });
    text.textContent = message.text;
    if (message.streaming === true) {
      const caret = el('span', { className: 'pc-caret', attrs: { 'aria-hidden': 'true' } });
      text.append(caret);
      meta.append(el('span', { className: 'pc-msg__streaming', text: t('chat.streaming') }));
    }
    article.append(meta, text);
    if (message.truncated === true) {
      // 极简一行，不提供二级解释（避免噪音）
      article.append(el('div', { className: 'pc-msg__truncated', text: t('chat.truncated') }));
    }
    return article;
  }

  /** 变更卡片：摘要一行 + 展开真实 diff + 跳到右侧面板 */
  function renderDiffCard(task: TaskView): void {
    const diff = task.diff;
    const key =
      diff === null
        ? ''
        : `${diff.diffId}|${String(task.diffAppliedAt)}|${String(task.diffRevertedAt)}`;
    if (key === lastDiffKey) return;
    lastDiffKey = key;
    diffSlot.replaceChildren();
    diffExpanded = false;
    if (diff === null || diff.files.length === 0) return;

    const files = `${String(diff.files.length)} 个文件`;
    const status =
      task.diffAppliedAt !== null
        ? t('diff.applied')
        : task.diffRevertedAt !== null
          ? t('diff.reverted')
          : t('chat.diff.card');
    const card = el('div', { className: 'pc-diffcard' });
    const row = el('div', { className: 'pc-diffcard__head' });
    row.append(
      icon('diff', 'pc-icon pc-icon--inline'),
      el('span', { className: 'pc-diffcard__text', text: `${status} · ${files}` }),
    );
    const apply = button(t('diff.apply'), {
      variant: 'primary',
      size: 'sm',
      // 没有检查点无法回退，应用也不可用；已应用/已回退后不再提供重复动作
      disabled:
        task.diffAppliedAt !== null || task.diffRevertedAt !== null || diff.checkpointId === '',
      onClick: handlers.onApplyDiff,
    });
    const toggle = button(t('chat.diff.expand'), {
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        diffExpanded = !diffExpanded;
        detail.hidden = !diffExpanded;
        toggle.textContent = diffExpanded ? t('chat.diff.collapse') : t('chat.diff.expand');
      },
    });
    const openPanel = button(t('panel.tab.diff'), {
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        panel.setOpen(true);
        panel.showTab('diff');
      },
    });
    row.append(apply, toggle, openPanel);
    const detail = el('div', { className: 'pc-diffcard__body' });
    detail.hidden = true;
    detail.append(diffContent(diff));
    card.append(row, detail);
    diffSlot.append(card);
  }

  /** 终端卡片：只在真的有命令输出时出现，点开进右侧终端视图 */
  function renderTerminalCard(task: TaskView): void {
    const terminal = task.terminal;
    const key =
      terminal === null
        ? ''
        : `${terminal.command}|${terminal.running ? '1' : '0'}|${String(terminal.lines.length)}`;
    if (key === lastTerminalKey) return;
    lastTerminalKey = key;
    terminalSlot.replaceChildren();
    if (terminal === null) return;
    const card = el('div', { className: 'pc-diffcard' });
    const row = el('div', { className: 'pc-diffcard__head' });
    row.append(
      icon('terminal', 'pc-icon pc-icon--inline'),
      el('span', {
        className: 'pc-diffcard__text',
        text: `${t('chat.terminal.card')} · ${terminal.command}`,
      }),
      button(t('chat.terminal.open'), {
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          panel.setOpen(true);
          panel.showTab('terminal');
        },
      }),
    );
    card.append(row);
    terminalSlot.append(card);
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
