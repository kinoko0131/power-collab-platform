// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * D-3 收尾摘要取证：完成态措辞必须只认落盘证据。
 * 纯文本回答/只读回合没有应用过任何变更，界面不得声称"变更已应用并保留回退点"；
 * 该虚假声明会直接误导用户以为工作区已被改写（且可回退）。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { activeTask, reduce } from '../machine.js';
import type { TaskView } from '../types.js';
import { NOW, makeDiff, makePlan, makeState, makeTask } from './fixtures.js';

/** 计划前 4 步已完成、第 5 步正在跑，收到 s5 完成即触发 advance() 的收尾分支 */
function settle(overrides: Partial<TaskView> = {}): TaskView {
  const steps = makePlan(NOW).steps.map((step, index) => ({
    ...step,
    status: index < 4 ? ('done' as const) : ('running' as const),
  }));
  const state = reduce(
    makeState(
      makeTask(
        { runtimeStatus: 'executing', plan: { ...makePlan(NOW), steps }, ...overrides },
        NOW,
      ),
      NOW,
    ),
    { type: 'step.completed', stepId: 's5', summary: '最后一步', at: NOW + 3 },
  );
  const task = activeTask(state);
  expect(task?.runtimeStatus).toBe('completed');
  return task as TaskView;
}

describe('D-3 收尾摘要只认落盘证据', () => {
  it('没有产生任何变更的回合不得声称"变更已应用"', () => {
    const task = settle();
    expect(task.summary).toBe('全部步骤已完成，本回合没有产生工作区变更。');
    expect(task.summary).not.toContain('已应用');
    expect(task.summary).not.toContain('回退点');
    expect(task.messages.at(-1)?.text).toBe(task.summary);
  });

  it('只提案未应用的回合措辞为"尚未应用"', () => {
    expect(settle({ diff: makeDiff(NOW) }).summary).toBe('全部步骤已完成，变更已提案但尚未应用。');
    expect(settle({ diffRef: { diffId: 'd-1', checkpointId: 'c-1' } }).summary).toBe(
      '全部步骤已完成，变更已提案但尚未应用。',
    );
  });

  it('只有 diffAppliedAt（宿主应用回执）才允许声称已应用并保留回退点', () => {
    expect(settle({ diff: makeDiff(NOW), diffAppliedAt: NOW + 2 }).summary).toBe(
      '全部步骤已完成，变更已应用并保留回退点。',
    );
  });
});
