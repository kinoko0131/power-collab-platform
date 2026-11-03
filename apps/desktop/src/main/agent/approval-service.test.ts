/**
 * 审批应答服务用例（K1）：once/task、300s 超时、R3 限制、重放、无应答者 fail-closed。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isAppError, createTraceId } from '@aster/contracts';
import type { AgentEventInput } from './event-hub.js';
import {
  APPROVAL_TIMEOUT_MS,
  ApprovalService,
  type ApprovalRequestSpec,
} from './approval-service.js';

const START = 1_700_000_000_000;

interface Clock {
  now: number;
  fire(): void;
}

function createHarness(
  options: {
    answerable?: boolean;
    scopes?: ApprovalRequestSpec['scopes'];
    risk?: ApprovalRequestSpec['risk'];
    policy?: ApprovalRequestSpec['policy'];
  } = {},
): {
  service: ApprovalService;
  emitted: AgentEventInput[];
  clock: Clock;
  spec: ApprovalRequestSpec;
} {
  const emitted: AgentEventInput[] = [];
  const clock: Clock = { now: START, fire: () => undefined };
  const service = new ApprovalService({
    emit: (input) => {
      emitted.push(input);
    },
    now: () => clock.now,
    hasAnswerer: () => options.answerable ?? true,
    schedule: (callback) => {
      clock.fire = callback;
      return 'timer';
    },
    cancel: () => undefined,
  });
  const spec: ApprovalRequestSpec = {
    approvalId: 'a-1',
    sessionId: 's-1',
    turnId: 'turn-1',
    traceId: createTraceId(),
    callId: 'call-1',
    risk: options.risk ?? 'R2',
    policy: options.policy ?? 'always',
    scopes: options.scopes ?? ['once', 'task'],
    preview: 'rm -rf build',
  };
  return { service, emitted, clock, spec };
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error('期望抛错但未抛出');
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    expect((error as { code: string }).code).toBe(code);
  }
}

describe('ApprovalService', () => {
  it('ask 推送 approval.requested，带 approvalId/scope/scopes/deadlineMs', () => {
    const { service, emitted, spec } = createHarness();
    const pending = service.ask(spec);

    expect(status(emitted)).toBe('approval.requested');
    expect(emitted[0]?.payload).toMatchObject({
      approvalId: 'a-1',
      scope: 'once',
      scopes: ['once', 'task'],
      deadlineMs: APPROVAL_TIMEOUT_MS,
      risk: 'R2',
    });
    void pending;
  });

  it('once：用户同意后本次调用被消费，重放返回 ASTER-APPROVAL-REPLAY', async () => {
    const { service, spec } = createHarness();
    const pending = service.ask(spec);

    const result = service.decide(
      { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'once' },
      createTraceId(),
    );
    expect(result).toEqual({ ok: true, expiresAt: START + APPROVAL_TIMEOUT_MS });

    const outcome = await pending;
    expect(outcome).toMatchObject({
      decision: 'allowed',
      scope: 'once',
      decidedBy: 'user',
      consumed: true,
    });

    expectCode(
      () =>
        service.decide(
          { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'once' },
          createTraceId(),
        ),
      'ASTER-APPROVAL-REPLAY',
    );
  });

  it('task：授权不消费，可覆盖后续同类调用', async () => {
    const { service, spec } = createHarness();
    const pending = service.ask(spec);
    service.decide(
      { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'task' },
      createTraceId(),
    );
    const outcome = await pending;
    expect(outcome.scope).toBe('task');
    expect(outcome.consumed).toBe(false);
  });

  it('R3 禁止 task 级授权（ASTER-APPROVAL-INVALID）', async () => {
    const { service, spec } = createHarness({ risk: 'R3' });
    const pending = service.ask(spec);
    expectCode(
      () =>
        service.decide(
          { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'task' },
          createTraceId(),
        ),
      'ASTER-APPROVAL-INVALID',
    );
    // once 仍允许，避免 R3 变成无法执行
    service.decide(
      { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'once' },
      createTraceId(),
    );
    expect((await pending).scope).toBe('once');
  });

  it('300s 超时：定时器触发后按拒绝结算', async () => {
    const { service, clock, spec } = createHarness();
    const pending = service.ask(spec);
    clock.now = START + APPROVAL_TIMEOUT_MS;
    clock.fire();

    const outcome = await pending;
    expect(outcome).toMatchObject({ decision: 'denied', reason: 'timeout', decidedBy: 'timeout' });
    expectCode(
      () =>
        service.decide(
          { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'once' },
          createTraceId(),
        ),
      'ASTER-APPROVAL-REPLAY',
    );
  });

  it('窗口已过期但定时器未触发时，decide 返回 ASTER-APPROVAL-EXPIRED', async () => {
    const { service, clock, spec } = createHarness();
    const pending = service.ask(spec);
    clock.now = START + APPROVAL_TIMEOUT_MS + 1;

    expectCode(
      () =>
        service.decide(
          { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'once' },
          createTraceId(),
        ),
      'ASTER-APPROVAL-EXPIRED',
    );
    expect((await pending).decision).toBe('denied');
  });

  it('无应答窗口时立即拒绝（no-answerer），不留悬挂 Promise', async () => {
    const { service, spec } = createHarness({ answerable: false });
    const outcome = await service.ask(spec);
    expect(outcome).toMatchObject({ decision: 'denied', reason: 'no-answerer' });
  });

  it('policy never/unknown 与空 scope 立即拒绝', async () => {
    const never = createHarness({ policy: 'never' });
    expect((await never.service.ask(never.spec)).reason).toBe('policy-never');

    const unknown = createHarness({ policy: 'unknown' });
    expect((await unknown.service.ask(unknown.spec)).reason).toBe('policy-unknown');

    const empty = createHarness({ scopes: [] });
    expect((await empty.service.ask(empty.spec)).reason).toBe('no-scope');
  });

  it('未知审批与非法 scope 返回 ASTER-APPROVAL-INVALID', async () => {
    const { service, spec } = createHarness({ scopes: ['once'] });
    const pending = service.ask(spec);

    expectCode(
      () =>
        service.decide(
          {
            traceId: createTraceId(),
            approvalId: 'a-missing',
            decision: 'approved',
            scope: 'once',
          },
          createTraceId(),
        ),
      'ASTER-APPROVAL-INVALID',
    );
    expectCode(
      () =>
        service.decide(
          { traceId: createTraceId(), approvalId: 'a-1', decision: 'approved', scope: 'task' },
          createTraceId(),
        ),
      'ASTER-APPROVAL-INVALID',
    );
    service.decide(
      { traceId: createTraceId(), approvalId: 'a-1', decision: 'denied', scope: 'once' },
      createTraceId(),
    );
    expect((await pending).decision).toBe('denied');
  });

  it('abortAll（窗口关闭）统一拒绝悬挂审批', async () => {
    const { service, spec } = createHarness();
    const pending = service.ask(spec);
    service.abortAll('window-closed');
    expect(await pending).toMatchObject({ decision: 'denied', reason: 'window-closed' });
  });
});

function status(emitted: AgentEventInput[]): string | undefined {
  return emitted[0]?.type;
}
