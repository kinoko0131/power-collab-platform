/**
 * 最近项目持久化（K1）。
 *
 * workspace-fs 只提供纯函数（排序/去重/上限），落盘由主进程负责。这里用单文件
 * JSON：写入走「临时文件 + rename」，读取遇到损坏一律降级为空列表并标记 corrupt，
 * 避免一个坏文件让产品无法启动（损坏由上层记录日志，不阻断打开流程）。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RecentProjectEntry } from '@aster/workspace-fs';

export interface RecentProjectsLoadResult {
  readonly entries: readonly RecentProjectEntry[];
  /** 文件存在但内容不可解析/结构非法；调用方仍应使用 entries（可能为空） */
  readonly corrupt: boolean;
}

export interface RecentProjectStore {
  load(): Promise<RecentProjectsLoadResult>;
  save(entries: readonly RecentProjectEntry[]): Promise<void>;
}

const INDEX_STATUS = new Set(['idle', 'indexing', 'ready', 'partial']);

function isRecentEntry(value: unknown): value is RecentProjectEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record['path'] === 'string' &&
    record['path'].length > 0 &&
    typeof record['name'] === 'string' &&
    record['name'].length > 0 &&
    typeof record['lastOpenedAt'] === 'number' &&
    Number.isInteger(record['lastOpenedAt']) &&
    record['lastOpenedAt'] >= 0 &&
    typeof record['indexStatus'] === 'string' &&
    INDEX_STATUS.has(record['indexStatus']) &&
    typeof record['available'] === 'boolean'
  );
}

/** @param filePath 主进程 userData 下的 JSON 路径（由 index.ts 注入，便于测试） */
export function createJsonRecentProjectStore(filePath: string): RecentProjectStore {
  return {
    async load(): Promise<RecentProjectsLoadResult> {
      let raw: string;
      try {
        raw = await readFile(filePath, 'utf8');
      } catch (error) {
        // 首次启动没有文件属于正常状态，不标记损坏
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return { entries: [], corrupt: false };
        }
        return { entries: [], corrupt: true };
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
          return { entries: [], corrupt: true };
        }
        const valid = parsed.filter(isRecentEntry);
        // 部分条目损坏时保留可用条目，同时上报 corrupt 便于诊断
        return { entries: valid, corrupt: valid.length !== parsed.length };
      } catch {
        return { entries: [], corrupt: true };
      }
    },

    async save(entries: readonly RecentProjectEntry[]): Promise<void> {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp-${process.pid}`;
      await writeFile(tempPath, JSON.stringify(entries, null, 2), 'utf8');
      await rename(tempPath, filePath);
    },
  };
}
