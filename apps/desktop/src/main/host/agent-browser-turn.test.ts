/**
 * 回合内浏览器能力（spec/56 / spec/57）：
 * 真实 ToolBus + 真实 preview-service + 真实 preview-policy 的串联验收。
 *
 * 覆盖四条硬约束：
 * 1. 合法 http(s) 导航成功，工具结果真实回到模型回灌；
 * 2. `file:` / 本地绝对路径等非法地址被宿主策略拒绝，回灌带契约错误码；
 * 3. 页面未 attach 时返回 ASTER-PREVIEW-NO-PANEL，不静默成功；
 * 4. 回合不创建额外 webview，guest 卸载后登记表立即归零（不残留）。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckpointStore, type PreviewToolPort } from '@aster/agent-runtime';
import type { ModelChatResult } from '@aster/contracts';
import type { WebContents } from 'electron';
import { createPreviewService } from '../preview-service.js';
import { createPreviewGuestRegistry, type PreviewGuestRegistry } from '../preview-guest.js';
import { createTaskToolRuntime } from './agent-tools.js';
import { createToolLoop, type ToolLoopTrace } from './tool-loop.js';
import type { ModelChatRequest } from './model-host.js';
import { createInstructionPlan, extractPreviewUrl, extractTargetPath } from './plan-proposal.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ2';
const SESSION_ID = 'sess_browser_turn';
const TURN_ID = 'task_browser_turn';
const NOW = () => 1_700_000_000_000;

/** guest 替身：只实现 preview-service 真正调用的最小面 */
function createFakeGuest(id: number): {
  readonly contents: WebContents;
  emitConsole(level: number, message: string): void;
  destroy(): void;
} {
  let currentUrl = '';
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const contents = {
    id,
    loadURL: async (url: string): Promise<void> => {
      currentUrl = url;
    },
    getURL: (): string => currentUrl,
    capturePage: async (): Promise<unknown> => ({
      isEmpty: () => false,
      getSize: () => ({ width: 6, height: 4 }),
      toPNG: () => Buffer.from('fake-png'),
    }),
    on: (event: string, listener: (...args: unknown[]) => void): void => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    once: (event: string, listener: (...args: unknown[]) => void): void => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
  };
  return {
    contents: contents as unknown as WebContents,
    emitConsole(level, message) {
      for (const listener of listeners.get('console-message') ?? []) listener(level, message);
    },
    destroy() {
      for (const listener of listeners.get('destroyed') ?? []) listener();
    },
  };
}

function makePreviewService(guests: PreviewGuestRegistry) {
  return createPreviewService({
    guests,
    artifacts: {
      sessionDir: () => '/tmp',
      capture: async ({ png, width, height, sessionId }) => {
        const at = NOW();
        const artifactId = `preview-${at}-abc123.png`;
        return {
          artifactId,
          name: artifactId,
          sha256: createHash('sha256').update(png).digest('hex'),
          bytes: png.byteLength,
          width,
          height,
          at,
          path: path.join('/tmp', sessionId, artifactId),
        };
      },
      resolve: async () => null,
    },
    tasks: {
      readTask: async () => null,
      writeTask: async () => undefined,
    },
    openPath: async () => '',
    now: NOW,
  });
}

/** 按已回灌的 tool 消息条数推进剧本：真实由模型侧驱动，测试不直接调用工具 */
function makeScriptedChat(
  script: (toolCount: number) => { name: string; args: Record<string, unknown>; text?: string },
) {
  return async (request: ModelChatRequest): Promise<ModelChatResult> => {
    const toolCount = request.messages.filter((message) => message.role === 'tool').length;
    const step = script(toolCount);
    const usage = { promptTokens: 1, completionTokens: 1 };
    if (step.name === '') {
      return { text: step.text ?? '', finishReason: 'stop', usage, modelId: 'fake-browser' };
    }
    return {
      text: '',
      finishReason: 'tool_calls',
      usage,
      modelId: 'fake-browser',
      toolCalls: [{ id: `call_${toolCount + 1}`, name: step.name, arguments: step.args }],
    };
  };
}

function toolFeed(trace: ToolLoopTrace, toolName: string): Record<string, unknown> {
  // 取证轨迹里的 messages 为 unknown[]，这里按真实请求体类型收窄后再断言
  const messages = trace.request.messages as ModelChatRequest['messages'];
  const message = messages.find((item) => item.role === 'tool' && item.name === toolName);
  if (message === undefined) throw new Error(`回灌消息缺失：${toolName}`);
  const text = message.content.find((part) => part.type === 'text');
  if (text === undefined || text.type !== 'text') throw new Error('回灌内容缺失');
  return JSON.parse(text.text) as Record<string, unknown>;
}

