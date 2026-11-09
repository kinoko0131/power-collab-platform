/**
 * 更新清单解析、规范化序列化、Ed25519 验签与防重放（spec/29 §11.6）。
 *
 * 信任边界：
 * - 签名覆盖除 signature 外的整个清单规范化 JSON（键排序、无空白）；
 * - sequence 必须不小于该通道已见序号；更小的序号一律拒绝（防"旧而签名有效"的重放）。
 *   同序号仅接受同一份签名指纹（同一已接受清单的复查），内容不同的同序号视为重放；
 *   旧状态缺少指纹时放行一次并补写，避免升级后同序号更新被永久误杀。
 * - 不把时间戳纳入判定（AUTH-2011 已证明时钟偏移会误杀）；
 * - 唯一允许降级的情形是清单携带同链签名的 rollback 指令。
 *
 * 作者：Sam（@sam）
 */
import { createPublicKey, verify as verifySignature } from 'node:crypto';
import { channelAllowsVersion, type RolloutRule } from './channel.js';
import { UpdaterError } from './updater-error.js';
import { compareRelease, isValidBuild, parseVersion } from './version.js';

export interface UpdateManifest {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly keyId: string;
  readonly channel: 'stable' | 'beta' | 'hotfix';
  readonly platform: string;
  readonly arch: string;
  readonly version: string;
  readonly build: number;
  readonly sha256: string;
  readonly size: number;
  readonly minimumVersion: string;
  readonly rollout: RolloutRule;
  readonly notes: string;
  readonly artifactName: string;
  readonly rollback?: { readonly toVersion: string; readonly sequence: number };
  readonly signature: string;
}

export interface TrustedKey {
  readonly keyId: string;
  readonly publicKeyPem: string;
}

export interface EvaluationContext {
  readonly expectedChannel: UpdateManifest['channel'];
  readonly platform: string;
  readonly arch: string;
  readonly currentVersion: string;
  readonly currentBuild: number;
  readonly lastSequence: number;
  /** 上一次已接受清单的签名指纹；旧状态文件可能没有（undefined） */
  readonly lastSignature?: string;
}

export interface EvaluatedManifest {
  readonly manifest: UpdateManifest;
  readonly direction: 'newer' | 'same' | 'older';
  readonly required: boolean;
  /** 经签名的显式回滚指令，允许降级安装 */
  readonly rollbackDirective: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(source: Record<string, unknown>, key: string, pattern?: RegExp): string {
  const value = source[key];
  if (typeof value !== 'string' || value.length === 0 || (pattern && !pattern.test(value))) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', `清单字段 ${key} 非法`);
  }
  return value;
}

function requireInteger(source: Record<string, unknown>, key: string, min = 0): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', `清单字段 ${key} 非法`);
  }
  return value;
}

