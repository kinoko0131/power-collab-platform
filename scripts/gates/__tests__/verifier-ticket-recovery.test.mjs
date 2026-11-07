/** ADR-032：治理恢复反例。作者：Sam（@sam） */
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  canonicalTicket,
  contextProblems,
  decodeSignature,
  keyIdFor,
  ticketProblems,
  trustedKeyProblems,
  verifyEd25519,
  verifyTicket,
} from '../verifier-ticket-policy.mjs';

const SOURCE = fileURLToPath(new URL('../tests-lock.mjs', import.meta.url));
// RFC8032 §7.1 的公开公钥/签名向量，无私钥或生成密钥操作。
const PUBLIC = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const OTHER = '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c';
const SIGNATURE = Buffer.from(
  'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155' +
    '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  'hex',
).toString('base64');
// RFC8032 §7.1 TEST 1 的公开测试材料签署下方合成载荷；只保存公开签名，无私钥。
// https://www.rfc-editor.org/rfc/rfc8032#section-7.1；该测试身份不进入真实信任根。
const TICKET_SIGNATURE =
  '9R+jgMRLVpiG0ToFfvb6t949s/k4RnCE+laJFYxlSoAcnbqQmVwj7mKdTm3Ag6u5wqqR3whV9jH3iQLN+0H3Dg==';
const pem = (hex) =>
  createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(hex, 'hex').toString('base64url') },
    format: 'jwk',
  }).export({ type: 'spki', format: 'pem' });
const KEY = {
  algorithm: 'ed25519',
  keyId: keyIdFor(pem(PUBLIC)),
  verifierId: 'verifier:/root/qa',
  publicKeyPem: pem(PUBLIC),
};
const ticket = () => ({
  schemaVersion: 1,
  id: 'GR-01',
  ticketUrl: 'https://example.test/review',
  signedBy: KEY.verifierId,
  signedAt: '2026-11-06T08:00:00Z',
  keyId: KEY.keyId,
  artifactSha256: 'a'.repeat(64),
  reviewedCommit: 'b'.repeat(40),
  taskId: 'M0-T04',
  nonce: 'c'.repeat(32),
  signature: SIGNATURE,
});
const context = () => ({
  taskId: 'M0-T04',
  reviewedCommit: 'b'.repeat(40),
  artifactSha256: 'a'.repeat(64),
  verifierId: KEY.verifierId,
  implementerId: '/root/integration',
  consumedNonces: new Set(),
});

test('公开Ed25519向量可验证，换消息、公钥、签名或编码必须拒绝', () => {
  assert.equal(verifyEd25519(KEY.publicKeyPem, Buffer.alloc(0), SIGNATURE), true);
  assert.equal(verifyEd25519(KEY.publicKeyPem, Buffer.from('changed'), SIGNATURE), false);
  assert.equal(verifyEd25519(pem(OTHER), Buffer.alloc(0), SIGNATURE), false);
  assert.equal(verifyEd25519(KEY.publicKeyPem, Buffer.alloc(0), 'A'.repeat(88)), false);
  assert.equal(decodeSignature(`${SIGNATURE}\n`), null);
  assert.equal(verifyEd25519('invalid', Buffer.alloc(0), SIGNATURE), false);
});

test('规范载荷顺序稳定，但缺字段和非法日期/身份/路径拒绝', () => {
  const value = ticket();
  assert.deepEqual(ticketProblems(value), []);
  assert.deepEqual(
    canonicalTicket(value),
    canonicalTicket(Object.fromEntries(Object.entries(value).reverse())),
  );
  for (const [field, bad] of [
    ['id', '../escape'],
    ['signedBy', 'Sam'],
    ['signedAt', '2026-02-30T00:00:00Z'],
    ['nonce', 'x'],
  ]) {
    assert.ok(ticketProblems({ ...value, [field]: bad }).includes(`invalid_${field}`));
  }
  assert.deepEqual(ticketProblems({ ...value, signedAt: '2026-11-06T08:00:00.123Z' }), []);
  delete value.taskId;
  assert.equal(canonicalTicket(value), null);
});

