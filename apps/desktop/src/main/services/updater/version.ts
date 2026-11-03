/**
 * 版本比较与降级判定（spec/29 §11.1 / §11.6）。
 *
 * 只做纯函数：解析、比较、构建号比较。降级拦截的"唯一例外"
 * 是经签名的 rollback 指令，由 manifest.ts 判定，本文件不擅自放行降级。
 *
 * 作者：Sam（@sam）
 */
export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const VERSION_PATTERN = /^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** 解析 SemVer；非法版本返回 null，调用方必须按"非法清单"拒绝 */
export function parseVersion(value: string): ParsedVersion | null {
  const match = VERSION_PATTERN.exec(value.trim());
  if (match === null) {
    return null;
  }
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease === undefined ? [] : prerelease.split('.'),
  };
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  // 无预发布 > 有预发布
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNumeric = /^[0-9]+$/.test(left);
    const rightNumeric = /^[0-9]+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right);
      if (diff !== 0) return diff > 0 ? 1 : -1;
      continue;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    if (left !== right) return left > right ? 1 : -1;
  }
  return 0;
}

/** 语义化比较：a>b 返回 1，a<b 返回 -1，相等返回 0；非法版本抛错 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) {
    throw new Error(`非法版本号：${left === null ? a : b}`);
  }
  if (left.major !== right.major) return left.major > right.major ? 1 : -1;
  if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
  if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

/** 是否为预发布版本（含 -beta / -rc 等） */
export function isPrerelease(value: string): boolean {
  const parsed = parseVersion(value);
  return parsed !== null && parsed.prerelease.length > 0;
}

/** 构建号必须是非负整数；同版本可用更大构建号做 hotfix 替换 */
export function isValidBuild(build: number): boolean {
  return Number.isInteger(build) && build >= 0;
}

/**
 * 是否需要更新。
 * 返回 needed 的同时给出方向，调用方据此区分"升级"与"降级"。
 */
export function compareRelease(
  current: { readonly version: string; readonly build: number },
  candidate: { readonly version: string; readonly build: number },
): 'newer' | 'same' | 'older' {
  const order = compareVersions(candidate.version, current.version);
  if (order > 0) return 'newer';
  if (order < 0) return 'older';
  if (candidate.build > current.build) return 'newer';
  if (candidate.build < current.build) return 'older';
  return 'same';
}
