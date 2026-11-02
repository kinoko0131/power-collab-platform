/**
 * 审计哈希链（真实 SHA-256）。
 * 链值 = sha256(prevHash + canonical(record))，canonical 覆盖 eventId/at/action/result/detail
 * 以及 actor、target 全字段；任一字段被改动或删条都会导致后续 prevHash→hash 断链。
 * 作者：Sam（@sam）
 */
import type { AuditChainVerification, AuditEvent, AuditSeedRecord } from '../api/types';

/** 固定字段顺序的规范化 JSON，避免键序漂移导致哈希不稳定 */
export function canonicalAuditRecord(event: AuditEvent): string {
  return JSON.stringify({
    eventId: event.eventId,
    at: event.at,
    action: event.action,
    result: event.result,
    detail: event.detail,
    actor: {
      id: event.actor.id,
      name: event.actor.name,
      role: event.actor.role,
    },
    target: {
      type: event.targetType,
      id: event.targetId,
      label: event.targetLabel,
    },
  });
}

/** Web Crypto SHA-256（Node 22 与浏览器共用同一实现） */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** 单条记录的链值：(prevHash + canonical(record)) 的 SHA-256 */
export function chainHash(prevHash: string, event: AuditEvent): Promise<string> {
  return sha256Hex(`${prevHash}${canonicalAuditRecord(event)}`);
}

/** 按时间正序构建哈希链，返回正序数组（首条 prevHash = genesis） */
export async function buildAuditChain(seeds: AuditSeedRecord[]): Promise<AuditEvent[]> {
  const ascending = [...seeds].sort((a, b) =>
    a.at === b.at ? a.eventId.localeCompare(b.eventId) : a.at < b.at ? -1 : 1,
  );
  const chain: AuditEvent[] = [];
  let prevHash = 'genesis';
  for (const seed of ascending) {
    const event: AuditEvent = {
      eventId: seed.eventId,
      at: seed.at,
      actor: { id: seed.actorId, name: seed.actorName, role: seed.actorRole },
      orgId: 'org-huayuan',
      action: seed.action,
      actionLabel: seed.actionLabel,
      targetType: seed.targetType,
      targetId: seed.targetId,
      targetLabel: seed.targetLabel,
      result: seed.result,
      detail: seed.detail,
      traceId: seed.traceId,
      prevHash,
      hash: '',
    };
    event.hash = await chainHash(prevHash, event);
    prevHash = event.hash;
    chain.push(event);
  }
  return chain;
}

/**
 * 校验按正序（旧→新）排列的审计链。
 * 校验项：首条 prevHash 必须为 genesis；每条 hash 必须可由 prevHash + 记录重算得到；
 * 后一条 prevHash 必须等于前一条 hash（删条会在此处断链）。
 */
export async function verifyAuditChain(events: AuditEvent[]): Promise<AuditChainVerification> {
  let prevHash = 'genesis';
  for (const [index, event] of events.entries()) {
    const expectedPrev = index === 0 ? 'genesis' : prevHash;
    if (event.prevHash !== expectedPrev) {
      return { valid: false, brokenAt: event.eventId, checked: index + 1 };
    }
    const expectedHash = await chainHash(event.prevHash, event);
    if (event.hash !== expectedHash) {
      return { valid: false, brokenAt: event.eventId, checked: index + 1 };
    }
    prevHash = event.hash;
  }
  return { valid: true, brokenAt: null, checked: events.length };
}
