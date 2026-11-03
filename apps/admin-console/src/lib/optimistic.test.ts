/**
 * 乐观更新回滚测试。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { runOptimistic } from './optimistic';

describe('runOptimistic', () => {
  it('提交失败时原子回滚到快照', async () => {
    let value = 'pending';
    const result = await runOptimistic(
      'pending',
      'approved',
      (next) => {
        value = next;
      },
      async () => {
        throw new Error('SERVICE_BUSY');
      },
    );
    expect(value).toBe('pending');
    expect(result.ok).toBe(false);
    expect(result.error?.message).toBe('SERVICE_BUSY');
  });

  it('提交成功时保留乐观值', async () => {
    let value = 'pending';
    const result = await runOptimistic(
      'pending',
      'approved',
      (next) => {
        value = next;
      },
      async () => undefined,
    );
    expect(value).toBe('approved');
    expect(result.ok).toBe(true);
  });
});
