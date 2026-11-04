/**
 * 对话伴随面板：任务摘要（待办 / 文件）、变更视图、终端视图。
 * 只渲染有真实数据的分组：没有计划就不放空壳，没有 diff / 终端就不出现对应 tab。
 * 作者：Sam（@sam）
 */
import type {
  ActivityLine,
  DiffProposal,
  PlanStep,
  TaskView,
  TerminalState,
  WorkbenchState,
} from '../types.js';
import { PREAUTH_WINDOW_MS, activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { el, formatClock, formatTime, icon } from './primitives.js';

export type CompanionTab = 'summary' | 'diff' | 'terminal';

export interface TaskPanelHandlers {
  readonly onRevoke: () => void;
  readonly onClose: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApplyDiff: () => void;
  readonly onRevertDiff: () => void;
  readonly onCancelTerminal: () => void;
}

export interface TaskPanelView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
  setOpen(open: boolean): void;
  isOpen(): boolean;
  showTab(tab: CompanionTab): void;
}

export function createTaskPanel(handlers: TaskPanelHandlers): TaskPanelView {
  const element = el('aside', {
    className: 'pc-companion',
    attrs: { 'aria-label': t('panel.summary') },
  });

  const head = el('div', { className: 'pc-companion__head' });
  const title = el('h2', { className: 'pc-companion__title', text: t('panel.summary') });
  const close = el('button', {
    className: 'pc-iconbtn',
    attrs: { type: 'button', 'aria-label': t('panel.close'), title: t('panel.close') },
  });
  close.append(icon('close', 'pc-icon pc-icon--tiny'));
  close.addEventListener('click', () => setOpen(false));
  head.append(title, close);

  /* 视图切换：只在有真实数据时出现对应 tab，避免空壳 */
  const tabs = el('div', { className: 'pc-companion__tabs', attrs: { role: 'tablist' } });
  const tabButtons = new Map<CompanionTab, HTMLButtonElement>();
  const addTab = (tab: CompanionTab, label: string): HTMLButtonElement => {
    const button = el('button', {
      className: 'pc-companion__tab',
      attrs: { type: 'button', role: 'tab', 'aria-selected': 'false' },
      text: label,
    });
    button.addEventListener('click', () => showTab(tab));
    tabButtons.set(tab, button);
    tabs.append(button);
    return button;
  };
  addTab('summary', t('panel.tab.summary'));
  const diffTab = addTab('diff', t('panel.tab.diff'));
  const termTab = addTab('terminal', t('panel.tab.terminal'));
  diffTab.hidden = true;
  termTab.hidden = true;

  const body = el('div', { className: 'pc-companion__body' });
  const summaryPane = el('div', {
    className: 'pc-companion__pane',
    attrs: { role: 'tabpanel' },
  });
  const diffPane = el('div', {
    className: 'pc-companion__pane',
    attrs: { role: 'tabpanel' },
  });
  const terminalPane = el('div', {
    className: 'pc-companion__pane',
    attrs: { role: 'tabpanel' },
  });
  diffPane.hidden = true;
  terminalPane.hidden = true;

  const preauthSlot = el('div', { className: 'pc-companion__preauth' });
  const stepsSection = el('section', { className: 'pc-companion__section' });
  const stepsHead = el('h3', { text: t('panel.todos') });
  const stepsList = el('ol', { className: 'pc-steplist' });
  stepsSection.append(stepsHead, stepsList);

  const filesSection = el('section', { className: 'pc-companion__section' });
  const filesHead = el('h3', { text: t('panel.files') });
  const filesList = el('div', { className: 'pc-companion__files' });
  filesSection.append(filesHead, filesList);
  // 没有真实文件时不渲染整块，连“文件”标题也不留
  filesSection.hidden = true;

  const timelineSection = el('section', { className: 'pc-companion__section' });
  const timelineHead = el('h3', { text: t('task.timeline') });
  const timeline = el('ol', { className: 'pc-timeline' });
  timelineSection.append(timelineHead, timeline);
  timelineSection.hidden = true;

  summaryPane.append(preauthSlot, stepsSection, filesSection, timelineSection);
  body.append(summaryPane, diffPane, terminalPane);
  element.append(head, tabs, body);

  let open = true;
  let activeTab: CompanionTab = 'summary';
  let lastTaskId: string | null = null;
  let lastSteps: string | null = null;
  let lastTimeline: string | null = null;
  let lastFiles = '';
  let lastDiff = '';
  let lastTerminal = '';
  let lastPreauth = '';

  function setOpen(next: boolean): void {
    open = next;
    element.hidden = !next;
    handlers.onOpenChange(next);
  }

  function showTab(tab: CompanionTab): void {
    if (!tabButtons.has(tab)) return;
    activeTab = tab;
    for (const [key, button] of tabButtons) {
      const selected = key === tab;
      button.classList.toggle('pc-companion__tab--active', selected);
      button.setAttribute('aria-selected', String(selected));
    }
    summaryPane.hidden = tab !== 'summary';
    diffPane.hidden = tab !== 'diff';
    terminalPane.hidden = tab !== 'terminal';
  }

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    // 没有进行中的任务时整块不出现，避免“空的全屏/空面板”
    element.hidden = task === null || !open;
    if (task === null) {
      lastTaskId = null;
      preauthSlot.replaceChildren();
      stepsList.replaceChildren();
      filesList.replaceChildren();
      timeline.replaceChildren();
      diffPane.replaceChildren();
      terminalPane.replaceChildren();
      return;
    }
    if (task.taskId !== lastTaskId) {
      lastTaskId = task.taskId;
      activeTab = 'summary';
      showTab('summary');
    }
    const hasDiff = task.diff !== null && task.diff.files.length > 0;
    const hasTerminal = task.terminal !== null;
    diffTab.hidden = !hasDiff;
    termTab.hidden = !hasTerminal;
    // 只有摘要时不要留一排空标签
    tabs.hidden = !hasDiff && !hasTerminal;
    if ((activeTab === 'diff' && !hasDiff) || (activeTab === 'terminal' && !hasTerminal)) {
      showTab('summary');
    }

    renderPreauth(task, state.now);
    renderSteps(task);
    renderFiles(task);
    renderTimeline(task);
    renderDiff(task);
    renderTerminal(task);
  }

  function renderPreauth(task: TaskView, now: number): void {
    const grant = task.preauth;
    const key = grant === null ? '' : `${grant.tool}|${String(grant.expiresAt)}`;
    if (key === lastPreauth) {
      const progress = preauthSlot.querySelector('progress');
      if (progress !== null && grant !== null) {
        progress.value = Math.max(0, grant.expiresAt - now);
        const label = preauthSlot.querySelector('.pc-preauth__remaining');
        if (label !== null)
          label.textContent = t('task.preauth.remaining', {
            time: formatClock(grant.expiresAt - now),
          });
      }
      return;
    }
    lastPreauth = key;
    preauthSlot.replaceChildren();
    if (grant === null) return;
    const box = el('div', { className: 'pc-preauth' });
    const head = el('div', { className: 'pc-preauth__head' });
    head.append(
      icon('clock', 'pc-icon pc-icon--tiny'),
      el('strong', { text: `${t('task.preauth')} · ${grant.tool}` }),
    );
    const progress = el('progress', {
      className: 'pc-preauth__bar',
      attrs: {
        max: String(PREAUTH_WINDOW_MS),
        value: String(Math.max(0, grant.expiresAt - now)),
        'aria-label': t('task.preauth'),
      },
    });
    const remaining = el('span', {
      className: 'pc-preauth__remaining',
      text: t('task.preauth.remaining', { time: formatClock(grant.expiresAt - now) }),
    });
    const revoke = el('button', {
      className: 'pc-link',
      attrs: { type: 'button' },
      text: t('task.preauth.revoke'),
    });
    revoke.addEventListener('click', handlers.onRevoke);
    const foot = el('div', { className: 'pc-preauth__foot' });
    foot.append(remaining, revoke);
    box.append(
      head,
      progress,
      foot,
      el('p', { className: 'pc-preauth__note', text: t('task.preauth.note') }),
    );
    preauthSlot.append(box);
  }

  function renderSteps(task: TaskView): void {
    const steps = task.plan?.steps ?? [];
    const key = steps.map((step) => `${step.stepId}:${step.status}`).join('|');
    if (key === lastSteps) return;
    lastSteps = key;
    stepsList.replaceChildren();
    if (steps.length === 0) {
      // 空态用虚线框 + 一句说明，不留空白
      const empty = el('li', { className: 'pc-companion__empty' });
      empty.append(
        icon('panel', 'pc-icon pc-icon--tiny'),
        el('strong', { text: t('panel.todos.empty') }),
        el('span', { text: t('panel.todos.hint') }),
      );
      stepsList.append(empty);
      return;
    }
    for (const step of steps) stepsList.append(stepRow(step));
  }

  function renderFiles(task: TaskView): void {
    const files = task.diff?.files ?? [];
    const key = files.map((file) => `${file.path}:${file.status}`).join('|');
    if (key === lastFiles) return;
    lastFiles = key;
    filesSection.hidden = files.length === 0;
    filesList.replaceChildren();
    for (const file of files) {
      const row = el('button', { className: 'pc-companion__file', attrs: { type: 'button' } });
      row.append(
        icon('file', 'pc-icon pc-icon--tiny'),
        el('span', { className: 'pc-companion__filepath', text: file.path }),
        el('span', {
          className: `pc-companion__stat pc-companion__stat--${file.status}`,
          text: `+${file.additions} −${file.deletions}`,
        }),
      );
      row.addEventListener('click', () => showTab('diff'));
      filesList.append(row);
    }
  }

  function renderTimeline(task: TaskView): void {
    const lines = task.activities.slice(-12);
    const key = lines.map((line) => line.id).join('|');
    if (key === lastTimeline) return;
    lastTimeline = key;
    timeline.replaceChildren();
    timelineSection.hidden = lines.length === 0;
    if (lines.length === 0) return;
    for (const line of lines) timeline.append(timelineRow(line));
  }

  function renderDiff(task: TaskView): void {
    const diff = task.diff;
    if (diff === null || diff.files.length === 0) {
      lastDiff = '';
      diffPane.replaceChildren();
      return;
    }
    const key = `${diff.diffId}|${String(task.diffAppliedAt)}|${String(task.diffRevertedAt)}|${diff.files.map((file) => file.hunks.map((hunk) => hunk.decision).join('')).join('')}`;
    if (key === lastDiff) return;
    lastDiff = key;
    diffPane.replaceChildren(diffBody(diff, task, handlers));
  }

  function renderTerminal(task: TaskView): void {
    const terminal = task.terminal;
    if (terminal === null) {
      lastTerminal = '';
      terminalPane.replaceChildren();
      return;
    }
    const key = `${terminal.command}|${terminal.running ? '1' : '0'}|${String(terminal.cancelledAt)}|${terminal.lines.length}|${terminal.lines.at(-1)?.seq ?? ''}`;
    if (key === lastTerminal) return;
    lastTerminal = key;
    terminalPane.replaceChildren(terminalBody(terminal, handlers));
  }

  return {
    element,
    update,
    setOpen: (next) => {
      setOpen(next);
      if (next) element.hidden = false;
    },
    isOpen: () => open,
    showTab,
  };
}

