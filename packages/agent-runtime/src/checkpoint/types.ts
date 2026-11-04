/**
 * Checkpoint 领域契约（spec/12 §7）。
 * 只定义端口与清单结构，工具层通过 CheckpointPort 校验，不直接触碰存储实现。
 *
 * 作者：Sam（@sam）
 */
export type CheckpointTrigger = 'auto' | 'manual' | 'propose_patch' | 'pre_restore';

export type CheckpointChangeType = 'add' | 'modify' | 'delete';

export interface CheckpointFileRecord {
  /** 工作区相对路径（POSIX 分隔符） */
  readonly path: string;
  readonly changeType: CheckpointChangeType;
  readonly existsBefore: boolean;
  /** 快照时刻内容的 sha256；新增文件为 null */
  readonly sha256: string | null;
  readonly size: number;
}

export interface CheckpointManifest {
  readonly checkpointId: string;
  readonly taskId: string;
  readonly createdAt: number;
  readonly trigger: CheckpointTrigger;
  readonly message: string;
  readonly files: readonly CheckpointFileRecord[];
  /** 清单自身的 sha256，用于校验快照未被篡改 */
  readonly manifestSha256: string;
}

export interface CheckpointExpectation {
  readonly path: string;
  /** 期望的基线内容哈希；新增/删除场景为 null */
  readonly baselineSha256: string | null;
}

/** 写路径闸门：apply_patch 必须能证明「该 checkpoint 覆盖了这些基线」 */
export interface CheckpointPort {
  verify(
    checkpointId: string,
    taskId: string,
    expectations: readonly CheckpointExpectation[],
  ): Promise<boolean>;
  /**
   * 可选：创建基线快照（仅 propose_patch 使用）。
   * 只读替身可省略；缺失时 propose_patch 显式失败，不伪造 checkpointId。
   */
  create?(input: CheckpointCreateInput): Promise<CheckpointManifest>;
}

export interface CheckpointCreateInput {
  readonly taskId: string;
  readonly trigger: CheckpointTrigger;
  readonly message: string;
  /** 需要快照的文件/路径（当前磁盘状态即基线） */
  readonly paths: readonly string[];
}

export interface RestoreOutcome {
  readonly checkpointId: string;
  readonly preRestoreCheckpointId: string;
  readonly restoredFiles: readonly string[];
}

export interface ReconcileOutcome {
  readonly checkpointId: string;
  readonly action: 'rolled_back' | 'none' | 'needs_attention';
  readonly preRestoreCheckpointId: string | null;
}
