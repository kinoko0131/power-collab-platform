/**
 * 验收（金标准）：@文件引用在主进程展开为正文，并进入真实出网请求体。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VirtualClock,
  createTimedTransport,
  type ProviderRequest,
  type Transport,
} from '@aster/model-provider';
import { openWorkspace, type WorkspaceRoot } from '@aster/workspace-fs';
import { expandFileRefs } from './file-ref-expander.js';
import { createModelHost, type ModelSettingsPort } from './model-host.js';

const TRACE = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-test-0123456789abcdef';
const SSE = [
  'data: {"choices":[{"index":0,"delta":{"content":"已读"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n',
  'data: [DONE]\n\n',
];

describe('@文件引用展开', () => {
  it('file_ref 在主进程读盘展开，出网请求体含文件片段', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aster-ref-'));
    const content = 'export const answer = 42;\n// P5 文件引用实测\n';
    await writeFile(path.join(work, 'a.txt'), content, 'utf8');

    const opened = await openWorkspace({ path: work });
    expect(opened.ok).toBe(true);
    const root = (opened as { value: { roots: readonly WorkspaceRoot[] } }).value.roots[0];
    if (root === undefined) throw new Error('工作区根缺失');

    const captured: ProviderRequest[] = [];
    const inner = createTimedTransport({
      chunks: SSE,
      timing: { firstByteDelayMs: 0, interChunkMs: 0 },
      clock: new VirtualClock(),
    });
    const transport: Transport = {
      open: async (request, signal) => {
        captured.push(request);
        return inner.open(request, signal);
      },
    };
    const settings: ModelSettingsPort = {
      list: () => [
        {
          endpointId: 'capture',
          label: '捕获端点',
          provider: 'openai-compatible',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          keyRef: 'capture.key',
          contextWindowLimit: 64_000,
          maxOutputTokens: 512,
          enabled: true,
        },
      ],
      resolveSecret: async () => KEY,
    };
    const host = createModelHost({ settings, transport, profile: 'dev' });

    const request = {
      traceId: TRACE,
      modelId: 'capture',
      messages: [
        {
          role: 'user' as const,
          content: [
            { type: 'text' as const, text: '请看这个文件' },
            { type: 'file_ref' as const, path: 'a.txt' },
          ],
        },
      ],
    };
    const expanded = await expandFileRefs(request, {
      resolveWorkspace: async () => ({ root }),
      activeWorkspace: () => ({ root }),
    });
    expect(expanded.messages[0]?.content[1]?.type).toBe('text');

    const result = await host.chat(expanded, new AbortController().signal);
    expect(result.text).toBe('已读');
    expect(captured).toHaveLength(1);
    const first = captured[0];
    if (first === undefined) throw new Error('未捕获到出网请求');
    const body = first.body as { messages: Array<{ content: string }> };
    const text = body.messages.map((message) => message.content).join('\n');
    expect(text).toContain('<file path="a.txt"');
    expect(text).toContain('export const answer = 42;');
    // eslint-disable-next-line no-console -- 验收取证输出（stdout），不进入应用结构化日志
    console.log(`[验收·引用] url=${first.url}`);
    // eslint-disable-next-line no-console -- 验收取证输出（stdout），不进入应用结构化日志
    console.log(`[验收·引用] body.messages=${JSON.stringify(body.messages)}`);
  });

  it('越界或缺失文件按 ASTER-MODEL-BAD-REQUEST 拒绝', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aster-ref-'));
    const opened = await openWorkspace({ path: work });
    const root = (opened as { value: { roots: readonly WorkspaceRoot[] } }).value.roots[0];
    if (root === undefined) throw new Error('工作区根缺失');
    await expect(
      expandFileRefs(
        {
          traceId: TRACE,
          messages: [
            {
              role: 'user',
              content: [{ type: 'file_ref', path: '../escape.txt' }],
            },
          ],
        },
        {
          resolveWorkspace: async () => ({ root }),
          activeWorkspace: () => ({ root }),
        },
      ),
    ).rejects.toMatchObject({ code: 'ASTER-MODEL-BAD-REQUEST' });
  });
});
