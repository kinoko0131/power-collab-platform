/**
 * 更新通道、灰度判定与设备哈希（spec/29 §11.2 / §11.4 / §11.11）。
 *
 * 灰度的唯一判据是 sha256(deviceId + "\n" + version) 的前 8 位十六进制；
 * 禁止随机数、时间戳或请求顺序参与判定，保证同一设备每次结果稳定。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { UpdateChannelSchema, type UpdateChannel } from '@aster/contracts';

export const DEFAULT_CHANNEL: UpdateChannel = 'stable';

/** 通道白名单校验；非法值直接抛出，防止跨通道串版本 */
export function normalizeChannel(value: string | undefined | null): UpdateChannel {
  const parsed = UpdateChannelSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`非法更新通道：${String(value)}`);
  }
  return parsed.data;
}

/** `stable` 只接受正式版；预发布包只允许出现在 beta/hotfix */
export function channelAllowsVersion(channel: UpdateChannel, version: string): boolean {
  const prerelease = /-[0-9A-Za-z]/.test(version);
  if (channel === 'stable') {
    return !prerelease;
  }
  return true;
}

/** 设备哈希前缀：检查请求只带前 8 位，用于灰度与隐私最小化 */
export function deviceHashPrefix(deviceId: string): string {
  return createHash('sha256').update(deviceId).digest('hex').slice(0, 8);
}

/**
 * 灰度桶 0–99：sha256(deviceId + "\n" + version) 前 8 位转整数后取模。
 * 版本参与哈希，保证不同版本的放量互不相关，但同一版本对同一设备恒定。
 */
export function rolloutBucket(deviceId: string, version: string): number {
  const digest = createHash('sha256').update(`${deviceId}\n${version}`).digest('hex');
  return Number.parseInt(digest.slice(0, 8), 16) % 100;
}

export interface RolloutRule {
  readonly percent: number;
  readonly departments?: readonly string[];
  readonly devicePrefixes?: readonly string[];
}

/**
 * 灰度是否命中。三个维度取交集：百分比必须命中；
 * 若清单给了部门/设备白名单，还必须在名单内。
 */
export function isInRollout(
  deviceId: string,
  version: string,
  rollout: RolloutRule,
  context: { readonly departmentId?: string } = {},
): boolean {
  if (!Number.isInteger(rollout.percent) || rollout.percent < 0 || rollout.percent > 100) {
    return false;
  }
  if (rollout.percent === 0) {
    return false;
  }
  if (rolloutBucket(deviceId, version) >= rollout.percent) {
    return false;
  }
  if (rollout.departments !== undefined && rollout.departments.length > 0) {
    if (context.departmentId === undefined || !rollout.departments.includes(context.departmentId)) {
      return false;
    }
  }
  if (rollout.devicePrefixes !== undefined && rollout.devicePrefixes.length > 0) {
    const prefix = deviceHashPrefix(deviceId);
    if (!rollout.devicePrefixes.includes(prefix)) {
      return false;
    }
  }
  return true;
}
