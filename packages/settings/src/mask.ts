/**
 * 密钥遮罩：UI 与审计只展示末四位（spec/31 §2.2、spec/27 §9）。
 *
 * 作者：Sam（@sam）
 */
export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}
