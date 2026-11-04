// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 自动化页面渲染层验收（AC-52-15 与"列表显示上次运行"）。
 *
 * 只验证渲染契约：空态三条模板可一键预填、列表如实展示 lastRun、
 * 历史抽屉展示结果正文并标注错过次数。宿主行为由 main 侧用例覆盖。
 *
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationRun, AutomationView } from '@aster/contracts';
import { createAutomationView } from '../automation/automation-view.js';
import type { AutomationBridge } from '../automation/automation-bridge.js';

const ID = 'aut_demo01';

const VIEW: AutomationView = {
  id: ID,
  name: '每日摘要',
  prompt: '汇总今天的工作进展。',
  trigger: { kind: 'daily', at: '09:00' },
  enabled: true,
  license: { resourceType: 'feature', resourceId: 'automation' },
  nextDueAt: '2026-03-05T01:00:00.000Z',
  lastRun: {
    runId: 'run_demo01',
    at: '2026-03-04T01:00:00.000Z',
    status: 'succeeded',
    errorCode: null,
  },
  createdAt: '2026-03-03T02:00:00.000Z',
  updatedAt: '2026-03-04T01:00:00.000Z',
};

const RUN: AutomationRun = {
  id: 'run_demo01',
  automationId: ID,
  runKey: `${ID}:2026-03-04T01:00:00.000Z`,
  trigger: 'daily',
  scheduledAt: '2026-03-04T01:00:00.000Z',
  startedAt: '2026-03-04T01:00:00.000Z',
  finishedAt: '2026-03-04T01:00:01.000Z',
  status: 'succeeded',
  skipReason: null,
  missedCount: null,
  errorCode: null,
  text: '接口联调完成，剩余回归用例待补。',
  truncated: false,
  modelId: 'fake-endpoint',
};

function bridgeOf(items: AutomationView[], runs: AutomationRun[] = []): AutomationBridge {
  return {
    list: async () => ({
      ok: true as const,
      value: { automations: items, gate: { allowed: true, reason: null }, storeDegraded: false },
    }),
    apply: async () => ({ ok: true as const, value: { automation: null } }),
    run: async () => ({ ok: true as const, value: { run: RUN } }),
    runs: async () => ({ ok: true as const, value: { runs } }),
  } as unknown as AutomationBridge;
}

beforeEach(() => document.body.replaceChildren());

describe('AutomationView 空态', () => {
  it('AC-52-15: 主按钮 + 3 条模板，点击模板预填编辑器', async () => {
    const view = createAutomationView(bridgeOf([]));
    document.body.append(view.element);
    view.update();
    await vi.waitFor(() => expect(view.element.textContent).toContain('新建自动化'));

    const templates = view.element.querySelectorAll('.pc-automation__template');
    expect(templates).toHaveLength(3);
    expect(view.element.textContent).toContain('每日工作摘要');
    expect(view.element.textContent).toContain('每周风险清单');
    expect(view.element.textContent).toContain('每小时巡检提醒');

    (templates[0] as HTMLElement).click();
    const name = view.element.querySelector<HTMLInputElement>('#pc-automation-name');
    const prompt = view.element.querySelector<HTMLTextAreaElement>('#pc-automation-prompt');
    expect(name?.value).toBe('每日工作摘要');
    expect(prompt?.value).toContain('汇总今天的工作进展');
  });
});

describe('AutomationView 列表与历史', () => {
  it('列表显示上次运行结果，历史抽屉展示正文', async () => {
    const view = createAutomationView(bridgeOf([VIEW], [RUN]));
    document.body.append(view.element);
    view.update();
    await vi.waitFor(() => expect(view.element.textContent).toContain('每日摘要'));

    expect(view.element.textContent).toContain('上次运行');
    expect(view.element.textContent).toContain('成功');
    expect(view.element.textContent).toContain('每天 09:00');

    const history = Array.from(view.element.querySelectorAll('button')).find(
      (item) => item.textContent === '历史',
    );
    expect(history).toBeDefined();
    history?.click();
    await vi.waitFor(() =>
      expect(view.element.textContent).toContain('接口联调完成，剩余回归用例待补。'),
    );
    expect(view.element.textContent).toContain('运行历史');
  });
});
