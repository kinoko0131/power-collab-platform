/**
 * @文件引用展开（主进程侧）。
 *
 * 渲染层只传 `file_ref`（相对路径 + 可选行区间），文件正文一律由主进程读取并
 * 展开成 `text` 内容段，再进入模型网关。这样：
 * 1. 渲染层无法伪造文件内容（只给路径）；
 * 2. 上下文预算按展开后的真实正文计算；
 * 3. 路径解析统一走 workspace-fs 的根目录约束，越界引用直接拒绝。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, modelChat, type ErrorCode } from '@aster/contracts';
import {
  DEFAULT_MAX_EDITABLE_BYTES,
  readTextFile,
  type OpenedTextFile,
  type WorkspaceRoot,
} from '@aster/workspace-fs';
import type { z } from 'zod';
import { assertFsOk, type FsErrorOverrides } from './fs-errors.js';

export type ModelChatRequest = z.infer<typeof modelChat.request>;
export type ModelChatMessage = ModelChatRequest['messages'][number];
export type ModelChatPart = ModelChatMessage['content'][number];

/** 会话可解析到的工作区根；未打开时为 null */
export type ResolvedWorkspace = { readonly root: WorkspaceRoot } | null;

export interface FileRefExpansionOptions {
  /** 优先按会话所属项目解析工作区 */
  readonly resolveWorkspace: (sessionId: string) => Promise<ResolvedWorkspace>;
  /** 无会话时的兜底：当前打开的工作区 */
  readonly activeWorkspace: () => ResolvedWorkspace;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
}

const CHANNEL = modelChat.name;
/**
 * 单引用出网正文上限必须与 workspace-fs 的全文读取上限（DEFAULT_MAX_EDITABLE_BYTES）同口径：
 * 低于它时 file_ref 路径对 >512KB 文件永远只能给出局部正文（E2 判据 FAIL-1 根因：256KB≈32.7%）；
 * 高于它则 readTextFile 自身已截断，出网再多也只是假象。
 * 超出上限的大文件不静默：truncated + nextStartLine 标记仍在（完整性元数据永不裁剪）。
 */
const DEFAULT_MAX_FILE_BYTES = DEFAULT_MAX_EDITABLE_BYTES;
const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

/**
 * 文件读取失败统一映射为模型请求参数错误：
 * `model.chat` 的登记错误码里没有 fs 系列，不能凭空新增通道错误。
 */
const FS_TO_MODEL: FsErrorOverrides = {
  'ASTER-FS-NOT-FOUND': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-PERMISSION': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-NOT-A-DIRECTORY': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-OUTSIDE-WORKSPACE': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-READ-ONLY': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-TOO-LARGE': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-BINARY': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-ENCODING': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-INVALID-ARGS': 'ASTER-MODEL-BAD-REQUEST',
  'ASTER-FS-INTERNAL': 'ASTER-MODEL-BAD-REQUEST',
};

function hasFileRef(message: ModelChatMessage): boolean {
  return message.content.some((part) => part.type === 'file_ref');
}

function badRequest(
  traceId: string,
  reason: string,
  path?: string,
): ReturnType<typeof createAppError> {
  const details: Record<string, string> = { channel: CHANNEL, reason };
  if (path !== undefined) details['path'] = path;
  const code: ErrorCode = 'ASTER-MODEL-BAD-REQUEST';
  return createAppError(code, traceId, details);
}

function sliceLines(
  content: string,
  startLine: number | undefined,
  endLine: number | undefined,
): { readonly text: string; readonly range: string | null } {
  if (startLine === undefined && endLine === undefined) {
    return { text: content, range: null };
  }
  const lines = content.split('\n');
  const start = startLine === undefined ? 1 : startLine;
  const end = endLine === undefined ? lines.length : endLine;
  const text = lines.slice(start - 1, end).join('\n');
  const suffix = endLine === undefined ? '' : `-${Math.min(end, lines.length)}`;
  return { text, range: `${start}${suffix}` };
}

/**
 * 按字节裁剪并保持 UTF-8 边界。
 *
 * 为什么不能用 String.slice(0, maxBytes)：那是按「字符数」裁剪，
 * 中文/emoji 会让出网字节数超过预算（预算闸门形同虚设），
 * 且切在多字节序列中间会解出 \uFFFD，破坏"正文可按字节复原"的前提。
 */
function cutUtf8Bytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.byteLength <= maxBytes) return text;
  let cut = Math.max(0, Math.min(maxBytes, buffer.byteLength - 1));
  // 0x80–0xBF 是续字节，不能作为裁剪点
  while (cut > 0 && (buffer.readUInt8(cut) & 0xc0) === 0x80) cut -= 1;
  return buffer.subarray(0, cut).toString('utf8');
}