/** 解析并做结构校验；任何结构缺陷都按"不可信清单"拒绝 */
export function parseManifest(raw: unknown): UpdateManifest {
  if (!isRecord(raw)) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', '清单不是 JSON 对象');
  }
  if (raw['schemaVersion'] !== 1) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', '清单 schemaVersion 必须为 1');
  }
  const sequence = requireInteger(raw, 'sequence', 1);
  const keyId = requireString(raw, 'keyId', /^[A-Za-z0-9._-]{1,64}$/);
  const channel = requireString(raw, 'channel');
  if (channel !== 'stable' && channel !== 'beta' && channel !== 'hotfix') {
    throw new UpdaterError('ASTER-UPD-CHANNEL-MISMATCH', `清单通道非法：${channel}`);
  }
  const platform = requireString(raw, 'platform');
  const arch = requireString(raw, 'arch');
  const version = requireString(raw, 'version');
  if (parseVersion(version) === null) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', `清单版本号非法：${version}`);
  }
  const build = requireInteger(raw, 'build');
  if (!isValidBuild(build)) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', '清单构建号非法');
  }
  const sha256 = requireString(raw, 'sha256', /^[0-9a-f]{64}$/);
  const size = requireInteger(raw, 'size', 1);
  const minimumVersion = requireString(raw, 'minimumVersion');
  if (parseVersion(minimumVersion) === null) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', 'minimumVersion 非法');
  }
  const notes = typeof raw['notes'] === 'string' ? (raw['notes'] as string).slice(0, 2000) : '';
  const artifactName = requireString(raw, 'artifactName', /^[A-Za-z0-9._-]{1,128}$/);
  const rolloutRaw = raw['rollout'];
  if (!isRecord(rolloutRaw) || typeof rolloutRaw['percent'] !== 'number') {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', '清单 rollout 非法');
  }
  const rollout = rolloutRaw as unknown as RolloutRule;
  if (!Number.isInteger(rollout.percent) || rollout.percent < 0 || rollout.percent > 100) {
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', 'rollout.percent 必须是 0–100 整数');
  }
  let rollback: UpdateManifest['rollback'];
  const rollbackRaw = raw['rollback'];
  if (rollbackRaw !== undefined) {
    if (!isRecord(rollbackRaw)) {
      throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', 'rollback 指令非法');
    }
    rollback = {
      toVersion: requireString(rollbackRaw, 'toVersion'),
      sequence: requireInteger(rollbackRaw, 'sequence', 1),
    };
    if (parseVersion(rollback.toVersion) === null) {
      throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', 'rollback.toVersion 非法');
    }
  }
  const signature = requireString(raw, 'signature', /^[A-Za-z0-9+/=]{20,512}$/);
  const manifest: UpdateManifest = {
    schemaVersion: 1,
    sequence,
    keyId,
    channel,
    platform,
    arch,
    version,
    build,
    sha256,
    size,
    minimumVersion,
    rollout,
    notes,
    artifactName,
    signature,
    ...(rollback === undefined ? {} : { rollback }),
  };
  return manifest;
}

/**
 * 规范化 JSON：对象键按字典序递归排序，数组保序，无任何空白。
 * 这是签名覆盖的唯一序列化实现；不得在别处另写一套。
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const body = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',');
  return `{${body}}`;
}

/** 待签名载荷：去掉 signature 字段，保留其余全部字段 */
export function manifestSigningPayload(manifest: UpdateManifest): string {
  const rest: Record<string, unknown> = { ...manifest };
  delete rest['signature'];
  return canonicalJson(rest);
}

export function findTrustedKey(keys: readonly TrustedKey[], keyId: string): TrustedKey {
  const key = keys.find((candidate) => candidate.keyId === keyId);
  if (key === undefined) {
    throw new UpdaterError('ASTER-UPD-KEY-UNKNOWN', `清单使用了未受信任的密钥：${keyId}`);
  }
  return key;
}

/** Ed25519 验签；任何异常都收敛为 SIGNATURE-INVALID，避免泄露底层细节 */
export function verifyManifestSignature(
  manifest: UpdateManifest,
  keys: readonly TrustedKey[],
): void {
  const key = findTrustedKey(keys, manifest.keyId);
  try {
    const publicKey = createPublicKey(key.publicKeyPem);
    const valid = verifySignature(
      null,
      Buffer.from(manifestSigningPayload(manifest), 'utf8'),
      publicKey,
      Buffer.from(manifest.signature, 'base64'),
    );
    if (!valid) {
      throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', '清单签名校验失败');
    }
  } catch (error) {
    if (error instanceof UpdaterError) {
      throw error;
    }
    throw new UpdaterError('ASTER-UPD-SIGNATURE-INVALID', '清单签名校验失败');
  }
}

/**
 * 校验「旧钥签新钥」的轮换文件。keyring 形如
 * `{ sequence, keyId, publicKeyPem, signature }`，签名载荷为 `{sequence,keyId,publicKeyPem}`。
 * 通过后把新钥加入内存信任环；旧钥必须仍在环内。
 */
