/**
 * IPC 来源校验（纯函数，便于独立单测）。
 *
 * 只按“允许前缀”判断，前缀由主进程以 renderer 目录的 file:// URL 生成；
 * 远程地址、data: 协议与目录外文件都不匹配，因此在 IPC 层被拒绝。
 *
 * 作者：Sam（@sam）
 */
export function isTrustedSourceUrl(url: string, allowedPrefixes: readonly string[]): boolean {
  if (url.length === 0) {
    return false;
  }
  return allowedPrefixes.some((prefix) => prefix.length > 0 && url.startsWith(prefix));
}
