/**
 * 批次调度（spec/12 §5.2）：把模型返回的一批调用切成有序执行组。
 *
 * 屏障语义：
 * - exclusive 是全局屏障：它之前的组必须先全部完成，它之后的组不得越过它提前开始。
 * - per_file / per_session / per_task 使用 barrierKey 串行；不同 key 仍可并行。
 * - parallel 无 key，可自由并行（但仍受并发上限约束）。
 *
 * 作者：Sam（@sam）
 */
import type { ToolInvocation } from '../types.js';
import { executionMode, type ToolDescriptor } from './descriptor.js';

export interface BatchEntry {
  readonly call: ToolInvocation;
  readonly descriptor: ToolDescriptor;
}

export interface ScheduledCall extends BatchEntry {
  readonly barrierKey: string | null;
}

export interface ScheduleGroup {
  readonly mode: 'parallel' | 'sequential' | 'exclusive';
  readonly calls: readonly ScheduledCall[];
}

export const DEFAULT_MAX_PARALLEL = 4;

function readPath(args: ToolInvocation['args']): string | null {
  const path = args['path'];
  if (typeof path === 'string' && path.length > 0) {
    return path;
  }
  // term.run 没有 path，用 cwd 作为文件屏障 key（同一工作目录串行）
  const cwd = args['cwd'];
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : null;
}

/** per_file 的 key 必须来自规范化后的相对路径，避免大小写/软链产生两个 key */
export function barrierKeyOf(
  call: ToolInvocation,
  descriptor: ToolDescriptor,
  normalizePath: (raw: string) => string,
  sessionId: string | undefined,
): string | null {
  switch (descriptor.concurrency) {
    case 'per_file': {
      const raw = readPath(call.args);
      // 无 path/cwd（如终端命令）时退化为「整个工作区」单 key，保证串行而不报错
      return `file:${raw === null ? '<workspace>' : normalizePath(raw)}`;
    }
    case 'per_session':
      return `session:${sessionId ?? call.taskId}`;
    case 'per_task':
      return `task:${call.taskId}`;
    case 'parallel':
    case 'exclusive':
      return null;
  }
}

/** 读文件也带 file key：保证「同文件写后读」不会并发穿透 */
function hasFileBarrier(descriptor: ToolDescriptor): boolean {
  return descriptor.concurrency === 'per_file' || descriptor.pathExposure === 'workspace';
}

export function planBatch(
  entries: readonly BatchEntry[],
  options: {
    readonly normalizePath?: (raw: string) => string;
  } = {},
): readonly ScheduleGroup[] {
  const normalizePath = options.normalizePath ?? ((raw: string) => raw);
  const groups: ScheduleGroup[] = [];
  let current: ScheduledCall[] = [];
  const flush = (): void => {
    if (current.length === 0) {
      return;
    }
    const mode = current.every((entry) => executionMode(entry.descriptor) === 'parallel')
      ? 'parallel'
      : 'sequential';
    groups.push({ mode, calls: current });
    current = [];
  };
  for (const entry of entries) {
    const mode = executionMode(entry.descriptor);
    if (mode === 'exclusive') {
      flush();
      groups.push({
        mode: 'exclusive',
        calls: [
          {
            ...entry,
            barrierKey: barrierKeyOf(
              entry.call,
              entry.descriptor,
              normalizePath,
              entry.call.sessionId,
            ),
          },
        ],
      });
      continue;
    }
    const key = hasFileBarrier(entry.descriptor)
      ? barrierKeyOf(
          entry.call,
          { ...entry.descriptor, concurrency: 'per_file' },
          normalizePath,
          entry.call.sessionId,
        )
      : barrierKeyOf(entry.call, entry.descriptor, normalizePath, entry.call.sessionId);
    current.push({ ...entry, barrierKey: key });
  }
  flush();
  return groups;
}

/**
 * 组内并发上限：不同 barrierKey 可并行，同 key 由串行链约束。
 * 只统计「无 key 调用数 + 不同 key 数」，避免把不同文件的读写误当成串行。
 */
export function groupConcurrency(group: ScheduleGroup, maxParallel = DEFAULT_MAX_PARALLEL): number {
  if (group.mode === 'exclusive') {
    return 1;
  }
  const keys = new Set<string>();
  let unkeyed = 0;
  for (const call of group.calls) {
    if (call.barrierKey === null) {
      unkeyed += 1;
    } else {
      keys.add(call.barrierKey);
    }
  }
  return Math.max(1, Math.min(maxParallel, unkeyed + keys.size));
}
