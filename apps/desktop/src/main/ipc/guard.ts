/**
 * IPC 来源校验（纯函数，便于独立单测）。
 *
 * 判定方式改为「先解析 URL，再比较规范化后的 host + pathname」，不再用字符串前缀：
 * 前缀比较会把 `index.html.bak`、`index.html/../../evil.html` 这类同前缀
 * 但并非同一文件的地址误放行（R-01）。解析后 pathname 会被 WHATWG URL
 * 按 RFC 3986 规范化掉 `..` 段，因此越权路径自然不相等。
 * 仅允许 file: 协议；query 与 hash 差异视为同一页面，仍然放行。
 * host 也必须一致：`file://evilhost/...` 与本地文件 `file:///...` 不是同一个来源（O-2）。
 *
 * 作者：Sam（@sam）
 */
export function isTrustedSourceUrl(url: string, allowedPrefixes: readonly string[]): boolean {
  if (url.length === 0 || allowedPrefixes.length === 0) {
    return false;
  }

  const target = parseFileUrl(url);
  if (target === null) {
    return false;
  }

  return allowedPrefixes.some((prefix) => {
    if (prefix.length === 0) {
      return false;
    }
    const allowed = parseFileUrl(prefix);
    return (
      allowed !== null &&
      normalizeHost(allowed) === normalizeHost(target) &&
      normalizePathname(allowed) === normalizePathname(target)
    );
  });
}

/** 只接受可解析且协议为 file: 的地址；其他协议或非法字符串一律视为不可信 */
function parseFileUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'file:' ? parsed : null;
  } catch {
    return null;
  }
}

/** host 统一小写比较：本地文件 host 为空串，`file://evilhost/...` 不与之相等 */
function normalizeHost(parsed: URL): string {
  return parsed.host.toLowerCase();
}

/**
 * 先解码百分号编码再比较，避免 `index%2Ehtml` 这类编码形式与实际文件同名却不等价；
 * 解码失败（非法转义）时退回原始 pathname，宁可拒绝也不放宽。
 */
function normalizePathname(parsed: URL): string {
  try {
    return decodeURIComponent(parsed.pathname);
  } catch {
    return parsed.pathname;
  }
}
