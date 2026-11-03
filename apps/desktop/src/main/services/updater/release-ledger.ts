/**
 * 发布台账：draft → approved → published → rolled_back（spec/29 §11.9）。
 *
 * 企业内硬要求：
 * - 双人复核：提交人与审批人不得同一人；
 * - 制品不可变：同一版本/通道的包哈希锁定，禁止覆盖；
 * - 审计记录发布人、审批人、包哈希、通道、影响比例；
 * - 回滚是显式状态迁移，不是"版本号变小"。
 *
 * 作者：Sam（@sam）
 */
import type { UpdateChannel } from '@aster/contracts';

export type ReleaseState = 'draft' | 'approved' | 'published' | 'rolled_back';

export interface ReleaseRecord {
  readonly releaseId: string;
  readonly channel: UpdateChannel;
  readonly version: string;
  readonly build: number;
  readonly sha256: string;
  readonly rolloutPercent: number;
  readonly submittedBy: string;
  readonly approvedBy: string | null;
  readonly state: ReleaseState;
  readonly publishedAt: number | null;
  readonly rolledBackAt: number | null;
}

export interface ReleaseTransition {
  readonly action: 'submit' | 'approve' | 'publish' | 'rollback';
  readonly actor: string;
  readonly at: number;
  readonly sha256?: string;
}

const TRANSITIONS: Record<
  ReleaseTransition['action'],
  { readonly from: ReleaseState; readonly to: ReleaseState }
> = {
  submit: { from: 'draft', to: 'draft' },
  approve: { from: 'draft', to: 'approved' },
  publish: { from: 'approved', to: 'published' },
  rollback: { from: 'published', to: 'rolled_back' },
};

/** 制品哈希锁：同名同通道禁止覆盖（上传新包必须换版本号） */
export function assertImmutableArtifact(existing: ReleaseRecord, incomingSha256: string): void {
  if (existing.sha256 !== incomingSha256) {
    throw new Error(`制品不可变：${existing.channel}/${existing.version} 已锁定哈希，禁止覆盖`);
  }
}

/** 审计字段完整性；缺一即拒绝落账 */
export function assertAuditComplete(record: ReleaseRecord): void {
  if (
    record.submittedBy.length === 0 ||
    record.approvedBy === null ||
    record.approvedBy.length === 0 ||
    !/^[0-9a-f]{64}$/.test(record.sha256) ||
    record.channel.length === 0 ||
    !Number.isInteger(record.rolloutPercent)
  ) {
    throw new Error('审计字段不完整，拒绝落账');
  }
}

/** 状态迁移 + 双人复核 + 审计；返回新记录，不原地修改 */
export function applyReleaseTransition(
  record: ReleaseRecord,
  transition: ReleaseTransition,
): ReleaseRecord {
  const rule = TRANSITIONS[transition.action];
  if (record.state !== rule.from) {
    throw new Error(`非法状态迁移：${record.state} --${transition.action}--> ${rule.to}`);
  }
  if (transition.action === 'submit') {
    return { ...record, submittedBy: transition.actor, state: 'draft' };
  }
  if (transition.action === 'approve') {
    if (record.submittedBy === transition.actor) {
      throw new Error('双人复核失败：提交人与审批人不得为同一人');
    }
    return { ...record, approvedBy: transition.actor, state: 'approved' };
  }
  if (transition.action === 'publish') {
    const next = { ...record, state: 'published' as const, publishedAt: transition.at };
    assertAuditComplete(next);
    return next;
  }
  return { ...record, state: 'rolled_back' as const, rolledBackAt: transition.at };
}
