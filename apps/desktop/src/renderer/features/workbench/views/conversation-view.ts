/**
 * 对话主区：消息流 + 计划 + 审批 + 悬浮输入器 + 右侧伴随面板。
 * 变更与终端没有可达的真实事件，对话流与面板均不提供入口。
 * 作者：Sam（@sam）
 */
import type { ChatMessage, TaskView, WorkbenchState } from '../types.js';
import { activeTask, toWorkState } from '../machine.js';
import { t } from '../i18n.js';
import { createApprovalCard } from './approval-card.js';
import { createComposer, type ComposerView } from './composer.js';
import { createDiffCard } from './diff-card.js';
import { createPlanCard } from './plan-card.js';
import { createSkillPicker } from '../skills/skill-picker.js';
import type { PageHandlers } from './handlers.js';
import { button, el, formatTime, icon, skeleton, stateBadge } from './primitives.js';
import { createPreviewPanel } from './preview-panel.js';
import { createTaskPanel } from './task-panel-view.js';
import { createTerminalPanel } from './terminal-panel.js';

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
  // P1 终端：只有网关真实接通（两个回调都在）时才创建入口与面板
  const terminal =
    handlers.onRunTerminal !== undefined && handlers.onCancelTerminal !== undefined
      ? createTerminalPanel({
          onRun: handlers.onRunTerminal,
          onCancel: handlers.onCancelTerminal,
        })
      : null;
  const terminalToggle = el('button', {
    className: 'pc-chat__panelbtn',
    attrs: { type: 'button', 'aria-label': t('terminal.title'), title: t('terminal.title') },
  });
  terminalToggle.append(
    icon('terminal', 'pc-icon pc-icon--inline'),
    el('span', { text: t('terminal.title') }),
  );
  terminalToggle.hidden = true;
  if (terminal !== null) {
    terminalToggle.addEventListener('click', () => terminal.setOpen(!terminal.isOpen()));
    headActions.append(terminalToggle);
  }
  headActions.append(panelToggle);
  // 会话头部技能入口：只在有活动任务时显示，选择写入会话索引
  const skillPicker = createSkillPicker({ onNotice: handlers.onNotice });
  headActions.prepend(skillPicker.element);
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
  const errorSlot = el('div', { className: 'pc-chat__error' });
  scroll.append(thread, empty, planSlot, approvalSlot, errorSlot);

  const composer = createComposer(
    {
      onDraft: handlers.onDraft,
      onSend: handlers.onSend,
      onStop: handlers.onStop,
      onModel: handlers.onModel,
      onMenu: handlers.onMenu,
      onNotice: handlers.onNotice,
    },
    handlers.mentionQuery === undefined ? {} : { mentionQuery: handlers.mentionQuery },
  );
  const composerWrap = el('div', { className: 'pc-chat__composer' });
  composerWrap.append(composer.element);

  const panel = createTaskPanel({
    onRevoke: handlers.onRevokePreauth,
    onOpenArtifact: handlers.onOpenArtifact,
    onClose: () => panel.setOpen(false),
    onOpenChange: (open) => {
      panelToggle.hidden = open;
    },
  });
  // 右侧只有一个附属面板位：任务面板与预览互斥，避免两栏同时展开把对话列挤到不可读
  panelToggle.addEventListener('click', () => {
    preview.setOpen(false);
    panel.setOpen(true);
  });
  panel.element.hidden = true;
  panelToggle.hidden = true;

  // 预览面板随会话：关闭即整块移除，没有地址时不占位（空态不渲染空块）
  const preview = createPreviewPanel({
    onClose: () => preview.setOpen(false),
    onOpenChange: (open) => {
      previewToggle.hidden = open;
    },
  });
  const previewToggle = el('button', {
    className: 'pc-chat__panelbtn',
    attrs: { type: 'button', 'aria-label': t('preview.open'), title: t('preview.open') },
  });
  previewToggle.append(
    icon('eye', 'pc-icon pc-icon--inline'),
    el('span', { text: t('preview.open') }),
  );
  previewToggle.addEventListener('click', () => {
    panel.setOpen(false);
    preview.setOpen(true);
  });
  previewToggle.hidden = true;
  headActions.append(previewToggle);

  const col = el('div', { className: 'pc-chat__col' });
  col.append(scroll);
  // 终端挂在对话列底部（输入器上方），跟随当前会话
  if (terminal !== null) col.append(terminal.element);
  col.append(composerWrap);
  const body = el('div', { className: 'pc-chat__body' });
  body.append(col, panel.element, preview.element);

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

  // 变更卡片跟随对话流：仅在存在真实 diff 或只读预览时出现
  const diffCard = createDiffCard({
    onApply: handlers.onApplyDiff,
    onRevert: handlers.onRevertDiff,
    onHunkDecision: handlers.onHunkDecision,
  });

  let lastMessageSignature = '';
  let lastBadgeState = '';
  let lastApprovalId: string | null = null;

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
    terminal?.update(state);
    terminalToggle.hidden = !hasTask || (terminal?.isOpen() ?? true);
    preview.update(state);
    previewToggle.hidden = !hasTask || preview.isOpen();
    composer.update(state);
    panel.update(state);
    skillPicker.update(state);
    approvalCard.update(state);
    planCard.update(task ?? emptyTask());
    renderError(state);

    if (task === null) {
      title.textContent = t('chat.title');
      badgeSlot.replaceChildren();
      thread.replaceChildren();
      lastMessageSignature = '';
      lastApprovalId = null;
      return;
    }

    title.textContent = task.title;
    diffCard.update(task);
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
    const signature = `${messageSignature(task)}|${retry === null ? '' : `retry:${String(retry.attempt)}`}|diff:${diffSignature(task)}`;
    if (signature !== lastMessageSignature) {
      lastMessageSignature = signature;
      renderThread(task, state);
      scrollToBottom();
    } else if (task.messages.at(-1)?.streaming === true) {
      scrollToBottom();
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
    // 变更卡片紧跟在消息之后，成为对话的一部分，而不是独立产物栏
    if (task.diff !== null || (task.diffPreview?.length ?? 0) > 0) {
      thread.append(diffCard.element);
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
    // 按契约原因给出可行动出口；没有对应出口时保留“重试”，不伪造其他动作
    const action = errorAction(state.error.recoverAction);
    card.append(
      body,
      button(action.label, { variant: 'secondary', size: 'sm', onClick: action.onClick }),
    );
    errorSlot.append(card);
  }

  /**
   * `rebind-project` 有两种真实处境，必须分开：
   * - 已绑过项目（目录移动/改名）→「重新绑定项目」走带校验的 workspace.open(rebindProjectId)；
   * - 从未绑过项目（首次使用，会话无归属）→ 没有可重绑的对象，只能「选择项目目录」新建归属。
   * 把后者也显示成「重新绑定」，用户点下去只会得到"没有可重新绑定的项目"，回合就此卡死。
   */
  function errorAction(recoverAction: string): { label: string; onClick: () => void } {
    if (recoverAction === 'rebind-project') {
      // 探针缺席（旧装配）时沿用原出口：未知不等于"没有可绑的对象"
      const hasTarget = handlers.hasRebindTarget === undefined || handlers.hasRebindTarget();
      if (hasTarget && handlers.onRebindProject !== undefined) {
        return { label: t('error.rebind'), onClick: handlers.onRebindProject };
      }
      if (handlers.onPickProject !== undefined) {
        return { label: t('error.pickProject'), onClick: handlers.onPickProject };
      }
    }
    if (recoverAction === 'trust-workspace' && handlers.onTrustWorkspace !== undefined) {
      return { label: t('error.trust'), onClick: handlers.onTrustWorkspace };
    }
    return { label: t('common.retry'), onClick: handlers.onRetry };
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

/** 变更区签名：出现/应用/回滚/预览变化时重排对话流 */
function diffSignature(task: TaskView): string {
  return [
    task.diff?.diffId ?? '',
    task.diffRef?.diffId ?? '',
    String(task.diffAppliedAt ?? ''),
    String(task.diffRevertedAt ?? ''),
    String(task.diffPreview?.length ?? 0),
  ].join(',');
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
