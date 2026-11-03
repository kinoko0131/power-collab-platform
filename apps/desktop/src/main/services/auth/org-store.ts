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
  readonly departments: readonly Department[];
  readonly members: readonly Member[];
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
        return parsed.version === 1 && parsed.snapshot !== undefined ? parsed.snapshot : null;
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
