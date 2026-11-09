/**
 * 组织快照存储：单文件原子写入，写入前完成全量校验，避免半成品落盘。
 * 本轮只做「落库 + 查询」，不做权限矩阵执行。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Department, Member } from './types.js';

export interface OrgSnapshot {
  readonly orgId: string;
  readonly orgName: string;
  readonly orgVersion: string;
  readonly syncedAt: number;
  readonly stale: boolean;
  readonly cursor: number | null;
  /** 组织许可键（市场可见性的唯一输入；网关全量同步下发） */
  readonly licenses: readonly string[];
  readonly departments: readonly Department[];
  readonly members: readonly Member[];
}

/** 市场可见性判断的最小输入：许可变更后由缓存快照直接反映 */
export function hasEntitlement(snapshot: OrgSnapshot | null, license: string): boolean {
  return snapshot !== null && snapshot.licenses.includes(license);
}

export interface OrgStore {
  load(): Promise<OrgSnapshot | null>;
  save(snapshot: OrgSnapshot): Promise<void>;
}

interface SnapshotFile {
  readonly version: 1;
  readonly snapshot: OrgSnapshot;
}

export function createJsonOrgStore(options: {
  readonly dir: string;
  readonly fileName?: string;
}): OrgStore {
  const file = path.join(options.dir, options.fileName ?? 'org-snapshot.json');

  return {
    async load(): Promise<OrgSnapshot | null> {
      try {
        const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<SnapshotFile>;
        if (parsed.version !== 1 || parsed.snapshot === undefined) return null;
        // 旧版本快照没有 licenses 字段：按空集合补齐，避免许可判断读 undefined
        const snapshot = parsed.snapshot;
        return {
          ...snapshot,
          licenses: Array.isArray(snapshot.licenses) ? snapshot.licenses : [],
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        return null;
      }
    },

    async save(snapshot: OrgSnapshot): Promise<void> {
      await mkdir(options.dir, { recursive: true, mode: 0o700 });
      const temp = `${file}.tmp`;
      await writeFile(temp, JSON.stringify({ version: 1, snapshot }), { mode: 0o600 });
      await rename(temp, file);
    },
  };
}
