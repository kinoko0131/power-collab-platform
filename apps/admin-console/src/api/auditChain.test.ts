/**
 * 审计哈希链反例：改 detail、改 actor、删中间一条都必须被 verifyAuditChain 检出。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { MockAdminApi } from './mock/mockApi';
import { verifyAuditChain } from './auditChain';
import type { AuditEvent } from './types';

let api: MockAdminApi;

beforeEach(() => {
  api = new MockAdminApi();
});

async function ascendingChain(): Promise<AuditEvent[]> {
  const page = await api.listAudit({ limit: 100 });
  return [...page.items].reverse();
}

function pick(chain: AuditEvent[], index: number): AuditEvent {
  const event = chain[index];
  if (!event) throw new Error(`审计链缺少第 ${index} 条`);
  return event;
}

describe('审计哈希链', () => {
  it('正常链校验为 true，首条 prevHash 为 genesis', async () => {
    const chain = await ascendingChain();
    expect(chain[0]?.prevHash).toBe('genesis');
    const verdict = await verifyAuditChain(chain);
    expect(verdict).toEqual({ valid: true, brokenAt: null, checked: chain.length });
    expect((await api.listAudit({ limit: 1 })).chainValid).toBe(true);
  });

  it('篡改中间一条 detail 会被检出', async () => {
    const chain = await ascendingChain();
    const target = pick(chain, Math.floor(chain.length / 2));
    target.detail = `${target.detail}（被人为改写）`;
    const verdict = await verifyAuditChain(chain);
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAt).toBe(target.eventId);
  });

  it('篡改 actor 会被检出', async () => {
    const chain = await ascendingChain();
    const target = pick(chain, 2);
    target.actor = { ...target.actor, name: '冒名操作员' };
    const verdict = await verifyAuditChain(chain);
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAt).toBe(target.eventId);
  });

  it('删除中间一条会导致后续 prevHash 断链', async () => {
    const chain = await ascendingChain();
    const removed = chain.splice(Math.floor(chain.length / 2), 1)[0];
    const verdict = await verifyAuditChain(chain);
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAt).not.toBe(removed?.eventId);
  });

  it('新增审批事件后链仍有效，且链头前进', async () => {
    const before = await ascendingChain();
    await api.decideEntitlement({
      requestId: 'REQ-2026-1103-002',
      decision: 'allow',
      reason: '生产检修需要访问电网台账',
      actorId: 'U001',
      actorName: '张启明',
    });
    const after = await ascendingChain();
    expect(after.length).toBe(before.length + 1);
    expect(after.at(-1)?.prevHash).toBe(before.at(-1)?.hash);
    expect((await verifyAuditChain(after)).valid).toBe(true);
  });
});
