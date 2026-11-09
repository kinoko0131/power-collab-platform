// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 审批卡：once | task 两档、R3 只给拒绝/允许一次、300s 环与 90s 软提醒、超时禁用。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import { APPROVAL_SOFT_REMIND_MS, APPROVAL_WINDOW_MS } from '../machine.js';
import { createApprovalCard } from '../views/approval-card.js';
import { NOW, makeApproval, makeState, makeTask } from './fixtures.js';

function mount(
  task = makeTask({
    runtimeStatus: 'awaiting_tool_approval',
    pendingApproval: { request: makeApproval(NOW), softReminder: false },
  }),
  now = NOW,
) {
  const handlers = { deny: vi.fn(), allowOnce: vi.fn(), allowTask: vi.fn() };
  const view = createApprovalCard(handlers);
  document.body.replaceChildren(view.element);
  view.update(makeState(task, now));
  return { view, handlers };
}

function byText(root: HTMLElement, label: string): HTMLButtonElement | null {
  const buttons = Array.from(
    root.querySelectorAll<HTMLButtonElement>('.pc-approval__actions button'),
  );
  return buttons.find((node) => node.textContent?.trim() === label) ?? null;
}

describe('ApprovalCard', () => {
  beforeEach(() => document.body.replaceChildren());

  it('无审批请求时隐藏，出现后展示工具/风险/命令并默认聚焦拒绝', () => {
    const { view } = mount();
    const card = view.element;

    expect(card.hidden).toBe(false);
    expect(card.querySelector('.pc-approval__summary')?.textContent).toContain('pnpm typecheck');
    const facts = Array.from(card.querySelectorAll('.pc-approval__fact dd')).map(
      (node) => node.textContent,
    );
    expect(facts[0]).toBe('term.run');
    expect(facts[1]).toBe(t('risk.R2'));
    expect(facts[2]).toBe('pnpm typecheck');
    expect(document.activeElement).toBe(byText(card, t('approval.deny')));

    card.hidden = true;
    view.update(makeState(makeTask({}, NOW), NOW));
    expect(card.hidden).toBe(true);
  });

  it('拒绝与允许一次分别回到控制器', () => {
    const { view, handlers } = mount();
    byText(view.element, t('approval.deny'))?.click();
    expect(handlers.deny).toHaveBeenCalledTimes(1);
    byText(view.element, t('approval.once'))?.click();
    expect(handlers.allowOnce).toHaveBeenCalledTimes(1);
  });

  it('任务级授权可见并可点击；R3 只给拒绝/允许一次', () => {
    const { view, handlers } = mount();
    const allowTask = byText(view.element, t('approval.task'));
    expect(allowTask?.hidden).toBe(false);
    allowTask?.click();
    expect(handlers.allowTask).toHaveBeenCalledTimes(1);

    const r3 = mount(
      makeTask(
        {
          runtimeStatus: 'awaiting_tool_approval',
          pendingApproval: { request: makeApproval(NOW, { risk: 'R3' }), softReminder: false },
        },
        NOW,
      ),
    );
    expect(byText(r3.view.element, t('approval.task'))?.hidden).toBe(true);
  });

  it('300s 倒计时环初始显示 05:00', () => {
    const { view } = mount();
    expect(APPROVAL_WINDOW_MS).toBe(300_000);
    // C-08：可视只剩时间环，秒数保留在读屏文本里
    expect(view.element.querySelector('.pc-ring__label')?.textContent).toBe('');
    expect(view.element.querySelector('.pc-approval__ring .pc-sr-only')?.textContent).toBe(
      '剩余 05:00',
    );
  });

  it('90s 内出现软提醒，超过 90s 不出现', () => {
    const at = NOW + APPROVAL_WINDOW_MS - APPROVAL_SOFT_REMIND_MS - 10_000;
    const { view } = mount(undefined, at);
    const soft = view.element.querySelector<HTMLElement>('.pc-approval__soft');
    expect(soft?.hidden).toBe(true);

    view.update(
      makeState(
        makeTask(
          {
            runtimeStatus: 'awaiting_tool_approval',
            pendingApproval: { request: makeApproval(NOW), softReminder: false },
          },
          NOW,
        ),
        NOW + APPROVAL_WINDOW_MS - APPROVAL_SOFT_REMIND_MS,
      ),
    );
    expect(soft?.hidden).toBe(false);
    expect(soft?.textContent).toContain('90');
  });

  it('窗口到期后全部按钮禁用并说明超时按拒绝处理', () => {
    const { view, handlers } = mount(undefined, NOW + APPROVAL_WINDOW_MS);
    const expired = view.element.querySelector<HTMLElement>('.pc-approval__expired');
    expect(expired?.hidden).toBe(false);
    expect(byText(view.element, t('approval.once'))?.disabled).toBe(true);
    byText(view.element, t('approval.once'))?.click();
    expect(handlers.allowOnce).not.toHaveBeenCalled();
  });
});
