/**
 * 计划卡：发丝线容器 + 步骤清单；批准后隐藏操作并保留只读步骤状态。
 * 不套卡片、不使用彩色底；风险与状态由文字 + 图标表达。
 * 作者：Sam（@sam）
 */
import type { Plan, PlanProvenance, TaskView } from '../types.js';
import { t } from '../i18n.js';
import { button, el, icon } from './primitives.js';

/**
 * 标签只由 provenance 决定：人工批准、代码自动放行、等待人工批准是三件不同的事实。
 * 由「是否处于等待批准态」反推「已批准」，会把没有人点过的自动放行说成用户批准过；
 * 来源未知（宿主恢复的历史任务）时留空——宁可少一句，也不写一句两边都成立的模糊话。
 */
function planStateLabel(task: TaskView, provenance: PlanProvenance | null): string {
  if (provenance === 'human-approved') return t('plan.approved');
  if (provenance === 'auto-ordered') return t('plan.ordered');
  return task.runtimeStatus === 'awaiting_plan_approval' ? t('plan.waiting') : '';
}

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

  // C-05：不再重复聚合摘要（步骤数已在列表里，风险已逐步标注）
  // C-06：验收含义只由这一处说明，步骤内不再逐条重复"验收："前缀
  const legend = el('p', { className: 'pc-plan__legend', text: t('task.acceptance') });
  const list = el('ol', { className: 'pc-plan__steps' });

  const foot = el('footer', { className: 'pc-plan__foot' });
  const note = el('p', { className: 'pc-plan__note', text: t('plan.note') });
  const actions = el('div', { className: 'pc-plan__actions' });
  const reject = button(t('plan.reject'), { variant: 'ghost', onClick: handlers.reject });
  const approve = button(t('plan.approve'), { variant: 'primary', onClick: handlers.approve });
  actions.append(reject, approve);
  foot.append(note, actions);

  element.append(head, legend, list, foot);

  let renderedPlanId: string | null = null;
  let renderedStatuses = '';
  let renderedStateKey = '';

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
    const provenance = task.planProvenance ?? null;
    const awaiting = task.runtimeStatus === 'awaiting_plan_approval';
    // 缓存键必须同时含「是否等待批准」与 provenance：只比前者的话，宿主恢复的历史任务
    // 被自动推进时（等待态不变、来源由无到有）标签会停在旧值不刷新
    const stateKey = `${awaiting ? 'awaiting' : 'idle'}:${provenance ?? 'none'}`;
    if (renderedStateKey !== stateKey) {
      renderedStateKey = stateKey;
      actions.hidden = !awaiting;
      state.textContent = planStateLabel(task, provenance);
      state.classList.toggle('pc-plan__state--done', provenance !== null);
    }
  }

  function renderBody(plan: Plan): void {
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
          text: step.acceptance,
        }),
      );
      body.append(head, summary, meta);
      item.append(marker, body);
      list.append(item);
    });
  }

  return { element, update };
}