let root = '';

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'aster-browser-turn-'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function makeRuntime(guests: PreviewGuestRegistry, preview: PreviewToolPort) {
  return createTaskToolRuntime({
    workspace: { rootPath: root, realRootPath: root },
    checkpoints: new CheckpointStore({
      workspaceRoot: root,
      checkpointRoot: path.join(root, 'checkpoints'),
      now: NOW,
    }),
    taskId: TURN_ID,
    sessionId: SESSION_ID,
    now: NOW,
    preview,
  });
}

describe('回合内浏览器工具', () => {
  it('引擎注册了 browser.* 工具，并不含模型不可见的写盘执行器', async () => {
    const guests = createPreviewGuestRegistry({ now: NOW });
    const runtime = await makeRuntime(guests, makePreviewService(guests));
    const names = runtime.listTools().map((descriptor) => descriptor.name);
    expect(names).toContain('browser.navigate');
    expect(names).toContain('browser.screenshot');
    expect(names).toContain('browser.console');
    expect(names).not.toContain('fs.write_file');
  });

  it('合法导航成功，截图与控制台结果限容后回到模型回灌', async () => {
    const guests = createPreviewGuestRegistry({ now: NOW });
    const guest = createFakeGuest(1);
    guests.register(guest.contents, SESSION_ID);
    const preview = makePreviewService(guests);
    const runtime = await makeRuntime(guests, preview);

    const loop = createToolLoop({
      chat: makeScriptedChat((toolCount) => {
        if (toolCount === 0) {
          return { name: 'browser.navigate', args: { url: 'http://127.0.0.1:8899/preview' } };
        }
        if (toolCount === 1) return { name: 'browser.screenshot', args: {} };
        if (toolCount === 2) return { name: 'browser.console', args: { limit: 2 } };
        return { name: '', args: {}, text: '页面已打开，截图已落盘。' };
      }),
      runtime,
      now: NOW,
    });

    const outcome = await loop.run(
      {
        traceId: TRACE_ID,
        sessionId: SESSION_ID,
        turnId: TURN_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: '打开预览页面并检查' }] }],
      },
      new AbortController().signal,
    );

    expect(outcome.result.finishReason).toBe('stop');
    expect(outcome.traces[0]?.calls[0]?.status).toBe('ok');
    // 第二轮回灌拿到导航结果：地址必须与宿主确认值一致
    const navigateFeed = toolFeed(outcome.traces[1] as ToolLoopTrace, 'browser.navigate');
    expect(navigateFeed['status']).toBe('ok');
    expect((navigateFeed['output'] as { url: string }).url).toBe('http://127.0.0.1:8899/preview');

    // 截图回灌只含元数据（artifactId/sha256/尺寸），不含图片字节或整页 HTML
    const screenshotFeed = toolFeed(outcome.traces[2] as ToolLoopTrace, 'browser.screenshot');
    const screenshotOutput = screenshotFeed['output'] as Record<string, unknown>;
    expect(screenshotOutput['artifactId']).toMatch(/^preview-/u);
    expect(screenshotOutput['sha256']).toHaveLength(64);
    expect(JSON.stringify(screenshotFeed)).not.toContain('<html');
    expect(Buffer.byteLength(JSON.stringify(screenshotFeed), 'utf8')).toBeLessThan(16_384);

    // 控制台条目经过限容后回灌
    const consoleFeed = toolFeed(outcome.traces[3] as ToolLoopTrace, 'browser.console');
    expect(consoleFeed['status']).toBe('ok');
    expect(Array.isArray((consoleFeed['output'] as { entries: unknown[] }).entries)).toBe(true);
  });

  it('非法地址被 preview-policy 拒绝，回灌带 ASTER-PREVIEW-URL-REJECTED', async () => {
    const guests = createPreviewGuestRegistry({ now: NOW });
    const guest = createFakeGuest(2);
    guests.register(guest.contents, SESSION_ID);
    const runtime = await makeRuntime(guests, makePreviewService(guests));

    const loop = createToolLoop({
      chat: makeScriptedChat((toolCount) =>
        toolCount === 0
          ? { name: 'browser.navigate', args: { url: 'file:///etc/passwd' } }
          : { name: '', args: {}, text: '已停止。' },
      ),
      runtime,
      now: NOW,
    });

    const outcome = await loop.run(
      {
        traceId: TRACE_ID,
        sessionId: SESSION_ID,
        turnId: TURN_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: '打开本地文件' }] }],
      },
      new AbortController().signal,
    );

    expect(outcome.traces[0]?.calls[0]?.status).toBe('error');
    expect(outcome.traces[0]?.calls[0]?.errorCode).toBe('ASTER-PREVIEW-URL-REJECTED');
    const feed = toolFeed(outcome.traces[1] as ToolLoopTrace, 'browser.navigate');
    expect(feed['status']).toBe('error');
    expect((feed['error'] as { code: string }).code).toBe('ASTER-PREVIEW-URL-REJECTED');
    expect(feed['settledBy']).toBe('executed');
  });

  it('页面未 attach 时回灌 ASTER-PREVIEW-NO-PANEL，而不是静默成功', async () => {
    const guests = createPreviewGuestRegistry({ now: NOW });
    const runtime = await makeRuntime(guests, makePreviewService(guests));

    const loop = createToolLoop({
      chat: makeScriptedChat((toolCount) =>
        toolCount === 0
          ? { name: 'browser.navigate', args: { url: 'https://example.com/' } }
          : { name: '', args: {}, text: '已停止。' },
      ),
      runtime,
      now: NOW,
    });

    const outcome = await loop.run(
      {
        traceId: TRACE_ID,
        sessionId: SESSION_ID,
        turnId: TURN_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: '打开页面' }] }],
      },
      new AbortController().signal,
    );

    expect(outcome.traces[0]?.calls[0]?.status).toBe('error');
    expect(outcome.traces[0]?.calls[0]?.errorCode).toBe('ASTER-PREVIEW-NO-PANEL');
    const feed = toolFeed(outcome.traces[1] as ToolLoopTrace, 'browser.navigate');
    expect((feed['error'] as { code: string }).code).toBe('ASTER-PREVIEW-NO-PANEL');
  });

  it('回合不创建额外 webview；卸载后登记表归零，后续调用继续结构化失败', async () => {
    const guests = createPreviewGuestRegistry({ now: NOW });
    const guest = createFakeGuest(3);
    guests.register(guest.contents, SESSION_ID);
    const runtime = await makeRuntime(guests, makePreviewService(guests));

    const loop = createToolLoop({
      chat: makeScriptedChat((toolCount) =>
        toolCount === 0
          ? { name: 'browser.navigate', args: { url: 'https://example.com/' } }
          : { name: '', args: {}, text: '已打开。' },
      ),
      runtime,
      now: NOW,
    });

    await loop.run(
      {
        traceId: TRACE_ID,
        sessionId: SESSION_ID,
        turnId: TURN_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: '打开页面' }] }],
      },
      new AbortController().signal,
    );

    // 回合只操作既有 guest，不新建 webview：登记表数量不变
    expect(guests.size).toBe(1);
    expect(guests.resolve(SESSION_ID)).not.toBeNull();

    // 面板卸载后（用户关闭或窗口销毁）登记表立即归零，不残留活引用
    guest.destroy();
    expect(guests.size).toBe(0);
    expect(guests.resolve(SESSION_ID)).toBeNull();

    // 旧回合的 runtime 即便仍被外部持有，也查不到面板，只能结构化失败
    const afterClose = await runtime.call({
      tool: 'browser.screenshot',
      args: {},
      plan: {
        planId: 'plan_after_turn',
        goal: 'after',
        steps: [
          {
            stepId: 'step_01',
            title: 'after',
            summary: 'after',
            target: '',
            risk: 'R0',
            acceptance: 'n/a',
            gate: 'none',
          },
        ],
      },
      stepId: 'step_01',
      traceId: TRACE_ID,
      approved: true,
    });
    expect(afterClose.status).toBe('error');
    expect(afterClose.error?.code).toBe('ASTER-PREVIEW-NO-PANEL');
  });
});

