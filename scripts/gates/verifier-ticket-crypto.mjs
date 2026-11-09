/** ADR-032 / M0-T13：仅公开密码学原语，不签名、不访问私钥。作者：Sam（@sam） */
import { createHash, createPublicKey, verify } from 'node:crypto';

export function decodeSignature(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === 64 && bytes.toString('base64') === value ? bytes : null;
}

function publicKey(pem) {
  if (typeof pem !== 'string' || !pem.startsWith('-----BEGIN PUBLIC KEY-----\n')) return null;
  try {
    const key = createPublicKey(pem);
    const canonical = key.export({ type: 'spki', format: 'pem' });
    return key.asymmetricKeyType === 'ed25519' && canonical === pem ? key : null;
  } catch {
    return null;
  }
}

export function keyIdFor(pem) {
  const key = publicKey(pem);
  if (key === null) return null;
  const digest = createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  return `ed25519-${digest.slice(0, 16)}`;
}

/** 原生Ed25519验签失败即拒绝；只接收规范公钥、严格签名编码和Buffer消息。 */
export function verifyEd25519(pem, data, signature) {
  const key = publicKey(pem);
  const bytes = decodeSignature(signature);
  if (key === null || bytes === null || !Buffer.isBuffer(data)) return false;
  try {
    return verify(null, data, key, bytes);
  } catch {
    return false;
  }
}
