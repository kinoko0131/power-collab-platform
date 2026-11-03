/**
 * 任务面板：状态、计划步骤、工具调用时间线与任务级授权。
 * 纯白 + 发丝线；预授权剩余时间用原生 progress，避免内联样式触发 CSP。
 * 作者：Sam（@sam）
 */
import type { ActivityLine, PlanStep, TaskView, WorkbenchState } from '../types.js';
import { PREAUTH_WINDOW_MS, activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { el, formatClock, formatTime, icon } from './primitives.js';

export interface TaskPanelHandlers {
  readonly onRevoke: () => void;
}

export interface TaskPanelView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
}

export function createTaskPanel(handlers: TaskPanelHandlers): TaskPanelView {
  const element = el('aside', {
    className: 'pc-taskpanel',
    attrs: { 'aria-label': t('task.title') },
  });

  const preauthSlot = el('div', { className: 'pc-taskpanel__preauth' });
  const stepsSection = el('section', { className: 'pc-taskpanel__section' });
  const stepsHead = el('h3', { text: t('task.steps') });
  const stepsList = el('ol', { className: 'pc-steplist' });
  stepsSection.append(stepsHead, stepsList);

  const timelineSection = el('section', {
    className: 'pc-taskpanel__section pc-taskpanel__section--timeline',
  });
  const timelineHead = el('h3', { text: t('task.timeline') });
  const timeline = el('ol', { className: 'pc-timeline' });
  timelineSection.append(timelineHead, timeline);

  element.append(preauthSlot, stepsSection, timelineSection);

  // null 作为哨兵，保证"空列表"也会渲染占位文案（空字符串会与初始值相等而跳过）
  let lastSteps: string | null = null;
  let lastTimeline: string | null = null;
  let lastPreauth = '';

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    if (task === null) {
      element.hidden = false;
      preauthSlot.replaceChildren();
      stepsList.replaceChildren(
        el('li', { className: 'pc-steplist__empty', text: t('task.no.plan') }),
      );
      // C-03：无任务时只留一行等待提示，空时间线整段隐藏
      stepsHead.hidden = true;
      timelineSection.hidden = true;
      timeline.replaceChildren();
      lastSteps = null;
      lastTimeline = null;
      lastPreauth = '';
      return;
    }

    renderPreauth(task, state.now);
    renderSteps(task);
    renderTimeline(task);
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
      // 只有一行"等待计划"，不再重复"步骤"分组标题
      stepsHead.hidden = true;
      stepsList.append(el('li', { className: 'pc-steplist__empty', text: t('task.no.plan') }));
      return;
    }
    stepsHead.hidden = false;
    for (const step of steps) {
      stepsList.append(stepRow(step));
    }
  }

  function renderTimeline(task: TaskView): void {
    const lines = task.activities.slice(-12);
    const key = lines.map((line) => line.id).join('|');
    if (key === lastTimeline) return;
    lastTimeline = key;
    timeline.replaceChildren();
    // C-03：没有工具调用时整段隐藏，不留空列表与空标题
    timelineSection.hidden = lines.length === 0;
    if (lines.length === 0) return;
    for (const line of lines) {
      timeline.append(timelineRow(line));
    }
  }

  return { element, update };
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
