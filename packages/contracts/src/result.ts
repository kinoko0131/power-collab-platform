/**
 * 跨进程统一返回信封（spec/11 §1.3）。
 * 预期内失败用 Result 表达，避免把业务失败当异常抛出。
 *
 * 作者：Sam（@sam）
 */
import type { AppError } from './errors.js';

export type IpcResult<T> = { ok: true; value: T; traceId: string } | { ok: false; error: AppError };