/** 出网正文的行覆盖情况：只描述"这次真正给了多少"，绝不暗示覆盖全文 */
interface Coverage {
  readonly startLine: number;
  readonly endLine: number;
  readonly totalLines: number | null;
  readonly emittedBytes: number;
  readonly nextStartLine: number | null;
}

function coverageOf(text: string, range: string | null, totalLinesKnown: number | null): Coverage {
  const startLine = range === null ? 1 : Number.parseInt(range.split('-')[0] ?? '1', 10) || 1;
  const emittedBytes = Buffer.byteLength(text, 'utf8');
  const lineCount = text.length === 0 ? 0 : text.split('\n').length;
  const endLine = lineCount === 0 ? startLine : startLine + lineCount - 1;
  const complete = totalLinesKnown === null ? false : endLine >= totalLinesKnown;
  return {
    startLine,
    endLine,
    totalLines: totalLinesKnown,
    emittedBytes,
    nextStartLine: complete ? null : endLine + 1,
  };
}

function formatFileBlock(
  path: string,
  file: OpenedTextFile,
  text: string,
  range: string | null,
  truncated: boolean,
  coverage: Coverage,
): string {
  // sha256 / totalBytes 始终来自 workspace-fs 的全文口径，与本次出网多少正文无关
  const attributes = [
    `path="${path}"`,
    `sha256="${file.sha256}"`,
    `totalBytes="${file.sizeBytes}"`,
    ...(coverage.totalLines === null ? [] : [`totalLines="${coverage.totalLines}"`]),
    `emittedBytes="${coverage.emittedBytes}"`,
    ...(range === null ? [] : [`lines="${range}"`]),
    `coveredLines="${coverage.startLine}-${coverage.endLine}"`,
    ...(coverage.nextStartLine === null
      ? []
      : [`nextStartLine="${coverage.nextStartLine}"`, 'more="true"']),
    `truncated="${truncated ? 'true' : 'false'}"`,
  ];
  return `<file ${attributes.join(' ')}>\n${text}\n</file>`;
}

/**
 * 把消息里的 `file_ref` 段原地替换为带正文的 `text` 段。
 * 没有引用时直接返回原请求，避免普通回合付出额外工作区解析成本。
 */
export async function expandFileRefs(
  request: ModelChatRequest,
  options: FileRefExpansionOptions,
): Promise<ModelChatRequest> {
  const referenced = request.messages.some(hasFileRef);
  if (!referenced) return request;

  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  let workspace: ResolvedWorkspace = null;
  const resolveRoot = async (): Promise<WorkspaceRoot> => {
    workspace ??=
      request.sessionId === undefined
        ? options.activeWorkspace()
        : await options.resolveWorkspace(request.sessionId);
    if (workspace === null) {
      throw badRequest(request.traceId, 'file_ref_workspace_unavailable');
    }
    return workspace.root;
  };

  let consumedBytes = 0;
  const messages: ModelChatMessage[] = [];

  for (const message of request.messages) {
    if (!hasFileRef(message)) {
      messages.push(message);
      continue;
    }
    const content: ModelChatPart[] = [];
    for (const part of message.content) {
      if (part.type !== 'file_ref') {
        content.push(part);
        continue;
      }
      const root = await resolveRoot();
      if (
        part.startLine !== undefined &&
        part.endLine !== undefined &&
        part.startLine > part.endLine
      ) {
        throw badRequest(request.traceId, 'file_ref_invalid_line_range', part.path);
      }
      const file = assertFsOk(
        await readTextFile({ root, relativePath: part.path }),
        request.traceId,
        CHANNEL,
        FS_TO_MODEL,
      );
      if (file.encoding === 'unknown') {
        throw badRequest(request.traceId, 'file_ref_encoding_unknown', part.path);
      }
      if (file.readOnlyReasons.includes('binary')) {
        throw badRequest(request.traceId, 'file_ref_binary', part.path);
      }

      const sliced = sliceLines(file.content, part.startLine, part.endLine);
      const remaining = Math.max(0, Math.min(maxFileBytes, maxTotalBytes - consumedBytes));
      // workspace-fs 已按 5MiB 截断正文时，行数不再是全文口径，只能报告"未知"
      const totalLines = file.truncated ? null : file.content.split('\n').length;
      const budgeted = cutUtf8Bytes(sliced.text, remaining);
      const coverage = coverageOf(budgeted, sliced.range, totalLines);
      const truncated =
        file.truncated ||
        Buffer.byteLength(sliced.text, 'utf8') > remaining ||
        coverage.nextStartLine !== null;
      consumedBytes += coverage.emittedBytes;
      content.push({
        type: 'text',
        text: formatFileBlock(part.path, file, budgeted, sliced.range, truncated, coverage),
      });
    }
    messages.push({ ...message, content });
  }

  return { ...request, messages };
}
