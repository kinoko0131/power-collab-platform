/** ADR-032：验收票据校验原语；不签名、不读私钥。作者：Sam（@sam） */
import { createHash, createPublicKey, verify } from 'node:crypto';

const HEX_64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const VERIFIER = /^verifier:[a-zA-Z0-9/_-]{1,128}$/;
const CHECKS = Object.freeze({
  schemaVersion: (v) => v === 1,
  id: (v) => typeof v === 'string' && ID.test(v),
  ticketUrl: validUrl,
  signedBy: (v) => typeof v === 'string' && VERIFIER.test(v),
  signedAt: validUtc,
  keyId: (v) => typeof v === 'string' && /^ed25519-[0-9a-f]{16}$/.test(v),
  artifactSha256: (v) => typeof v === 'string' && HEX_64.test(v),
  reviewedCommit: (v) => typeof v === 'string' && COMMIT.test(v),
  taskId: (v) => typeof v === 'string' && /^M\d+-T\d{2}$/.test(v),
  nonce: (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v),
});

function record(value) {
  return (
    value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
  );
}

/** 严格边界只允许可枚举数据属性，避免规范化丢弃隐藏字段或触发 getter。 */
function plainFields(value, allowed) {
  return (
    record(value) &&
    Reflect.ownKeys(value).every((name) => {
      const field = Object.getOwnPropertyDescriptor(value, name);
      return (
        typeof name === 'string' &&
        allowed.includes(name) &&
        field.enumerable &&
        Object.hasOwn(field, 'value')
      );
    })
  );
}

function validUrl(value) {
  try {
    const url = new URL(value);
    return typeof value === 'string' && url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function validUtc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
    return false;
  const time = Date.parse(value);
  const normalized = value.includes('.') ? value : value.replace('Z', '.000Z');
  return Number.isFinite(time) && new Date(time).toISOString() === normalized;
}

/** 未知字段必须拒绝；遍历固定校验表，不能从输入键索引普通对象的原型。 */
export function ticketProblems(ticket, requireSignature = true) {
  if (!record(ticket)) return ['ticket_not_plain_object'];
  const allowed = [...Object.keys(CHECKS), ...(requireSignature ? ['signature'] : [])];
  if (!plainFields(ticket, allowed)) return ['unknown_field'];
  const problems = [];
  for (const [key, check] of Object.entries(CHECKS)) {
    if (!Object.hasOwn(ticket, key) || !check(ticket[key])) problems.push(`invalid_${key}`);
  }
  // 签名也必须由票据自身提供；原型上的值不能替缺失字段完成授权。
  if (
    requireSignature &&
    (!Object.hasOwn(ticket, 'signature') || decodeSignature(ticket.signature) === null)
  )
    problems.push('invalid_signature');
  return problems;
}

export function canonicalTicket(ticket) {
  if (!record(ticket) || ticketProblems(ticket, Object.hasOwn(ticket, 'signature')).length > 0)
    return null;
  const payload = Object.fromEntries(Object.entries(ticket).filter(([key]) => key !== 'signature'));
  if (ticketProblems(payload, false).length > 0) return null;
  return Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(payload).sort())), 'utf8');
}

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

export function trustedKeyProblems(key) {
  if (!record(key)) return ['key_not_plain_object'];
  const keys = ['algorithm', 'keyId', 'verifierId', 'publicKeyPem'];
  if (!plainFields(key, keys) || Reflect.ownKeys(key).length !== keys.length)
    return ['invalid_key_fields'];
  if (
    key.algorithm !== 'ed25519' ||
    typeof key.verifierId !== 'string' ||
    !VERIFIER.test(key.verifierId)
  )
    return ['invalid_key_identity'];
  return keyIdFor(key.publicKeyPem) === key.keyId && key.keyId !== null
    ? []
    : ['invalid_public_key'];
}

/** 消费集合必须由历史校验器现场计算；空或缺失的上下文不能成为默认放行。 */
export function contextProblems(ticket, key, context) {
  const problems = [...ticketProblems(ticket), ...trustedKeyProblems(key)];
  if (problems.length > 0) return problems;
  const fields = [
    'taskId',
    'reviewedCommit',
    'artifactSha256',
    'verifierId',
    'implementerId',
    'consumedNonces',
  ];
  if (
    !plainFields(context, fields) ||
    Reflect.ownKeys(context).length !== fields.length ||
    !(context.consumedNonces instanceof Set)
  )
    return ['invalid_context'];
  for (const field of ['taskId', 'reviewedCommit', 'artifactSha256']) {
    if (context[field] !== ticket[field]) problems.push(`mismatch_${field}`);
  }
  if (ticket.signedBy !== key.verifierId || ticket.keyId !== key.keyId)
    problems.push('signer_mismatch');
  if (context.verifierId !== key.verifierId) problems.push('untrusted_identity');
  const actor = (id) => {
    const value = typeof id === 'string' ? id.replace(/^(verifier|impl):/, '') : '';
    return /^[a-zA-Z0-9/_-]{1,128}$/.test(value) ? value : null;
  };
  if (
    actor(context.implementerId) === null ||
    actor(context.implementerId) === actor(ticket.signedBy)
  )
    problems.push('not_independent');
  if (context.consumedNonces.has(ticket.nonce)) problems.push('nonce_consumed');
  return problems;
}

/** RFC8032/Node 原生 Ed25519 验签；任何解析异常均拒绝，不外传输入。 */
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

export function verifyTicket(ticket, key, context) {
  const problems = contextProblems(ticket, key, context);
  if (problems.length > 0) return { ok: false, problems };
  return verifyEd25519(key.publicKeyPem, canonicalTicket(ticket), ticket.signature)
    ? { ok: true, problems: [] }
    : { ok: false, problems: ['signature_rejected'] };
}
