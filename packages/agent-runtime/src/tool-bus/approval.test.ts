/**
 * 审批令牌用例（spec/12 §5.3）：签名、过期、绑定、R3 一次性与重放防护。
 *
 * 作者：Sam（@sam）
 */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import { ApprovalService, requestApproval, type ApprovalBinding } from './approval.js';

const SECRET = 'approval-secret-for-tests-only';

function binding(overrides: Partial<ApprovalBinding> = {}): ApprovalBinding {
  return {
    taskId: 'task_1',
    callId: 'call_1',
    tool: 'term.run',
    argsHash: 'hash_1',
    risk: 'R2',
    ...overrides,
  };
}

function errorOf(fn: () => unknown): AgentRuntimeError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AgentRuntimeError) {
      return error;
    }
    throw error;
  }
  throw new Error('预期抛出 AgentRuntimeError');
}

function signWith(body: string): string {
  return Buffer.from(createHmac('sha256', SECRET).update(body).digest()).toString('base64url');
}

describe('ApprovalService', () => {
  it('签发后绑定校验通过，once 令牌重放被拒', () => {
    const service = new ApprovalService({ secret: SECRET, now: () => 1000 });
    const issued = service.issue(binding());
    expect(service.verify(issued.token, binding())).toEqual(issued.payload);
    expect(errorOf(() => service.verify(issued.token, binding())).code).toBe(
      'ASTER-APPROVAL-REPLAY',
    );
    expect(() => new ApprovalService({ secret: 'short' })).toThrow(/内部错误/);
  });

  it('缺失/格式/签名/过期/绑定错误分别报规范错误码', () => {
    let now = 1000;
    const service = new ApprovalService({ secret: SECRET, now: () => now, ttlMs: 100 });
    expect(errorOf(() => service.verify(undefined, binding())).code).toBe(
      'ASTER-APPROVAL-REQUIRED',
    );
    expect(errorOf(() => service.verify('', binding())).code).toBe('ASTER-APPROVAL-REQUIRED');
    expect(errorOf(() => service.verify('nodot', binding())).details['reason']).toBe('malformed');
    const issued = service.issue(binding());
    const [body] = issued.token.split('.');
    expect(
      errorOf(() => service.verify(`${body}.${signWith('other')}`, binding())).details['reason'],
    ).toBe('signature_mismatch');
    now = 1500;
    expect(errorOf(() => service.verify(issued.token, binding())).code).toBe(
      'ASTER-APPROVAL-EXPIRED',
    );
    now = 1000;
    expect(
      errorOf(() => service.verify(issued.token, binding({ argsHash: 'other' }))).details['reason'],
    ).toBe('binding_mismatch');
    const nullBody = Buffer.from('null').toString('base64url');
    expect(
      errorOf(() => service.verify(`${nullBody}.${signWith(nullBody)}`, binding())).details[
        'reason'
      ],
    ).toBe('payload_invalid');
  });

  it('R3 只能一次性授权，task 范围可复用非 once 令牌', () => {
    const service = new ApprovalService({ secret: SECRET, now: () => 1000 });
    const r3 = service.issue(binding({ risk: 'R3', callId: 'call_r3' }), 'task');
    expect(
      errorOf(() => service.verify(r3.token, binding({ risk: 'R3', callId: 'call_r3' }))).details[
        'reason'
      ],
    ).toBe('r3_requires_once');
    const taskScoped = service.issue(binding({ callId: 'call_2' }), 'task');
    expect(service.verify(taskScoped.token, binding({ callId: 'call_2' }))).toBeDefined();
    expect(service.verify(taskScoped.token, binding({ callId: 'call_2' }))).toBeDefined();
  });
});

describe('requestApproval', () => {
  const prompt = {
    taskId: 'task_1',
    callId: 'call_1',
    tool: 'term.run',
    argsHash: 'hash',
    risk: 'R2' as const,
    timeoutMs: 5000,
  };

  it('无窗口/异常/拒绝一律失败即拒绝', async () => {
    expect(await requestApproval(undefined, prompt)).toEqual({
      approved: false,
      code: 'ASTER-UI-NO-ACTIVE-WINDOW',
    });
    expect(
      await requestApproval(async () => {
        throw new Error('window gone');
      }, prompt),
    ).toEqual({ approved: false, code: 'ASTER-UI-NO-ACTIVE-WINDOW' });
    expect(await requestApproval(async () => 'denied', prompt)).toEqual({
      approved: false,
      code: 'ASTER-POLICY-DENIED',
    });
    expect(await requestApproval(async () => 'unavailable', prompt)).toEqual({
      approved: false,
      code: 'ASTER-UI-NO-ACTIVE-WINDOW',
    });
    expect(await requestApproval(async () => 'approved', prompt)).toEqual({ approved: true });
  });
});
