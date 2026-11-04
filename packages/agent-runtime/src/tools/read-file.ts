/**
 * fs.read_file（R0，spec/13）。
 * 只允许工作区内文本文件；单次返回按「行窗口 + 字节预算」裁剪，但完整性元数据永不裁剪。
 *
 * 设计约束（E2 判据的直接来源）：
 * 1) 上下文预算要求单次正文有界，所以仍保留行数默认/硬上限与窗口字节上限；
 * 2) 但「内容哈希 == 源文件哈希」必须与读取窗口无关：sha256 一律是全文流式哈希，
 *    并同时给出 totalBytes / totalLines / truncated / nextOffsetLines，
 *    使调用方能按 offsetLines 续读，把整份文件按字节复原（>512KB 亦然）；
 * 3) 窗口字节上限刻意小于 descriptor.maxOutputBytes，避免整窗被总线 capOutput 降级成 preview。
 *
 * 作者：Sam（@sam）
 */
import { readLineWindow } from '../fs/io.js';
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
/** 单次窗口正文上限：留足余量给 JSON 负载，确保不被 capOutput 换成预览 */
const MAX_WINDOW_BYTES = 128_000;

export const READ_FILE_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.read_file',
  domain: 'fs',
  version: '1.0.0',
  description: '读取工作区内的文本文件片段',
  sideEffects: ['fs.read'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 30_000,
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
    const requestedOffset = Math.max(1, Math.floor(readOptionalNumber(args, 'offsetLines') ?? 1));
    const requestedLimit = Math.floor(readOptionalNumber(args, 'maxLines') ?? DEFAULT_MAX_LINES);
    const maxLines = Math.min(HARD_MAX_LINES, Math.max(1, requestedLimit));
    const window = await readLineWindow(absPath, {
      startLine: requestedOffset,
      maxLines,
      maxWindowBytes: MAX_WINDOW_BYTES,
    });
    // 完整性的唯一口径：既看是否读到最后一行，也看窗口内是否发生了行内裁剪。
    // 只看行号会让「600KB 单行文件」谎称 coverage=complete，只交付 128KB 正文。
    const incomplete = window.truncated || window.windowTruncated;
    return {
      result: {
        path: relPath,
        content: window.text,
        startLine: window.startLine,
        endLine: window.endLine,
        totalLines: window.totalLines,
        totalBytes: window.totalBytes,
        windowBytes: window.windowBytes,
        // 全文流式哈希：窗口截断不影响它，调用方据此即可判定完整性
        sha256: window.sha256,
        truncated: incomplete,
        windowTruncated: window.windowTruncated,
        nextOffsetLines: window.nextOffsetLines,
        coverage: incomplete ? 'partial' : 'complete',
        // 单行本身超出窗口预算时按行分页无法复原全文：显式标注原因，绝不静默
        ...(window.windowTruncated ? { limitReason: 'line_exceeds_window_budget' } : {}),
      },
    };
  },
};

/** 便于注册表统一构建 */
export function readFileExecutor(): ToolExecutor<ToolContext> {
  return readFileTool;
}

export type ReadFileArgs = ToolArguments;