describe('计划生成的打开/检查页面分支', () => {
  it('带 http(s) 地址的指令生成只读页面步骤，而不是文件 diff 步骤', () => {
    const plan = createInstructionPlan({
      instruction: '打开 https://example.com/app.js 并检查控制台报错',
      workspaceRoot: '/tmp',
    });
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({
      title: '打开/检查页面',
      target: 'https://example.com/app.js',
      gate: 'none',
      risk: 'R1',
    });
  });

  it('URL 内的文件形态不会被误判为工作区路径', () => {
    expect(extractTargetPath('打开 https://example.com/index.html')).toBeNull();
    expect(extractTargetPath('修复 src/app.ts 的空指针')).toBe('src/app.ts');
  });

  it('无文件、无 URL 时仍回落到只读回答分支', () => {
    const plan = createInstructionPlan({ instruction: '解释这个函数的用途', workspaceRoot: null });
    expect(plan.steps[0]?.title).toBe('回应用户');
    expect(plan.steps[0]?.gate).toBe('none');
  });

  it('extractPreviewUrl 只接受 http(s)，拒绝 file/data/javascript 与绝对路径', () => {
    expect(extractPreviewUrl('打开 https://example.com/a?x=1')).toBe('https://example.com/a?x=1');
    expect(extractPreviewUrl('打开 file:///etc/passwd')).toBeNull();
    expect(extractPreviewUrl('打开 data:text/html,x')).toBeNull();
    expect(extractPreviewUrl('打开 javascript:alert(1)')).toBeNull();
    expect(extractPreviewUrl('打开 /etc/passwd')).toBeNull();
  });
});