function stepRow(step: PlanStep): HTMLElement {
  const item = el('li', { className: `pc-step pc-step--${step.status}` });
  const mark = el('span', { className: 'pc-step__mark', attrs: { 'aria-hidden': 'true' } });
  if (step.status === 'done') mark.append(icon('check', 'pc-icon pc-icon--tiny'));
  else if (step.status === 'running') mark.append(icon('play', 'pc-icon pc-icon--tiny'));
  else if (step.status === 'failed') mark.append(icon('alert', 'pc-icon pc-icon--tiny'));
  else mark.append(icon('clock', 'pc-icon pc-icon--tiny'));
  const body = el('div', { className: 'pc-step__body' });
  body.append(
    el('span', { className: 'pc-step__title', text: step.title }),
    el('span', {
      className: `pc-step__meta pc-risk--${step.risk.toLowerCase()}`,
      text: `${step.risk} · ${t(`state.${statusToState(step)}`)}`,
    }),
  );
  item.append(mark, body);
  return item;
}

function statusToState(step: PlanStep): string {
  if (step.status === 'running') return 'W-RUN';
  if (step.status === 'done') return 'W-SETTLED';
  if (step.status === 'failed') return 'W-SETTLED';
  return 'W-DRAFT';
}

function timelineRow(line: ActivityLine): HTMLElement {
  const item = el('li', { className: `pc-timeline__item pc-timeline__item--${line.status}` });
  item.append(
    el('span', { className: 'pc-timeline__time', text: formatTime(line.at) }),
    el('span', { className: 'pc-timeline__text', text: line.text }),
  );
  return item;
}

