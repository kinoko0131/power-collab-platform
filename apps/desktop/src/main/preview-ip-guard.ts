/**
 * 预览出网的地址段判定（纯函数，无 Electron 依赖）。
 *
 * 为什么要独立成文件并在两处复用：
 * 1. URL 里的字面 IP 与 `session.resolveHost()` 解析后的地址必须共用同一份危险段口径，
 *    否则「只看字符串的白名单」会留下「域名命中清单、解析结果却是元数据段」的缺口（N-2）；
 * 2. IPv6 的压缩写法与 IPv4 映射形式（`::ffff:169.254.169.254`）无法用正则穷举，
 *    必须解析成 8 段再判前缀，否则危险段可以靠写法绕过；
 * 3. `preview-policy.ts` 已接近单文件 400 行上限（AGENTS.md §4.4）。
 *
 * 作者：Sam（@sam）
 */

/**
 * 危险地址类别（口径来自 RFC 6890 特殊用途地址段 + 各云厂商实例元数据地址）。
 * - `metadata`：169.254.0.0/16（链路本地/云元数据）、fe80::/10、AWS IPv6 元数据 fd00:ec2::254
 * - `loopback`：127.0.0.0/8、::1（仅用于「解析后复核」：白名单域名解析到回环是重绑打本地服务）
 * - `unspecified`：0.0.0.0/8、::
 * - `multicast`：224.0.0.0/4、ff00::/8
 * - `broadcast`：255.0.0.0/8（含受限广播 255.255.255.255）
 * - `unparsable`：解析后返回的既非 IPv4 也非 IPv6 的字符串（上游契约漂移，按危险处理）
 */
export type BlockedAddressClass =
  | 'metadata'
  | 'loopback'
  | 'unspecified'
  | 'multicast'
  | 'broadcast'
  | 'unparsable';

/** AWS IPv6 实例元数据地址：169.254.169.254 的 IPv6 等价物，只判 v4 段会漏 */
const AWS_IPV6_METADATA: readonly number[] = [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254];

function normalizedAddress(address: string): string {
  // 传入可能带 IPv6 方括号与 %zone（URL 里 zone 被百分号编码），比对前一律摘掉
  const stripped = address.trim().toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
  return stripped.split('%')[0] ?? '';
}

function parseIpv4Octets(host: string): readonly number[] | null {
  const matched = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (matched === null) return null;
  const octets = matched.slice(1).map(Number);
  // 256 以上的「看起来像 IPv4」不是 IPv4：交给上层按域名处理（不进任何 IP 段判定）
  return octets.some((octet) => octet > 255) ? null : octets;
}

function parseIpv6Groups(host: string): readonly number[] | null {
  let text = host;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  // 末段是 IPv4（IPv4-mapped / IPv4-compatible）：折成两个 16bit 段后按纯 IPv6 解析
  if (tail.includes('.')) {
    const v4 = parseIpv4Octets(tail);
    if (v4 === null) return null;
    const hi = (v4[0] ?? 0) * 256 + (v4[1] ?? 0);
    const lo = (v4[2] ?? 0) * 256 + (v4[3] ?? 0);
    text = `${text.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }
  const compression = text.indexOf('::');
  let head: string[];
  let rest: string[];
  if (compression === -1) {
    head = text.split(':');
    rest = [];
  } else {
    head = text.slice(0, compression).split(':');
    rest = text.slice(compression + 2).split(':');
  }
  if (head.length === 1 && head[0] === '') head = [];
  if (rest.length === 1 && rest[0] === '') rest = [];
  const explicit: number[] = [];
  for (const group of [...head, ...rest]) {
    if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
    explicit.push(Number.parseInt(group, 16));
  }
  const groups = [...explicit];
  if (compression !== -1) {
    const missing = 8 - groups.length;
    if (missing < 0) return null;
    groups.splice(head.length, 0, ...new Array<number>(missing).fill(0));
  }
  return groups.length === 8 ? groups : null;
}

function embeddedIpv4(groups: readonly number[]): readonly number[] | null {
  // IPv4-mapped（::ffff:a.b.c.d）与 IPv4-compatible（::a.b.c.d）都要还原内层 v4 再判段
  const head = groups.slice(0, 5);
  if (!head.every((group) => group === 0)) return null;
  if (groups[5] !== 0 && groups[5] !== 0xffff) return null;
  const hi = groups[6] ?? 0;
  const lo = groups[7] ?? 0;
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function classifyIpv4(octets: readonly number[]): BlockedAddressClass | null {
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  if (a === 169 && b === 254) return 'metadata';
  if (a === 127) return 'loopback';
  if (a === 0) return 'unspecified';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a === 255) return 'broadcast';
  return null;
}

function classifyIpv6(groups: readonly number[]): BlockedAddressClass | null {
  if (groups.every((group) => group === 0)) return 'unspecified';
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return 'loopback';
  const first = groups[0] ?? 0;
  if (first >= 0xfe80 && first <= 0xfebf) return 'metadata'; // fe80::/10 链路本地
  if ((first & 0xff00) === 0xff00) return 'multicast'; // ff00::/8
  if (AWS_IPV6_METADATA.every((group, index) => groups[index] === group)) return 'metadata';
  const mapped = embeddedIpv4(groups);
  return mapped === null ? null : classifyIpv4(mapped);
}

/** 地址字面量的危险类别；域名或安全地址返回 null */
export function classifyAddress(address: string): BlockedAddressClass | null {
  const host = normalizedAddress(address);
  if (host === '') return null;
  const v4 = parseIpv4Octets(host);
  if (v4 !== null) return classifyIpv4(v4);
  const groups = parseIpv6Groups(host);
  return groups === null ? null : classifyIpv6(groups);
}

/** 主机是否为 IP 字面量：字面 IP 没有 DNS 重绑窗口，解析复核对它没有意义 */
export function isAddressLiteral(address: string): boolean {
  const host = normalizedAddress(address);
  if (host === '') return false;
  return parseIpv4Octets(host) !== null || parseIpv6Groups(host) !== null;
}

/**
 * URL 字面 IP 的危险段复核（N-2 的字符串侧）。
 * 刻意不拦 `loopback`：127.0.0.1 是清单化的合法预览入口，由 `preview-policy` 的精确回环条目放行；
 * 其余危险段即使被管理员误写进白名单也必须拒绝，故在主机清单判定之前执行。
 */
export function blockedUrlAddressClass(address: string): BlockedAddressClass | null {
  const kind = classifyAddress(address);
  return kind === null || kind === 'loopback' ? null : kind;
}

/**
 * 解析后地址复核（DNS 重绑形态）：`resolveHost` 返回的每个 endpoint 都要过同一份危险段，
 * 命中即拒绝。这里比 URL 侧更严——白名单域名解析到回环/元数据/组播都视为越权出网。
 */
export function blockedResolvedAddressClass(address: string): BlockedAddressClass | null {
  const host = normalizedAddress(address);
  if (host === '') return 'unspecified';
  // 解析结果必须是地址：拿到无法解析的字符串说明上游契约漂移，一律按危险处理（fail-closed）
  if (!isAddressLiteral(host)) return 'unparsable';
  return classifyAddress(host);
}
