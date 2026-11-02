/**
 * 工作区文件系统错误信封。
 *
 * 本包的错误码暂未进入 `packages/contracts/errors.ts`（契约包由 contracts 模块独占）。
 * 因此这里只定义库内可判定错误码，跨进程暴露前必须走
 * `reports/<taskId>/contract-requests.md` 的登记流程，再由 contracts 模块落库。
 *
 * 作者：Sam（@sam）
 */
export const WORKSPACE_FS_ERROR_CODES = [
  'ASTER-FS-NOT-FOUND',
  'ASTER-FS-PERMISSION',
  'ASTER-FS-NOT-A-DIRECTORY',
  'ASTER-FS-OUTSIDE-WORKSPACE',
  'ASTER-FS-READ-ONLY',
  'ASTER-FS-TOO-LARGE',
  'ASTER-FS-BINARY',
  'ASTER-FS-ENCODING',
  'ASTER-FS-CHANGED',
  'ASTER-FS-DISK-FULL',
  'ASTER-FS-INVALID-ARGS',
  'ASTER-FS-INTERNAL',
] as const;

export type WorkspaceFsErrorCode = (typeof WORKSPACE_FS_ERROR_CODES)[number];

/** details 只允许标量，禁止把文件正文或绝对路径写入日志/错误详情 */
export type WorkspaceFsErrorDetails = Readonly<Record<string, string | number | boolean>>;

export interface WorkspaceFsError {
  readonly code: WorkspaceFsErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: WorkspaceFsErrorDetails;
}

export type FsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WorkspaceFsError };

interface ErrorSpec {
  readonly message: string;
  readonly retryable: boolean;
}

const ERROR_SPECS: Readonly<Record<WorkspaceFsErrorCode, ErrorSpec>> = {
  'ASTER-FS-NOT-FOUND': { message: '路径不存在', retryable: false },
  'ASTER-FS-PERMISSION': { message: '没有访问该路径的权限', retryable: false },
  'ASTER-FS-NOT-A-DIRECTORY': { message: '目标不是文件夹', retryable: false },
  'ASTER-FS-OUTSIDE-WORKSPACE': { message: '路径超出工作区范围', retryable: false },
  'ASTER-FS-READ-ONLY': { message: '当前工作区为只读模式', retryable: false },
  'ASTER-FS-TOO-LARGE': { message: '文件超过可编辑大小上限', retryable: false },
  'ASTER-FS-BINARY': { message: '二进制文件不支持文本编辑', retryable: false },
  'ASTER-FS-ENCODING': { message: '无法可靠识别文件编码', retryable: false },
  'ASTER-FS-CHANGED': { message: '文件已被外部修改', retryable: true },
  'ASTER-FS-DISK-FULL': { message: '磁盘空间不足', retryable: true },
  'ASTER-FS-INVALID-ARGS': { message: '参数不合法', retryable: false },
  'ASTER-FS-INTERNAL': { message: '文件系统内部错误', retryable: false },
};

export function fsError(
  code: WorkspaceFsErrorCode,
  details?: WorkspaceFsErrorDetails,
): WorkspaceFsError {
  const spec = ERROR_SPECS[code];
  return details
    ? { code, message: spec.message, retryable: spec.retryable, details }
    : { code, message: spec.message, retryable: spec.retryable };
}

export function ok<T>(value: T): FsResult<T> {
  return { ok: true, value };
}

export function err<T = never>(
  code: WorkspaceFsErrorCode,
  details?: WorkspaceFsErrorDetails,
): FsResult<T> {
  return { ok: false, error: fsError(code, details) };
}

/**
 * 把 Node 的 errno 归一为可判定错误码。
 *
 * 这里只做映射，不吞掉未知错误：未知一律 INTERNAL，避免把原始异常结构
 * （可能含绝对路径）跨模块泄漏。
 */
export function mapNodeError(error: unknown): WorkspaceFsErrorCode {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return 'ASTER-FS-INTERNAL';
  }
  const code = String((error as { code: unknown }).code);
  switch (code) {
    case 'ENOENT':
      return 'ASTER-FS-NOT-FOUND';
    case 'EACCES':
    case 'EPERM':
      return 'ASTER-FS-PERMISSION';
    case 'ENOTDIR':
      // 保留码（spec/13 §fs.list_dir）：旧的 NOT_DIRECTORY 命名已弃用，仅保留在契约弃用映射
      return 'ASTER-FS-NOT-A-DIRECTORY';
    case 'EISDIR':
      return 'ASTER-FS-INVALID-ARGS';
    case 'ENOSPC':
    case 'EDQUOT':
      return 'ASTER-FS-DISK-FULL';
    default:
      return 'ASTER-FS-INTERNAL';
  }
}
