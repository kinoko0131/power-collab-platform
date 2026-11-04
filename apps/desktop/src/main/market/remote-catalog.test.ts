/**
 * 远端市场目录响应校验用例（安全审查 H-4）。
 *
 * 反例集合刻意覆盖「被攻陷的市场端点能写出的任意 JSON」：缺字段、类型错、
 * 宿主天花板之外的 bytes 声明、未知额外字段、超大条目数——全部必须整份拒绝，
 * 而不是宽松地「能取多少取多少」。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isAppError } from '@aster/contracts';
import { MARKET_ARTIFACT_MAX_BYTES, parseMarketCatalogBody } from './remote-catalog.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

function validItem(overrides?: Record<string, unknown>) {
  return {
    id: 'pc.plugin.hello',
    name: '示例插件',
    version: '1.0.0',
    summary: '一句话用途',
    ...overrides,
  };
}

function parse(body: unknown) {
  return parseMarketCatalogBody(body, 'plugin', TRACE_ID);
}

/** 断言「这次响应必须被整份拒绝」，并确认落点是市场安装错误码而不是随便一个异常 */
function expectReject(body: unknown): void {
  try {
    parse(body);
  } catch (error: unknown) {
    expect(isAppError(error)).toBe(true);
    if (!isAppError(error)) return;
    expect(error.code).toBe('ASTER-MKT-INSTALL-FAILED');
    return;
  }
  throw new Error(`恶意响应未被拒绝：${JSON.stringify(body)}`);
}

describe('parseMarketCatalogBody 通过路径', () => {
  it('身份网关当前形态（带 kind/total/entitlements/requester 与 updatedAt）被接受', () => {
    const items = parse({
      kind: 'plugin',
      total: 1,
      entitlements: ['lic-pro'],
      requester: 'u-1',
      items: [
        {
          ...validItem(),
          kind: 'plugin',
          requiredLicense: null,
          updatedAt: '2026-11-04T10:00:00.000Z',
          artifact: {
            url: '/packages/pkg.astpack',
            sha256: 'a'.repeat(64),
            bytes: MARKET_ARTIFACT_MAX_BYTES,
          },
        },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.artifact?.bytes).toBe(MARKET_ARTIFACT_MAX_BYTES);
  });

  it('省略 kind 的旧网关按调用端点补齐', () => {
    expect(parse({ items: [validItem()] })[0]?.kind).toBe('plugin');
  });
});

describe('parseMarketCatalogBody 拒绝路径', () => {
  it('信封缺 items / items 不是数组 / 信封为 null 全部拒绝', () => {
    for (const body of [{}, { items: null }, { items: 'x' }, null, [], 'x']) {
      expectReject(body);
    }
  });

  it('条目缺必填字段与类型错误一律拒绝', () => {
    for (const body of [
      { items: [{ name: 'x', version: '1.0.0', summary: '' }] },
      { items: [{ ...validItem(), version: 1 }] },
      { items: [{ ...validItem(), name: null }] },
      { items: [{ ...validItem(), summary: 42 }] },
      // id 形态异常（空串、路径穿越）不是合法包 id
      { items: [{ ...validItem(), id: '' }] },
      { items: [{ ...validItem(), id: '../../etc/passwd' }] },
    ]) {
      expectReject(body);
    }
  });

  it('恶意 bytes 声明（1e15 / 超天花板 / 负数 / 小数 / 字符串）被拒在目录层，进不了下载链路', () => {
    for (const bytes of [1e15, MARKET_ARTIFACT_MAX_BYTES + 1, -1, 1.5, '1024']) {
      expectReject({
        items: [{ ...validItem(), artifact: { url: '/p', sha256: 'b'.repeat(64), bytes } }],
      });
    }
  });

  it('sha256 非 64 位十六进制即拒绝', () => {
    expectReject({
      items: [{ ...validItem(), artifact: { url: '/p', sha256: 'not-a-digest' } }],
    });
  });

  it('条目与信封的未知额外字段都拒绝（不允许静默透传新字段）', () => {
    expectReject({ items: [{ ...validItem(), evilField: 'x' }] });
    expectReject({ items: [], unexpected: { a: 1 } });
    expectReject({
      items: [{ ...validItem(), artifact: { url: '/p', sha256: 'c'.repeat(64), extra: 1 } }],
    });
  });

  it('条目数超过上限即拒绝，避免放大响应打满内存', () => {
    const many = Array.from({ length: 501 }, (_unused, index) => validItem({ id: `p${index}` }));
    expectReject({ items: many });
  });

  it('拒绝时错误细节只含字段路径，不含远端内容', () => {
    try {
      parse({ items: [{ id: 'p', name: '敏感原文', version: '1.0.0', summary: '', bad: 1 }] });
      expect.unreachable();
    } catch (error: unknown) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) return;
      expect(JSON.stringify(error.details ?? {})).not.toContain('敏感原文');
      expect(error.details?.['stage']).toBe('catalog');
    }
  });
});