test('原型同名与未知字段不进入校验表查找，不抛异常', () => {
  for (const field of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const value = Object.defineProperty(ticket(), field, { value: 'body', enumerable: true });
    assert.ok(ticketProblems(value).includes('unknown_field'));
    assert.equal(canonicalTicket(value), null);
  }
  assert.deepEqual(ticketProblems([]), ['ticket_not_plain_object']);
  assert.deepEqual(trustedKeyProblems(Object.create(KEY)), ['key_not_plain_object']);
});

test('签署身份、task/base/asset上下文及nonce消费必须逐项匹配', () => {
  const value = ticket();
  assert.deepEqual(contextProblems(value, KEY, context()), []);
  for (const field of ['taskId', 'reviewedCommit', 'artifactSha256']) {
    assert.ok(
      contextProblems(value, KEY, { ...context(), [field]: 'wrong' }).includes(`mismatch_${field}`),
    );
  }
  assert.ok(
    contextProblems(value, KEY, { ...context(), verifierId: 'verifier:/root/other' }).includes(
      'untrusted_identity',
    ),
  );
  assert.ok(
    contextProblems(value, KEY, { ...context(), implementerId: '/root/qa' }).includes(
      'not_independent',
    ),
  );
  assert.ok(
    contextProblems(value, KEY, { ...context(), implementerId: '' }).includes('not_independent'),
  );
  for (const id of ['impl:', 'verifier:', ' ', null]) {
    assert.ok(
      contextProblems(value, KEY, { ...context(), implementerId: id }).includes('not_independent'),
    );
  }
  assert.ok(
    contextProblems(value, KEY, { ...context(), consumedNonces: new Set([value.nonce]) }).includes(
      'nonce_consumed',
    ),
  );
  assert.deepEqual(contextProblems(value, KEY, {}), ['invalid_context']);
  assert.ok(
    contextProblems({ ...value, signedBy: 'verifier:/root/other' }, KEY, context()).includes(
      'signer_mismatch',
    ),
  );
});

test('有合法外形不能伪造票据签名，公钥摘要和算法不符也拒绝', () => {
  assert.deepEqual(trustedKeyProblems(KEY), []);
  assert.ok(trustedKeyProblems({ ...KEY, keyId: 'ed25519-0000000000000000' }).length > 0);
  assert.ok(trustedKeyProblems({ ...KEY, algorithm: 'rsa' }).length > 0);
  assert.ok(trustedKeyProblems({ ...KEY, verifierId: null }).length > 0);
  // 该签名仅覆盖RFC的空消息，不能被挪来授权另一份规范票据。
  assert.deepEqual(verifyTicket(ticket(), KEY, context()), {
    ok: false,
    problems: ['signature_rejected'],
  });
});

test('完整规范票据必须接受真实有效测试签名，任一已签字段改变必须拒绝', () => {
  const value = { ...ticket(), signature: TICKET_SIGNATURE };
  assert.deepEqual(verifyTicket(value, KEY, context()), { ok: true, problems: [] });
  const changed = {
    schemaVersion: 2,
    id: 'changed',
    ticketUrl: 'https://example.test/changed',
    signedBy: 'verifier:/root/other',
    signedAt: '2026-11-06T08:00:01Z',
    keyId: keyIdFor(pem(OTHER)),
    artifactSha256: 'd'.repeat(64),
    reviewedCommit: 'e'.repeat(40),
    taskId: 'M0-T05',
    nonce: 'f'.repeat(32),
    signature: SIGNATURE,
  };
  for (const [field, replacement] of Object.entries(changed)) {
    const bound = context();
    // 即使调用者把上下文一同换成新值，旧签名也不能授权新载荷。
    if (Object.hasOwn(bound, field)) bound[field] = replacement;
    assert.equal(verifyTicket({ ...value, [field]: replacement }, KEY, bound).ok, false, field);
  }
  assert.equal(
    verifyTicket(value, KEY, { ...context(), reviewedCommit: 'f'.repeat(40) }).ok,
    false,
  );
  assert.equal(
    verifyTicket(value, KEY, { ...context(), consumedNonces: new Set([value.nonce]) }).ok,
    false,
  );
});

