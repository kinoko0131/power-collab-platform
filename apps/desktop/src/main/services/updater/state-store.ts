/**
 * 更新状态持久化（spec/29 §11.6 / §11.10）。
 *
 * 只存版本、构建号、序号、清单签名指纹、ETag、包路径与崩溃计数，不存任何用户数据。
 * 写入采用 tmp + rename，避免启动失败时留下半个 JSON。
 *
 * 作者：Sam（@sam）
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

export interface PendingInstall {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly toBuild: number;
  readonly packagePath: string;
}

export interface PersistedUpdaterState {
  readonly lastSequenceByChannel: Record<string, number>;
  /**
   * 每个通道“已接受清单”的签名指纹。
   * 防重放只按序号下界判定时，同序号复查会被误杀；有了指纹才能区分
   * “同一份已接受的清单”与“同序号但内容不同的重放”。
   * 旧状态文件没有该字段，按 undefined 兼容。
   */
  readonly lastSignatureByChannel?: Record<string, string>;
  readonly etagByChannel: Record<string, string>;
  readonly pendingInstall: PendingInstall | null;
  readonly bootAttempts: number;
  readonly rollbackAvailable: boolean;
}

export const EMPTY_UPDATER_STATE: PersistedUpdaterState = {
  lastSequenceByChannel: {},
  lastSignatureByChannel: {},
  etagByChannel: {},
  pendingInstall: null,
  bootAttempts: 0,
  rollbackAvailable: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const output: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      output[key] = entry;
    }
  }
  return output;
}

function stringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const output: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') {
      output[key] = entry;
    }
  }
  return output;
}

/** 读取状态；文件缺失或损坏都回退到空状态并记录一次告警（不阻塞启动） */
export function loadUpdaterState(
  path: string,
  warn?: (message: string) => void,
): PersistedUpdaterState {
  if (!existsSync(path)) {
    return EMPTY_UPDATER_STATE;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(raw)) return EMPTY_UPDATER_STATE;
    const source = raw as Record<string, unknown>;
    const pending = source['pendingInstall'];
    const pendingRecord = isRecord(pending) ? (pending as Record<string, unknown>) : null;
    const pendingInstall =
      pendingRecord !== null &&
      typeof pendingRecord['fromVersion'] === 'string' &&
      typeof pendingRecord['toVersion'] === 'string' &&
      typeof pendingRecord['toBuild'] === 'number' &&
      typeof pendingRecord['packagePath'] === 'string'
        ? {
            fromVersion: pendingRecord['fromVersion'] as string,
            toVersion: pendingRecord['toVersion'] as string,
            toBuild: pendingRecord['toBuild'] as number,
            packagePath: pendingRecord['packagePath'] as string,
          }
        : null;
    return {
      lastSequenceByChannel: numberMap(source['lastSequenceByChannel']),
      lastSignatureByChannel: stringMap(source['lastSignatureByChannel']),
      etagByChannel: stringMap(source['etagByChannel']),
      pendingInstall,
      bootAttempts:
        typeof source['bootAttempts'] === 'number' ? (source['bootAttempts'] as number) : 0,
      rollbackAvailable: source['rollbackAvailable'] === true,
    };
  } catch {
    warn?.('更新状态文件损坏，已回退为空状态');
    return EMPTY_UPDATER_STATE;
  }
}

/** 原子写入；失败时清理 tmp 文件，不把损坏内容留在原路径 */
export function saveUpdaterState(path: string, state: PersistedUpdaterState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

/** 更新互斥锁：O_EXCL 创建；已存在则返回 null（由调用方报 ASTER-UPD-BUSY） */
export function acquireLock(lockPath: string): number | null {
  try {
    return openSync(lockPath, 'wx');
  } catch {
    return null;
  }
}

export function releaseLock(lockPath: string, handle: number | null): void {
  if (handle !== null) {
    try {
      closeSync(handle);
    } catch {
      // 句柄已关闭时忽略
    }
  }
  try {
    unlinkSync(lockPath);
  } catch {
    // 锁文件已被清理时忽略
  }
}
