/**
 * fs.read_file（R0，spec/13）。
 * 只允许工作区内文本文件；大文件按行截断并显式标记 truncated。
 *
 * 作者：Sam（@sam）
 */
import { readTextFile, sha256Bytes } from '../fs/io.js';
import {
  assertRealPathInside,
  readOptionalNumber,
  readString,
  toWorkspaceRelative,
} from '../fs/paths.js';
import type {
  ToolArguments,
  ToolDescriptor,
  ToolExecution,
  ToolExecutor,
} from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';

const DEFAULT_MAX_LINES = 200;
const HARD_MAX_LINES = 400;

export const READ_FILE_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.read_file',
  domain: 'fs',
  version: '1.0.0',
  description: '读取工作区内的文本文件片段',
  sideEffects: ['fs.read'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 10_000,
  maxOutputBytes: 262_144,
  pathExposure: 'workspace',
  concurrency: 'parallel',
  idempotent: true,
  dryRunSupported: false,
};

export const readFileTool: ToolExecutor<ToolContext> = {
  descriptor: READ_FILE_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    const { absPath, relPath } = toWorkspaceRelative(
      context.workspaceRoot,
      readString(args, 'path'),
    );
    await assertRealPathInside(context.workspaceRoot, absPath);
    const file = await readTextFile(absPath);
    const lines = file.text.split('\n');
    const requestedOffset = Math.max(1, Math.floor(readOptionalNumber(args, 'offsetLines') ?? 1));
    const requestedLimit = Math.floor(readOptionalNumber(args, 'maxLines') ?? DEFAULT_MAX_LINES);
    const maxLines = Math.min(HARD_MAX_LINES, Math.max(1, requestedLimit));
    const startLine = Math.min(lines.length, requestedOffset);
    const endLine = Math.min(lines.length, startLine + maxLines - 1);
    const content = lines.slice(startLine - 1, endLine).join('\n');
    return {
      result: {
        path: relPath,
        content,
        startLine,
        endLine,
        totalLines: lines.length,
        sha256: sha256Bytes(file.data),
        truncated: file.truncated || endLine < lines.length,
      },
    };
  },
};

/** 便于注册表统一构建 */
export function readFileExecutor(): ToolExecutor<ToolContext> {
  return readFileTool;
}

export type ReadFileArgs = ToolArguments;
