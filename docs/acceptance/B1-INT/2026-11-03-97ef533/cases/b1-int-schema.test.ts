/**
 * B1-INT 验收自建用例：三条通道 schema 对抗（fs.save / model.chat / app.getVersion 基线）。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { appGetVersion, fsSave, modelChat } from '@aster/contracts';

const TRACE = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const WORKSPACE_ID = '0123456789abcdef0123456789abcdef';

function bad(fn: () => unknown): boolean {
  const result = fn() as { success: boolean };
  return result.success === false;
}

describe('fs.save schema', () => {
  const valid = { traceId: TRACE, workspaceId: WORKSPACE_ID, path: 'src/a.ts', content: 'x' };

  it('合法请求通过', () => {
    expect(fsSave.request.safeParse(valid).success).toBe(true);
  });

  it('缺字段 / 类型越界 / 路径越界均拒绝', () => {
    expect(bad(() => fsSave.request.safeParse({ ...valid, workspaceId: undefined }))).toBe(true);
    expect(bad(() => fsSave.request.safeParse({ ...valid, workspaceId: 123 }))).toBe(true);
    expect(bad(() => fsSave.request.safeParse({ ...valid, path: '../escape.ts' }))).toBe(true);
    expect(bad(() => fsSave.request.safeParse({ ...valid, path: 'a/b/../c.ts' }))).toBe(true);
    expect(bad(() => fsSave.request.safeParse({ ...valid, expectedSha256: 'XYZ' }))).toBe(true);
    expect(bad(() => fsSave.request.safeParse({ ...valid, content: 42 }))).toBe(true);
  });

  it('多余字段被剥离而非进入处理器（记录实际行为）', () => {
    const parsed = fsSave.request.safeParse({ ...valid, extra: 'unknown' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(Object.keys(parsed.data)).not.toContain('extra');
    }
  });
});

describe('model.chat schema', () => {
  const valid = {
    traceId: TRACE,
    request: {
      requestId: 'r1',
      endpointId: 'ep1',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      maxOutputTokens: 16,
      stream: false,
      metadata: { traceId: TRACE, sessionId: 's1', purpose: 'agent' },
    },
  };

  it('合法请求通过', () => {
    expect(modelChat.request.safeParse(valid).success).toBe(true);
  });

  it('越界温度 / 非法角色 / 缺 request 均拒绝', () => {
    const base = JSON.parse(JSON.stringify(valid)) as typeof valid;
    expect(modelChat.request.safeParse({ ...valid, request: undefined }).success).toBe(false);
    expect(
      modelChat.request.safeParse({
        ...valid,
        request: { ...base.request, temperature: 3 },
      }).success,
    ).toBe(false);
    expect(
      modelChat.request.safeParse({
        ...valid,
        request: { ...base.request, messages: [{ role: 'bot', content: [] }] },
      }).success,
    ).toBe(false);
    expect(
      modelChat.request.safeParse({
        ...valid,
        request: { ...base.request, maxOutputTokens: 0 },
      }).success,
    ).toBe(false);
  });
});

describe('app.getVersion 基线 schema', () => {
    it('traceId 缺失或格式错拒绝', () => {
      expect(appGetVersion.request.safeParse({}).success).toBe(false);
      expect(appGetVersion.request.safeParse({ traceId: 'short' }).success).toBe(false);
      expect(appGetVersion.request.safeParse({ traceId: TRACE }).success).toBe(true);
    });
});
