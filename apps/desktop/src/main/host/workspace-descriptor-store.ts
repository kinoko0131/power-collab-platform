/**
 * 工作区 descriptor 根路径持久化（P8 重启恢复）。
 *
 * 事实：descriptor 只在主进程 registry 内有效；重启后会话里的 projectId 无法解析到根，
 * 回合端口就会回落到“活动根”，导致会话被写到错误目录。
 * 因此把 `projectId（= workspaceId） → 根路径` 落盘，重启后按路径重开。
 *
 * 取舍（与 workspace-host 的重开策略配套）：
 * - 只持久化根路径，不持久化 trustState：重开后一律 restricted，写入 fail-closed，
 *   用户需通过既有 workspace.setTrust 显式确认一次；
 * - 重开时重新计算 workspaceId，与记录不一致（路径已移动/符号链接目标变化）即拒绝，
 *   不做“猜路径”，避免把会话串到另一个目录。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** 单条记录：只用重开所需的最小字段 */
export interface WorkspaceDescriptorRecord {
  readonly workspaceId: string;
  /** 打开时的绝对路径（非 realpath）；重开时再算一次 ID 做一致性校验 */
  readonly rootPath: string;
  readonly openedAt: number;
}

export interface WorkspaceDescriptorStore {
  load(): Promise<readonly WorkspaceDescriptorRecord[]>;
  save(records: readonly WorkspaceDescriptorRecord[]): Promise<void>;
}

/** 保留上限：只服务会话归属恢复，不需要无限增长 */
export const MAX_PERSISTED_DESCRIPTORS = 50;

function isRecord(value: unknown): value is WorkspaceDescriptorRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['workspaceId'] === 'string' &&
    typeof record['rootPath'] === 'string' &&
    record['rootPath'].length > 0 &&
    typeof record['openedAt'] === 'number' &&
    Number.isInteger(record['openedAt']) &&
    record['openedAt'] >= 0
  );
}

/**
 * 按 workspaceId 去重并保留最近打开的条目。
 *
 * 淘汰规则（P8 补）：
 * - 传入 referencedIds 时，被会话引用的 descriptor 永不淘汰；
 * - 超限只淘汰“无引用且最旧”的条目；
 * - 若被引用条目已超过上限，则全部保留（宁可超限，也不让会话变孤儿）；
 * - 未传 referencedIds（无引用信息）时沿用纯时间淘汰。
 *
 * 作者：Sam（@sam）
 */
export function upsertDescriptorRecord(
  records: readonly WorkspaceDescriptorRecord[],
  entry: WorkspaceDescriptorRecord,
  referencedIds?: ReadonlySet<string>,
): WorkspaceDescriptorRecord[] {
  const merged = records.filter((item) => item.workspaceId !== entry.workspaceId);
  merged.push(entry);
  const sorted = merged.sort((left, right) => right.openedAt - left.openedAt);
  if (referencedIds === undefined || sorted.length <= MAX_PERSISTED_DESCRIPTORS) {
    return sorted.slice(0, MAX_PERSISTED_DESCRIPTORS);
  }

  const referenced = sorted.filter((item) => referencedIds.has(item.workspaceId));
  const unreferenced = sorted.filter((item) => !referencedIds.has(item.workspaceId));
  if (referenced.length >= MAX_PERSISTED_DESCRIPTORS) return referenced;
  return [
    ...referenced,
    ...unreferenced.slice(0, MAX_PERSISTED_DESCRIPTORS - referenced.length),
  ].sort((left, right) => right.openedAt - left.openedAt);
}

export function createJsonWorkspaceDescriptorStore(filePath: string): WorkspaceDescriptorStore {
  return {
    async load() {
      try {
        const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'));
        return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
      } catch {
        // 首次启动无文件或内容损坏都属于正常降级：恢复失败由调用方按“不可还原”处理
        return [];
      }
    },

    async save(records) {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp-${process.pid}`;
      await writeFile(tempPath, JSON.stringify(records, null, 2), 'utf8');
      await rename(tempPath, filePath);
    },
  };
}
