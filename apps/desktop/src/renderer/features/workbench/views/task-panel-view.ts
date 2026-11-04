/**
 * 对话伴随面板：任务摘要（预授权 / 待办 / 时间线）。
 * 只渲染有真实数据的分组：没有计划就不放空壳。
 * 变更与终端当前没有可达的真实事件，面板不提供对应入口。
 * 作者：Sam（@sam）
 */
import type {
  ActivityLine,
  PlanStep,
  PreviewArtifact,
  TaskView,
  WorkbenchState,
} from '../types.js';
import { PREAUTH_WINDOW_MS, activeTask } from '../machine.js';
import { t } from '../i18n.js';
import { el, formatClock, formatTime, icon } from './primitives.js';

export interface TaskPanelHandlers {
  readonly onRevoke: () => void;
  readonly onClose: () => void;
  readonly onOpenChange: (open: boolean) => void;
  /** 点开会话产物；缺失时产物只展示校验信息，不渲染可点按钮 */
  readonly onOpenArtifact?: ((artifactId: string) => void) | undefined;
}

export interface TaskPanelView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
  setOpen(open: boolean): void;
  isOpen(): boolean;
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

  const body = el('div', { className: 'pc-companion__body' });
  // 失败详情：只展示宿主持久化的真实原因（失败步骤 / 错误码 / 摘要）
  const failureSlot = el('div', { className: 'pc-companion__failure' });
  const preauthSlot = el('div', { className: 'pc-companion__preauth' });
  const stepsSection = el('section', { className: 'pc-companion__section' });
  const stepsHead = el('h3', { text: t('panel.todos') });
  const stepsList = el('ol', { className: 'pc-steplist' });
  stepsSection.append(stepsHead, stepsList);

  const timelineSection = el('section', { className: 'pc-companion__section' });
  const timelineHead = el('h3', { text: t('task.timeline') });
  const timeline = el('ol', { className: 'pc-timeline' });
  timelineSection.append(timelineHead, timeline);
  timelineSection.hidden = true;

  // 会话产物：只有真实落盘截图才出现；没有产物时整组隐藏，不留空壳
  const artifactsSection = el('section', { className: 'pc-companion__section' });
  const artifactsHead = el('h3', { text: t('task.artifacts') });
  const artifactsList = el('ul', { className: 'pc-artifactlist' });
  artifactsSection.append(artifactsHead, artifactsList);
  artifactsSection.hidden = true;

  body.append(failureSlot, preauthSlot, stepsSection, artifactsSection, timelineSection);
  element.append(head, body);

  let open = true;
  let lastSteps: string | null = null;
  let lastTimeline: string | null = null;
  let lastArtifacts = '';
  let lastPreauth = '';

  function setOpen(next: boolean): void {
    open = next;
    element.hidden = !next;
    handlers.onOpenChange(next);
  }

  function update(state: WorkbenchState): void {
    const task = activeTask(state);
    // 没有进行中的任务时整块不出现，避免“空的全屏/空面板”
    element.hidden = task === null || !open;
    if (task === null) {
      failureSlot.replaceChildren();
      preauthSlot.replaceChildren();
      stepsList.replaceChildren();
      artifactsList.replaceChildren();
      timeline.replaceChildren();
      artifactsSection.hidden = true;
      return;
    }
    renderFailure(task);
    renderPreauth(task, state.now);
    renderSteps(task);
    renderArtifacts(task);
    renderTimeline(task);
  }

  /** 失败原因：失败步骤标题 + 宿主错误码；没有真实原因时不编造 */
  function renderFailure(task: TaskView): void {
    failureSlot.replaceChildren();
    if (task.runtimeStatus !== 'failed') return;
    const box = el('div', { className: 'pc-failure' });
    box.append(el('strong', { text: t('task.failed') }));
    const failed = (task.plan?.steps ?? []).filter((step) => step.status === 'failed');
    for (const step of failed) {
      box.append(el('span', { text: t('task.failed.step', { title: step.title }) }));
    }
    if (task.lastErrorCode !== undefined) {
      box.append(el('span', { text: t('task.failed.code', { code: task.lastErrorCode }) }));
    }
    if (task.summary !== null && task.summary.trim().length > 0) {
      box.append(el('span', { text: task.summary }));
    }
    if (failed.length === 0 && task.lastErrorCode === undefined && task.summary === null) {
      box.append(el('span', { text: t('task.failed.unknown') }));
    }
    failureSlot.append(box);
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

  function renderArtifacts(task: TaskView): void {
    const artifacts = task.artifacts ?? [];
    const key = artifacts.map((artifact) => artifact.artifactId).join('|');
    if (key === lastArtifacts) return;
    lastArtifacts = key;
    artifactsList.replaceChildren();
    artifactsSection.hidden = artifacts.length === 0;
    if (artifacts.length === 0) return;
    // 最新产物在上：用户刚截的图通常就是想看的那张
    for (const artifact of [...artifacts].reverse())
      artifactsList.append(artifactRow(artifact, handlers));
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

  return {
    element,
    update,
    setOpen: (next) => {
      setOpen(next);
      if (next) element.hidden = false;
    },
    isOpen: () => open,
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

/** 单条产物：文件名 + 尺寸/sha 前缀；只有接了 onOpenArtifact 才能点开 */
function artifactRow(artifact: PreviewArtifact, handlers: TaskPanelHandlers): HTMLElement {
  const item = el('li', { className: 'pc-artifact' });
  const meta = el('div', { className: 'pc-artifact__meta' });
  meta.append(
    el('span', { className: 'pc-artifact__name', text: artifact.name }),
    el('span', {
      className: 'pc-artifact__detail',
      text: `${artifact.width}×${artifact.height} · ${artifact.sha256.slice(0, 12)}…`,
    }),
  );
  if (handlers.onOpenArtifact !== undefined) {
    const open = el('button', {
      className: 'pc-link',
      attrs: { type: 'button' },
      text: t('task.artifacts.open'),
    });
    open.addEventListener('click', () => handlers.onOpenArtifact?.(artifact.artifactId));
    item.append(meta, open);
  } else {
    item.append(meta);
  }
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