test('非枚举、Symbol及访问器不能隐藏在严格票据/公钥/上下文边界内', () => {
  const signed = { ...ticket(), signature: TICKET_SIGNATURE };
  for (const name of [
    'unknown',
    'constructor',
    'toString',
    'hasOwnProperty',
    '__proto__',
    Symbol('hidden'),
  ]) {
    const value = Object.defineProperty({ ...signed }, name, {
      value: 'hidden',
      enumerable: false,
    });
    assert.ok(ticketProblems(value).length > 0);
    assert.equal(canonicalTicket(value), null);
    assert.equal(verifyTicket(value, KEY, context()).ok, false);
    const key = Object.defineProperty({ ...KEY }, name, { value: 'hidden', enumerable: false });
    assert.ok(trustedKeyProblems(key).length > 0);
    const bound = Object.defineProperty(context(), name, { value: 'hidden', enumerable: false });
    assert.equal(verifyTicket(signed, KEY, bound).ok, false);
  }
  const getter = Object.defineProperty({ ...signed }, 'id', {
    get() {
      throw new Error('getter called');
    },
  });
  assert.doesNotThrow(() => ticketProblems(getter));
  assert.equal(canonicalTicket(getter), null);
  const hidden = Object.defineProperty({ ...signed }, 'id', {
    value: signed.id,
    enumerable: false,
  });
  assert.ok(ticketProblems(hidden).length > 0);
});

test('锁必须发现 mjs/cjs 用例、嵌套 support、timing 和夹具', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pc-governance-'));
  const files = [
    'scripts/gates/gate.test.mjs',
    'apps/a/check.test.cjs',
    'packages/a/test/support/helper.ts',
    'apps/a/src/test-support.ts',
    'apps/a/__fixtures__/response.json',
    'apps/a/timing.json',
    'apps/a/vitest.config.ts',
  ];
  try {
    for (const file of ['scripts/gates/tests-lock.mjs', ...files]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), '{}\n');
    }
    copyFileSync(SOURCE, path.join(root, 'scripts/gates/tests-lock.mjs'));
    writeFileSync(path.join(root, 'tests.lock.json'), '{}\n');
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
    assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0);
    const run = spawnSync(process.execPath, ['scripts/gates/tests-lock.mjs', '--verify'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    assert.deepEqual(
      JSON.parse(run.stdout)
        .drift.map((item) => item.path)
        .sort(),
      files.sort(),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('每个必填字段缺失、继承、访问器或隐藏时均拒绝，原型签名不得补位', () => {
  const signed = { ...ticket(), signature: TICKET_SIGNATURE };
  const boundaries = [
    ['ticket', signed, ticketProblems],
    ['key', KEY, trustedKeyProblems],
    ['context', context(), (value) => contextProblems(signed, KEY, value)],
  ];
  for (const [boundary, input, check] of boundaries) {
    for (const name of Object.keys(input)) {
      for (const mode of ['missing', 'inherited', 'accessor', 'non-enumerable']) {
        const value = { ...input };
        const previous = Object.getOwnPropertyDescriptor(Object.prototype, name);
        try {
          if (mode === 'missing' || mode === 'inherited') delete value[name];
          if (mode === 'inherited') {
            Object.defineProperty(Object.prototype, name, {
              value: input[name],
              configurable: true,
            });
          }
          if (mode === 'accessor') {
            Object.defineProperty(value, name, {
              get() {
                throw new Error('getter invoked');
              },
            });
          }
          if (mode === 'non-enumerable') {
            Object.defineProperty(value, name, { value: input[name], enumerable: false });
          }
          assert.notDeepEqual(check(value), [], `${boundary}:${name}:${mode}`);
          if (boundary === 'ticket') {
            assert.equal(verifyTicket(value, KEY, context()).ok, false, `${name}:${mode}`);
          }
        } finally {
          // 污染仅限本同步反例；无论断言是否失败都恢复共享原型，避免影响其他测试。
          if (mode === 'inherited') {
            if (previous) Object.defineProperty(Object.prototype, name, previous);
            else delete Object.prototype[name];
          }
        }
      }
    }
  }
});
