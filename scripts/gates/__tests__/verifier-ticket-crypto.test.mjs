/** M0-T13：公开Ed25519向量的直接正负测试。作者：Sam（@sam） */
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import test from 'node:test';
import { decodeSignature, keyIdFor, verifyEd25519 } from '../verifier-ticket-crypto.mjs';

// RFC8032 §7.1 TEST1/2，只包含公开公钥、消息与签名；无私钥、运行时签署或信任根。
// https://www.rfc-editor.org/rfc/rfc8032#section-7.1
const PUBLIC = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const OTHER = '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c';
const signature = (hex) => Buffer.from(hex, 'hex').toString('base64');
const EMPTY_SIGNATURE = signature(
  'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155' +
    '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
);
const BYTE_SIGNATURE = signature(
  '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da' +
    '085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
);
const pem = (hex, curve = 'Ed25519') =>
  createPublicKey({
    key: { kty: 'OKP', crv: curve, x: Buffer.from(hex, 'hex').toString('base64url') },
    format: 'jwk',
  }).export({ type: 'spki', format: 'pem' });

test('两份公开真实签名接受，换消息/公钥/签名字节均拒绝', () => {
  const key = pem(PUBLIC);
  assert.equal(verifyEd25519(key, Buffer.alloc(0), EMPTY_SIGNATURE), true);
  assert.equal(verifyEd25519(pem(OTHER), Buffer.from('72', 'hex'), BYTE_SIGNATURE), true);
  assert.equal(verifyEd25519(key, Buffer.from('changed'), EMPTY_SIGNATURE), false);
  assert.equal(verifyEd25519(pem(OTHER), Buffer.alloc(0), EMPTY_SIGNATURE), false);
  const changed = Buffer.from(EMPTY_SIGNATURE, 'base64');
  changed[0] ^= 1;
  assert.equal(verifyEd25519(key, Buffer.alloc(0), changed.toString('base64')), false);
  for (const message of ['', null, new Uint8Array()]) {
    assert.equal(verifyEd25519(key, message, EMPTY_SIGNATURE), false);
  }
});

test('签名必须是规范Base64且恰好64字节，不能靠宽松解码补齐', () => {
  assert.deepEqual(decodeSignature(EMPTY_SIGNATURE), Buffer.from(EMPTY_SIGNATURE, 'base64'));
  const invalid = [
    null,
    1,
    {},
    `${EMPTY_SIGNATURE}\n`,
    ` ${EMPTY_SIGNATURE}`,
    EMPTY_SIGNATURE.replace(/=+$/, ''),
    'A'.repeat(88),
    Buffer.alloc(63).toString('base64'),
    Buffer.alloc(65).toString('base64'),
  ];
  for (const value of invalid) {
    assert.equal(decodeSignature(value), null);
    assert.equal(verifyEd25519(pem(PUBLIC), Buffer.alloc(0), value), false);
  }
});

test('公钥必须是规范Ed25519 SPKI，固定摘要与错误算法/编码有独立预期', () => {
  const key = pem(PUBLIC);
  assert.equal(keyIdFor(key), 'ed25519-06e3fd8fda29bb60');
  assert.notEqual(keyIdFor(pem(OTHER)), keyIdFor(key));
  const invalid = [
    null,
    {},
    'invalid',
    '-----BEGIN PUBLIC KEY-----\ninvalid\n-----END PUBLIC KEY-----\n',
    key.trimEnd(),
    `${key}\n`,
    key.replaceAll('\n', '\r\n'),
    pem('01'.repeat(32), 'X25519'),
  ];
  for (const value of invalid) {
    assert.equal(keyIdFor(value), null);
    assert.equal(verifyEd25519(value, Buffer.alloc(0), EMPTY_SIGNATURE), false);
  }
});
