/**
 * B1-INT 验收自建用例：preload 的 traceId 生成约束对抗。
 * 渲染进程若在运行时传入 traceId，观察是否会被 preload 覆盖/透传。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { fsSave } from '@aster/contracts';
import { createPreloadApi } from '../../apps/desktop/src/preload/api.js';

describe('preload traceId 约束', () => {
  it('渲染进程伪造 traceId 不得覆盖 preload 生成值', async () => {
    const seen: Array<{ channel: string; request: unknown }> = [];
    const api = createPreloadApi(async (channel, request) => {
      seen.push({ channel, request });
      return { ok: true, value: { path: 'a.ts', sha256: 'a'.repeat(64), sizeBytes: 1, created: false } };
    });
    // 模拟渲染进程绕过类型、额外传入 traceId
    await api.fs.save({
      workspaceId: '0123456789abcdef0123456789abcdef',
      path: 'a.ts',
      content: 'x',
      traceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    } as never);
    const sent = seen[0]?.request as { traceId: string };
    expect(sent.traceId).not.toBe('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(sent.traceId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(fsSave.name).toBe(seen[0]?.channel);
  });
});
