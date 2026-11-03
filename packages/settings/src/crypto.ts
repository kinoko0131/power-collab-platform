/**
 * 降级存储加密（无系统钥匙串时使用）。
 *
 * 方案：AES-256-GCM，密钥由设备秘密经 scrypt 派生（每设备不同盐）。
 * 文件内容仍含 `mode=encrypted-file` 与 `degraded=true` 标记，
 * 让 UI 与诊断包能够明确标注"当前不是系统钥匙串"。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

export interface EncryptedEnvelope {
  v: 1;
  mode: 'encrypted-file';
  degraded: true;
  iv: string;
  tag: string;
  data: string;
}

const SALT = 'aster.settings.v1';

export function deriveSettingsKey(deviceSecret: string): Buffer {
  if (deviceSecret.length < 16) {
    throw new Error('设备秘密长度不足，无法派生设置加密密钥');
  }
  return scryptSync(deviceSecret, SALT, 32);
}

export function encryptSecret(plain: string, key: Buffer): EncryptedEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    v: 1,
    mode: 'encrypted-file',
    degraded: true,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

export function decryptSecret(envelope: EncryptedEnvelope, key: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(envelope.data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
