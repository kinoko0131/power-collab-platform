/**
 * 签名载荷规范化的唯一实现。
 *
 * 打包器（scripts/market-content/pack.mjs）与扩展宿主（signature.ts）都必须调用本模块，
 * 禁止各自复写：两份实现一旦漂移（例如末尾多一个换行），打包能自验通过、安装却必然失败。
 * 口径见 spec/24 §2.5.2、spec/23 §6.2：键字典序、无空白、缺省键省略、末尾无换行。
 *
 * 作者：Sam（@sam）
 */

/**
 * 规范化 JSON：键按字典序递归排序、无空白、数组保序，`undefined` 键省略。
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const record = value;
  const keys = Object.keys(record).sort();
  const body = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',');
  return `{${body}}`;
}

/**
 * 签名载荷：六字段固定集合，缺省键省略（不写空串/null），末尾不追加换行。
 * @param {{ schemaVersion: number; algorithm: 'ed25519'; keyId: string; digest: string; manifestHash?: string; signedAt?: string }} payload
 * @returns {string}
 */
export function buildSignaturePayload(payload) {
  return canonicalJson({
    schemaVersion: payload.schemaVersion,
    algorithm: payload.algorithm,
    keyId: payload.keyId,
    digest: payload.digest,
    ...(payload.manifestHash === undefined ? {} : { manifestHash: payload.manifestHash }),
    ...(payload.signedAt === undefined ? {} : { signedAt: payload.signedAt }),
  });
}