/** 只读的 diff 内容：文件 + hunk 行，供对话卡片与伴随面板共用同一份渲染 */
export function diffContent(diff: DiffProposal): HTMLElement {
  const wrap = el('div', { className: 'pc-companion__diff' });
  for (const file of diff.files) {
    const group = el('div', { className: 'pc-companion__diffgroup' });
    group.append(
      el('div', {
        className: 'pc-companion__diffhead',
        text: `${file.path} · +${file.additions} −${file.deletions}`,
      }),
    );
    if (file.binary) {
      group.append(el('p', { className: 'pc-companion__note', text: '二进制文件' }));
    }
    for (const hunk of file.hunks) {
      const hunks = el('div', { className: 'pc-companion__hunk' });
      hunks.append(el('span', { className: 'pc-companion__hunkhead', text: hunk.header }));
      for (const line of hunk.lines) {
        hunks.append(
          el('span', {
            className: `pc-companion__cline pc-companion__cline--${line.kind}`,
            text: line.text,
          }),
        );
      }
      group.append(hunks);
    }
    wrap.append(group);
  }
  return wrap;
}

/** 变更视图：真实内容 + 底部只保留当前可用的应用/回退动作 */
function diffBody(diff: DiffProposal, task: TaskView, handlers: TaskPanelHandlers): HTMLElement {
  const wrap = diffContent(diff);
  const applied = task.diffAppliedAt !== null;
  const reverted = task.diffRevertedAt !== null;
  if (!applied && !reverted) {
    const actions = el('div', { className: 'pc-companion__actions' });
    // 没有检查点就无法回退，此时只保留真正可用的“应用”
    const canApply = diff.checkpointId !== '';
    const apply = el('button', {
      className: 'pc-btn pc-btn--primary pc-btn--sm',
      attrs: { type: 'button' },
      text: t('diff.apply'),
    });
    apply.disabled = !canApply;
    apply.addEventListener('click', handlers.onApplyDiff);
    actions.append(apply);
    if (!canApply) {
      actions.append(el('span', { className: 'pc-companion__note', text: '缺少检查点，无法应用' }));
    }
    wrap.append(actions);
  } else {
    // 已应用才提供回退；回退后不再重复提供动作
    if (applied) {
      const actions = el('div', { className: 'pc-companion__actions' });
      const revert = el('button', {
        className: 'pc-btn pc-btn--ghost pc-btn--sm',
        attrs: { type: 'button' },
        text: t('diff.revert'),
      });
      revert.addEventListener('click', handlers.onRevertDiff);
      actions.append(revert);
      wrap.append(actions);
    }
    wrap.append(
      el('p', {
        className: 'pc-companion__note',
        text: applied ? t('diff.applied') : t('diff.reverted'),
      }),
    );
  }
  return wrap;
}

