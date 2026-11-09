/**
 * 取消回合时审批 waiter 必须释放（spec/12 §5.8 fail-closed 的取消分支）。
 *
 * 断言：
 * 1. cancelTask 立即结算为 denied/task-cancelled，不挂到 300s；
 * 2. 取消后即使原 300s 定时器回调被触发，也不会再推任何审批事件；
 * 3. 已结算审批不可重放（decide 返回 ASTER-APPROVAL-REPLAY）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isAppError } from '@aster/contracts';
import { ApprovalService } from './approval-service.js';
import type { AgentEventInput } from './event-hub.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('取消回合释放审批 waiter', () => {
  it('cancelTask 立即拒绝；300s 定时器迟到也不产生事件', async () => {
    const events: AgentEventInput[] = [];
    const timers: Array<() => void> = [];
    const service = new ApprovalService({
      emit: (input) => {
        events.push(input);
      },
      hasAnswerer: () => true,
      // 不启动真实定时器：保留回调，用“手动触发”模拟 300s 迟到
      schedule: (callback) => {
        timers.push(callback);
        return timers.length;
      },
      cancel: () => undefined,
    });

    const pending = service.ask({
      approvalId: 'ap_1',
      sessionId: 's_1',
      turnId: 't_1',
      traceId: TRACE_ID,
      callId: 'call_1',
      risk: 'R1',
      policy: 'once',
      scopes: ['once', 'task'],
      preview: '写入 a.txt',
    });

    service.cancelTask('s_1', 't_1');
    const outcome = await pending;
    expect(outcome.decision).toBe('denied');
    expect(outcome.reason).toBe('task-cancelled');
    expect(outcome.decidedBy).toBe('policy');

    const countAfterCancel = events.length;
    // 取消后 500ms 内不允许出现任何迟到事件
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(events.length).toBe(countAfterCancel);

    // 手动触发原 300s 回调：已结算，不得再写事件
    for (const fire of timers) fire();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events.length).toBe(countAfterCancel);

    // 已结算审批不可重放
    let thrown: unknown = null;
    try {
      service.decide(
        { traceId: TRACE_ID, approvalId: 'ap_1', decision: 'approved', scope: 'once' },
        TRACE_ID,
      );
    } catch (error) {
      thrown = error;
    }
    expect(isAppError(thrown)).toBe(true);
    if (isAppError(thrown)) expect(thrown.code).toBe('ASTER-APPROVAL-REPLAY');
  });
});
