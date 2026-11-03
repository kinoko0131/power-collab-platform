/**
 * 计划卡：发丝线容器 + 步骤清单；批准后隐藏操作并保留只读步骤状态。
 * 不套卡片、不使用彩色底；风险与状态由文字 + 图标表达。
 * 作者：Sam（@sam）
 */
import type { Plan, TaskView } from '../types.js';
import { t } from '../i18n.js';
import { button, el, icon } from './primitives.js';

export interface PlanCardHandlers {
  readonly approve: () => void;
  readonly reject: () => void;
}

export interface PlanCardView {
  readonly element: HTMLElement;
  update(task: TaskView): void;
}

export function createPlanCard(handlers: PlanCardHandlers): PlanCardView {
  const element = el('section', { className: 'pc-plan', attrs: { 'aria-label': t('plan.title') } });
  const head = el('header', { className: 'pc-plan__head' });
  const title = el('h2', { className: 'pc-plan__title', text: t('plan.title') });
  const state = el('span', { className: 'pc-plan__state' });
  head.append(title, state);

  const summary = el('p', { className: 'pc-plan__summary' });
  const list = el('ol', { className: 'pc-plan__steps' });

  const foot = el('footer', { className: 'pc-plan__foot' });
  const note = el('p', { className: 'pc-plan__note', text: t('plan.note') });
  const actions = el('div', { className: 'pc-plan__actions' });
  const reject = button(t('plan.reject'), { variant: 'ghost', onClick: handlers.reject });
  const approve = button(t('plan.approve'), { variant: 'primary', onClick: handlers.approve });
  actions.append(reject, approve);
  foot.append(note, actions);

  element.append(head, summary, list, foot);

  let renderedPlanId: string | null = null;
  let renderedStatuses = '';
  let renderedApprovable: boolean | null = null;

  function update(task: TaskView): void {
    const plan = task.plan;
    if (plan === null) {
      element.hidden = true;
      return;
    }
    element.hidden = false;
    const statuses = plan.steps.map((step) => `${step.stepId}:${step.status}`).join('|');
    if (renderedPlanId !== plan.planId || statuses !== renderedStatuses) {
      renderedPlanId = plan.planId;
      renderedStatuses = statuses;
      renderBody(plan);
    }
    const approvable = task.runtimeStatus === 'awaiting_plan_approval';
    if (renderedApprovable !== approvable) {
      renderedApprovable = approvable;
      actions.hidden = !approvable;
      state.textContent = approvable ? t('plan.waiting') : t('plan.approved');
      state.classList.toggle('pc-plan__state--done', !approvable);
    }
  }

  function renderBody(plan: Plan): void {
    summary.textContent = t('plan.summary', { n: plan.steps.length, risk: plan.riskSummary });
    list.replaceChildren();
    plan.steps.forEach((step, index) => {
      const item = el('li', {
        className: `pc-plan__step pc-plan__step--${step.status}`,
        attrs: { 'data-step-id': step.stepId },
      });
      const marker = el('span', { className: 'pc-plan__marker', attrs: { 'aria-hidden': 'true' } });
      if (step.status === 'done') marker.append(icon('check', 'pc-icon pc-icon--tiny'));
      else if (step.status === 'running') marker.append(icon('play', 'pc-icon pc-icon--tiny'));
      else if (step.status === 'failed') marker.append(icon('alert', 'pc-icon pc-icon--tiny'));
      else marker.append(el('span', { className: 'pc-plan__index', text: String(index + 1) }));

      const body = el('div', { className: 'pc-plan__stepbody' });
      const head = el('div', { className: 'pc-plan__stephead' });
      head.append(
        el('strong', { className: 'pc-plan__steptitle', text: step.title }),
        el('span', { className: `pc-risk pc-risk--${step.risk.toLowerCase()}`, text: step.risk }),
      );
      const summary = el('p', { className: 'pc-plan__stepdesc', text: step.summary });
      const meta = el('div', { className: 'pc-plan__stepmeta' });
      meta.append(
        el('span', { className: 'pc-plan__target', text: step.target }),
        el('span', {
          className: 'pc-plan__acceptance',
          text: `${t('task.acceptance')}：${step.acceptance}`,
        }),
      );
      body.append(head, summary, meta);
      item.append(marker, body);
      list.append(item);
    });
  }

  return { element, update };
}
