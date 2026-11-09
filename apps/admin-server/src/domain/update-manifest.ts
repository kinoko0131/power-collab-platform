/**
 * 把通道 + 发布记录投影成客户端清单。
 *
 * 清单字段必须与桌面端 `manifest.ts` 的解析/验签载荷完全一致；
 * 任何字段变化都会改变签名结果，因此这里不做额外字段扩展。
 * 强制更新通过 `minimumVersion = 最新版本` 表达，与客户端既有语义一致。
 *
 * 作者：Sam（@sam）
 */
import type { AdminUpdateChannel, AdminUpdateManifest, AdminUpdateRelease } from '@aster/contracts';

export class ArtifactNameError extends Error {
  readonly artifactUrl: string;

  constructor(artifactUrl: string) {
    super('包地址无法解析出合法的文件名');
    this.name = 'ArtifactNameError';
    this.artifactUrl = artifactUrl;
  }
}

/** 从包地址取文件名；客户端下载契约只允许文件名，不允许路径穿越 */
export function artifactNameOf(artifactUrl: string): string {
  let pathname: string;
  try {
    pathname = new URL(artifactUrl).pathname;
  } catch {
    throw new ArtifactNameError(artifactUrl);
  }
  const raw = pathname.split('/').filter(Boolean).pop() ?? '';
  const decoded = decodeURIComponent(raw);
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(decoded) || decoded === '.' || decoded === '..') {
    throw new ArtifactNameError(artifactUrl);
  }
  return decoded;
}

export function buildAdminUpdateManifest(
  channel: AdminUpdateChannel,
  release: AdminUpdateRelease,
): AdminUpdateManifest {
  return {
    schemaVersion: 1,
    sequence: release.sequence,
    keyId: release.keyId,
    channel: channel.name,
    platform: channel.platform,
    arch: channel.arch,
    version: release.version,
    build: release.build,
    sha256: release.sha256,
    size: release.sizeBytes,
    minimumVersion: channel.required ? release.version : release.minimumVersion,
    rollout: { percent: channel.rolloutPercent },
    notes: release.notes,
    artifactName: artifactNameOf(release.artifactUrl),
    signature: release.signature,
  };
}
