/**
 * 预览危险地址段判定单测（复验 N-2 的地址侧）。
 *
 * 判据：URL 字面 IP 与 `resolveHost` 解析结果必须过同一份危险段；
 * 任何靠 IPv6 写法（压缩式、IPv4 映射式、zone 后缀）绕过段判定的形态都必须被解析掉。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  blockedResolvedAddressClass,
  blockedUrlAddressClass,
  classifyAddress,
  isAddressLiteral,
} from './preview-ip-guard.js';

describe('classifyAddress：IPv4 危险段', () => {
  it.each([
    ['169.254.169.254', 'metadata'],
    ['169.254.1.1', 'metadata'],
    ['127.0.0.1', 'loopback'],
    ['127.9.9.9', 'loopback'],
    ['0.0.0.0', 'unspecified'],
    ['224.0.0.1', 'multicast'],
    ['239.255.255.250', 'multicast'],
    ['255.255.255.255', 'broadcast'],
  ] as const)('%s => %s', (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it.each(['10.0.0.8', '172.16.0.1', '192.168.1.1', '203.0.113.9', '100.64.0.1'])(
    '内网/公网业务地址不误判：%s',
    (address) => {
      expect(classifyAddress(address)).toBeNull();
    },
  );

  it('八位组超过 255 不是 IPv4，交由主机清单判定而不是段判定', () => {
    expect(classifyAddress('169.254.999.1')).toBeNull();
    expect(isAddressLiteral('169.254.999.1')).toBe(false);
  });
});

describe('classifyAddress：IPv6 危险段', () => {
  it.each([
    ['::1', 'loopback'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['::', 'unspecified'],
    ['fe80::1', 'metadata'],
    ['fe80::1%eth0', 'metadata'],
    ['[fe80::42]', 'metadata'],
    ['febf::1', 'metadata'],
    ['fd00:ec2::254', 'metadata'],
    ['ff02::1', 'multicast'],
    ['::ffff:169.254.169.254', 'metadata'],
    ['::ffff:127.0.0.1', 'loopback'],
  ] as const)('%s => %s', (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it.each(['2001:db8::1', 'fd00::1234', 'fec0::1', '::ffff:10.0.0.8'])(
    '站点本地/ULA/公网 IPv6 不误判：%s',
    (address) => {
      expect(classifyAddress(address)).toBeNull();
    },
  );

  it('非法 IPv6 写法不猜段，返回 null 由上层按主机名处理', () => {
    expect(classifyAddress('fe80:::1')).toBeNull();
    expect(classifyAddress('1:2:3:4:5:6:7:8:9')).toBeNull();
    expect(classifyAddress('g::1')).toBeNull();
  });
});

describe('URL 侧与解析侧的口径差', () => {
  it('URL 字面量上的回环不拒绝（127.0.0.1 是清单化合法入口），其余危险段拒绝', () => {
    expect(blockedUrlAddressClass('127.0.0.1')).toBeNull();
    expect(blockedUrlAddressClass('169.254.169.254')).toBe('metadata');
    expect(blockedUrlAddressClass('[fe80::1]')).toBe('metadata');
    expect(blockedUrlAddressClass('0.0.0.0')).toBe('unspecified');
    expect(blockedUrlAddressClass('intranet.example.com')).toBeNull();
  });

  it('解析后的地址一律复核：域名/不可解析字符串按 fail-closed 拒绝', () => {
    expect(blockedResolvedAddressClass('127.0.0.1')).toBe('loopback');
    expect(blockedResolvedAddressClass('169.254.169.254')).toBe('metadata');
    expect(blockedResolvedAddressClass('10.0.0.8')).toBeNull();
    expect(blockedResolvedAddressClass('')).toBe('unspecified');
    expect(blockedResolvedAddressClass('not-an-address')).toBe('unparsable');
  });
});

describe('isAddressLiteral', () => {
  it('区分字面 IP 与域名：字面 IP 无 DNS 重绑窗口', () => {
    expect(isAddressLiteral('10.0.0.8')).toBe(true);
    expect(isAddressLiteral('[::1]')).toBe(true);
    expect(isAddressLiteral('intranet.example.com')).toBe(false);
    expect(isAddressLiteral('')).toBe(false);
  });
});
