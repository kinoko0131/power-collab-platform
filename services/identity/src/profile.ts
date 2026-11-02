/**
 * profile 加载与校验（spec/30 §3.4、§2.4）。
 *
 * timing.json 是唯一时序来源；manifest 声明契约版本与错误码清单，
 * 缺失或版本不符一律 fail-closed（ASTER-DEP-PROFILE-NOT-FOUND）。
 *
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface MockProfile {
  depId: string;
  profileId: string;
  contractVersion: string;
  qrTtlSec: number;
  pollIntervalMs: number;
  pollBackoffMs: number;
  exchangeTimeoutMs: number;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  rateLimit: { maxFailures: number; windowMs: number; lockMs: number };
  clockSkewMaxMs: number;
  errorCodes: string[];
}

export class DepError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DepError';
  }
}

export const DEFAULT_PROFILE_DIR = fileURLToPath(
  new URL('../../../fixtures/mock/idp.dingtalk/dingtalk-v1/', import.meta.url),
);

function requireNumber(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new DepError('ASTER-DEP-PROFILE-NOT-FOUND', `timing.json 缺少合法数值字段：${key}`);
  }
  return value;
}

function readJson(path: string): Record<string, unknown> {
  if (!existsSync(path))
    throw new DepError('ASTER-DEP-PROFILE-NOT-FOUND', `profile 文件不存在：${path}`);
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new DepError('ASTER-DEP-PROFILE-NOT-FOUND', `profile 文件不是 JSON 对象：${path}`);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof DepError) throw error;
    throw new DepError('ASTER-DEP-PROFILE-NOT-FOUND', `profile 文件解析失败：${path}`);
  }
}

export function loadProfile(dir = DEFAULT_PROFILE_DIR): MockProfile {
  const manifest = readJson(`${dir}/manifest.json`);
  const timing = readJson(`${dir}/timing.json`);
  const contractVersion = manifest['contractVersion'];
  if (typeof contractVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}\.\d+$/u.test(contractVersion)) {
    throw new DepError(
      'ASTER-DEP-PROFILE-NOT-FOUND',
      'contractVersion 格式非法（应为 YYYY-MM-DD.n）',
    );
  }
  const depId = manifest['depId'];
  const profileId = manifest['profileId'];
  const errorCodes = manifest['errorCodes'];
  if (typeof depId !== 'string' || typeof profileId !== 'string' || !Array.isArray(errorCodes)) {
    throw new DepError('ASTER-DEP-PROFILE-NOT-FOUND', 'manifest 缺少 depId/profileId/errorCodes');
  }
  const rate = timing['rateLimit'];
  if (typeof rate !== 'object' || rate === null) {
    throw new DepError('ASTER-DEP-PROFILE-NOT-FOUND', 'timing.json 缺少 rateLimit');
  }
  return {
    depId,
    profileId,
    contractVersion,
    qrTtlSec: requireNumber(timing, 'qrTtlSec'),
    pollIntervalMs: requireNumber(timing, 'pollIntervalMs'),
    pollBackoffMs: requireNumber(timing, 'pollBackoffMs'),
    exchangeTimeoutMs: requireNumber(timing, 'exchangeTimeoutMs'),
    accessTokenTtlSec: requireNumber(timing, 'accessTokenTtlSec'),
    refreshTokenTtlSec: requireNumber(timing, 'refreshTokenTtlSec'),
    rateLimit: {
      maxFailures: requireNumber(rate as Record<string, unknown>, 'maxFailures'),
      windowMs: requireNumber(rate as Record<string, unknown>, 'windowMs'),
      lockMs: requireNumber(rate as Record<string, unknown>, 'lockMs'),
    },
    clockSkewMaxMs: requireNumber(timing, 'clockSkewMaxMs'),
    errorCodes: errorCodes.map((code: unknown) => String(code)),
  };
}
