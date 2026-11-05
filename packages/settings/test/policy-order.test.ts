/**
 * 策略严格序：五类比较器的定向与"不可比"边界（spec/12 §7.2「可加严不可放宽」）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { compareStrictness, samePolicyValue } from '../src/policy-order.js';
import type { PolicyComparator } from '../src/policy-order.js';

const CLASSIFICATION: PolicyComparator = {
  kind: 'enum',
  order: ['public', 'internal', 'secret', 'confidential'],
};

describe('compareStrictness', () => {
  it('允许集：企业值是本地值的子集时企业更严格', () => {
    const comparator: PolicyComparator = { kind: 'subset' };
    expect(compareStrictness(comparator, ['a.com'], ['a.com', 'b.com'])).toBe('policy-stricter');
    expect(compareStrictness(comparator, ['a.com', 'b.com'], ['a.com'])).toBe('local-stricter');
    expect(compareStrictness(comparator, ['a.com'], ['a.com'])).toBe('equal');
    expect(compareStrictness(comparator, [], ['a.com'])).toBe('policy-stricter');
  });

  it('允许集：互不包含时判不可比（不能猜谁更严）', () => {
    const comparator: PolicyComparator = { kind: 'subset' };
    expect(compareStrictness(comparator, ['a.com'], ['b.com'])).toBe('incomparable');
  });

  it('禁止集：企业值覆盖更多命令时企业更严格', () => {
    const comparator: PolicyComparator = { kind: 'superset' };
    expect(compareStrictness(comparator, ['rm', 'dd'], ['rm'])).toBe('policy-stricter');
    expect(compareStrictness(comparator, ['rm'], ['rm', 'dd'])).toBe('local-stricter');
    expect(compareStrictness(comparator, ['rm'], ['dd'])).toBe('incomparable');
  });

  it('危险度序：按登记表序位而非字符串字典序', () => {
    // 字典序会让 confidential < secret 成立，被误读成"机密比秘密更宽松"
    expect(compareStrictness(CLASSIFICATION, 'public', 'internal')).toBe('policy-stricter');
    expect(compareStrictness(CLASSIFICATION, 'confidential', 'secret')).toBe('local-stricter');
    expect(compareStrictness(CLASSIFICATION, 'internal', 'internal')).toBe('equal');
  });

  it('危险度序：序位表外的取值判不可比', () => {
    expect(compareStrictness(CLASSIFICATION, 'top-secret', 'internal')).toBe('incomparable');
    expect(compareStrictness(CLASSIFICATION, 42, 'internal')).toBe('incomparable');
  });

  it('数值上界：小的一方更严格；非数值/NaN 判不可比', () => {
    const comparator: PolicyComparator = { kind: 'min' };
    expect(compareStrictness(comparator, 24, 72)).toBe('policy-stricter');
    expect(compareStrictness(comparator, 72, 24)).toBe('local-stricter');
    expect(compareStrictness(comparator, 24, 24)).toBe('equal');
    expect(compareStrictness(comparator, Number.NaN, 24)).toBe('incomparable');
    expect(compareStrictness(comparator, '24', 24)).toBe('incomparable');
  });

  it('布尔开关：保守方向由键自己声明', () => {
    const denyByDefault: PolicyComparator = { kind: 'boolean', strictWhenTrue: false };
    expect(compareStrictness(denyByDefault, false, true)).toBe('policy-stricter');
    expect(compareStrictness(denyByDefault, true, false)).toBe('local-stricter');
    const approvalFirst: PolicyComparator = { kind: 'boolean', strictWhenTrue: true };
    expect(compareStrictness(approvalFirst, true, false)).toBe('policy-stricter');
    expect(compareStrictness(approvalFirst, false, true)).toBe('local-stricter');
    expect(compareStrictness(denyByDefault, true, 'true')).toBe('incomparable');
  });

  it('集合值相等比较忽略顺序与重复项', () => {
    expect(samePolicyValue(['a', 'b'], ['b', 'a', 'b'])).toBe(true);
    expect(samePolicyValue(['a'], 'a')).toBe(false);
    expect(samePolicyValue(3, 3)).toBe(true);
  });
});