export function verifyKeyring(raw: unknown, keys: readonly TrustedKey[]): TrustedKey[] {
  if (!isRecord(raw)) {
    throw new UpdaterError('ASTER-UPD-KEY-UNKNOWN', '密钥轮换文件格式非法');
  }
  const keyId = requireString(raw, 'keyId', /^[A-Za-z0-9._-]{1,64}$/);
  const publicKeyPem = requireString(raw, 'publicKeyPem');
  const signature = requireString(raw, 'signature', /^[A-Za-z0-9+/=]{20,512}$/);
  const sequence = requireInteger(raw, 'sequence', 1);
  // 轮换文件必须由旧钥签名；载荷不含签名自身
  const payload = canonicalJson({ keyId, publicKeyPem, sequence });
  for (const candidate of keys) {
    try {
      const publicKey = createPublicKey(candidate.publicKeyPem);
      if (
        verifySignature(
          null,
          Buffer.from(payload, 'utf8'),
          publicKey,
          Buffer.from(signature, 'base64'),
        )
      ) {
        return [...keys, { keyId, publicKeyPem }];
      }
    } catch {
      // 尝试下一把旧钥；全部失败后统一报错
    }
  }
  throw new UpdaterError('ASTER-UPD-KEY-UNKNOWN', '密钥轮换文件未通过旧钥验签');
}

/**
 * 完整评估：验签 → 防重放 → 通道/平台 → 版本方向 → 强制更新。
 * 任何一步失败都抛出 UpdaterError，调用方不得落盘（"不得有任何写入"）。
 */
export function evaluateManifest(
  raw: unknown,
  keys: readonly TrustedKey[],
  context: EvaluationContext,
): EvaluatedManifest {
  const manifest = parseManifest(raw);
  verifyManifestSignature(manifest, keys);

  if (manifest.sequence < context.lastSequence) {
    throw new UpdaterError(
      'ASTER-UPD-MANIFEST-STALE',
      `清单序号 ${manifest.sequence} 小于已见 ${context.lastSequence}，拒绝重放`,
    );
  }
  // 同序号只放行“同一份已接受清单”的复查：
  // - 已记录指纹且不一致 → 发布方复用旧序号的重放/回滚，拒绝；
  // - 旧状态没有指纹 → 签名已验证，同序号不会带来旧版本，放行一次并在调用方补写指纹。
  if (
    manifest.sequence === context.lastSequence &&
    context.lastSignature !== undefined &&
    context.lastSignature !== manifest.signature
  ) {
    throw new UpdaterError(
      'ASTER-UPD-MANIFEST-STALE',
      `清单序号 ${manifest.sequence} 与已见相同但签名不同，拒绝重放`,
    );
  }
  if (manifest.channel !== context.expectedChannel) {
    throw new UpdaterError(
      'ASTER-UPD-CHANNEL-MISMATCH',
      `清单通道 ${manifest.channel} 与当前 ${context.expectedChannel} 不一致`,
    );
  }
  if (!channelAllowsVersion(manifest.channel, manifest.version)) {
    throw new UpdaterError(
      'ASTER-UPD-CHANNEL-MISMATCH',
      `通道 ${manifest.channel} 不允许预发布版本 ${manifest.version}`,
    );
  }
  if (manifest.platform !== context.platform || manifest.arch !== context.arch) {
    throw new UpdaterError(
      'ASTER-UPD-CHANNEL-MISMATCH',
      `清单平台 ${manifest.platform}/${manifest.arch} 与当前 ${context.platform}/${context.arch} 不一致`,
    );
  }

  const direction = compareRelease(
    { version: context.currentVersion, build: context.currentBuild },
    { version: manifest.version, build: manifest.build },
  );
  let rollbackDirective = false;
  if (direction === 'older') {
    // 唯一例外：显式签名回滚指令，且指令序号必须新于已见序号
    const rollback = manifest.rollback;
    const valid =
      rollback !== undefined &&
      rollback.toVersion === manifest.version &&
      rollback.sequence > context.lastSequence;
    if (!valid) {
      throw new UpdaterError(
        'ASTER-UPD-DOWNGRADE-BLOCKED',
        `拒绝降级：当前 ${context.currentVersion}，清单 ${manifest.version}`,
      );
    }
    rollbackDirective = true;
  }

  const required =
    compareRelease(
      { version: context.currentVersion, build: context.currentBuild },
      { version: manifest.minimumVersion, build: 0 },
    ) === 'newer';

  return { manifest, direction, required, rollbackDirective };
}