/** 终端视图：命令、工作目录、真实输出行；运行中只保留可用的中止按钮 */
function terminalBody(terminal: TerminalState, handlers: TaskPanelHandlers): HTMLElement {
  const wrap = el('div', { className: 'pc-companion__term' });
  const meta = el('div', { className: 'pc-companion__termmeta' });
  meta.append(
    el('span', { className: 'pc-companion__cmd', text: terminal.command }),
    el('span', { className: 'pc-companion__cwd', text: terminal.cwd }),
  );
  const output = el('div', { className: 'pc-companion__output', attrs: { role: 'log' } });
  if (terminal.lines.length === 0) {
    output.append(
      el('span', {
        className: 'pc-companion__note',
        text: terminal.running ? '等待输出…' : '没有输出',
      }),
    );
  } else {
    for (const line of terminal.lines) {
      output.append(
        el('span', {
          className: `pc-companion__termline pc-companion__termline--${line.stream}`,
          text: line.text,
        }),
      );
    }
  }
  wrap.append(meta, output);
  if (terminal.running) {
    const cancel = el('button', {
      className: 'pc-btn pc-btn--ghost pc-btn--sm',
      attrs: { type: 'button' },
      text: t('terminal.cancel'),
    });
    cancel.addEventListener('click', handlers.onCancelTerminal);
    wrap.append(cancel);
  } else if (terminal.cancelledAt !== null) {
    wrap.append(
      el('p', {
        className: 'pc-companion__note',
        text: t('terminal.cancelled'),
      }),
    );
  }
  return wrap;
}
