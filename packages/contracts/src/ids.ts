/**
 * ULID 风格标识符（26 位 Crockford Base32）。
 * 跨进程链路必须携带 traceId（spec/11 §5.3），这里提供轻量生成器；
 * 不是密码学随机数，仅用于关联日志，禁止用作令牌或密钥。
 *
 * 作者：Sam（@sam）
 */
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encodeBase32(value: number, length: number): string {
  let remaining = value;
  let output = '';
  for (let index = 0; index < length; index += 1) {
    const digit = remaining % 32;
    output = CROCKFORD_ALPHABET.charAt(digit) + output;
    remaining = Math.floor(remaining / 32);
  }
  return output;
}

/**
 * 生成 26 位 traceId，前 10 位编码毫秒时间戳，后 16 位为随机段。
 * 传入 now/random 便于测试得到稳定结果。
 */
export function createTraceId(
  now: number = Date.now(),
  random: () => number = Math.random,
): string {
  const timePart = encodeBase32(now, 10);
  let randomPart = '';
  while (randomPart.length < 16) {
    const sample = Math.floor(random() * 32);
    randomPart += CROCKFORD_ALPHABET.charAt(sample);
  }
  return timePart + randomPart;
}
