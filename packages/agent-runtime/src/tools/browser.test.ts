/**
 * 浏览器工具用例（P7 二期）：三个执行器与预览端口的契约。
 * 重点验证「无面板」等宿主错误码原样透出，而不是被收敛成成功或通用失败。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import type { ToolInvocation } from '../types.js';
import {
  BROWSER_TOOL_NAMES,
  BROWSER_EXECUTORS,
  consoleTool,
  navigateTool,
  screenshotTool,
} from './browser.js';
import type { PreviewToolPort, ToolContext } from './context.js';
import { createBrowserRegistry } from './registry.js';
import { InMemoryTodoStore } from './todo-store.js';

function invocation(tool: string): ToolInvocation {
  return {
    callId: 'call_1',
    taskId: 'session-1',
    stepId: 'step_01',
    tool,
    args: {},
    argsHash: 'hash',
    deadlineMs: 30_000,
    traceId: 'trace-1',
    sessionId: 'session-1',
  };
}

function context(preview?: PreviewToolPort): ToolContext {
  return {
    taskId: 'session-1',
    stepId: 'step_01',
    workspaceRoot: '/tmp',
    checkpoints: {
      create: async () => ({ checkpointId: 'cp-1' }),
      revert: async () => undefined,
      list: async () => [],
    } as unknown as ToolContext['checkpoints'],
    commands: async () => ({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: 1,
      truncated: false,
    }),
    todos: new InMemoryTodoStore(),
    askUser: undefined,
    now: () => 1_700_000_000_000,
    ...(preview === undefined ? {} : { preview }),
  };
}

const fakePort: PreviewToolPort = {
  navigate: async () => ({ url: 'http://127.0.0.1:8899/' }),
  screenshot: async () => ({
    artifactId: 'preview-1700000000000-abc123.png',
    name: 'preview-1700000000000-abc123.png',
    sha256: 'a'.repeat(64),
    bytes: 10,
    width: 320,
    height: 200,
    at: 1_700_000_000_000,
  }),
  readConsole: async () => ({
    entries: [{ seq: 1, level: 'info', text: 'console.log 命中', at: 1_700_000_000_000 }],
    truncated: false,
    dropped: 0,
  }),
};

describe('browser 工具', () => {
  it('navigate 返回宿主确认后的地址', async () => {
    const result = await navigateTool.execute(
      context(fakePort),
      { url: 'http://127.0.0.1:8899/' },
      invocation('browser.navigate'),
    );
    expect(result.result).toEqual({ url: 'http://127.0.0.1:8899/' });
  });

  it('screenshot 返回 artifactId 与 sha256，并附带截图产物', async () => {
    const result = await screenshotTool.execute(
      context(fakePort),
      {},
      invocation('browser.screenshot'),
    );
    expect(result.result).toMatchObject({ sha256: 'a'.repeat(64), width: 320, height: 200 });
    expect(result.artifacts?.[0]).toMatchObject({
      kind: 'screenshot',
      ref: 'preview-1700000000000-abc123.png',
    });
  });

  it('console 返回真实条目与截断标记', async () => {
    const result = await consoleTool.execute(context(fakePort), {}, invocation('browser.console'));
    expect(result.result).toMatchObject({ truncated: false, dropped: 0 });
    expect((result.result as { entries: unknown[] }).entries).toHaveLength(1);
  });

  it('宿主报 NO-PANEL 时工具失败并保留契约码', async () => {
    const noPanel: PreviewToolPort = {
      ...fakePort,
      screenshot: async () => {
        throw Object.assign(new Error('no panel'), { code: 'ASTER-PREVIEW-NO-PANEL' });
      },
    };
    await expect(
      screenshotTool.execute(context(noPanel), {}, invocation('browser.screenshot')),
    ).rejects.toMatchObject({ code: 'ASTER-PREVIEW-NO-PANEL' });
  });

  it('未注入预览端口时显式失败', async () => {
    await expect(
      navigateTool.execute(context(), { url: 'http://x' }, invocation('browser.navigate')),
    ).rejects.toBeInstanceOf(AgentRuntimeError);
    await expect(
      navigateTool.execute(context(), { url: 'http://x' }, invocation('browser.navigate')),
    ).rejects.toMatchObject({ code: 'ASTER-INTERNAL' });
  });
});

describe('createBrowserRegistry', () => {
  it('只接受浏览器工具白名单，首批 8 个的断言不受影响', () => {
    const registry = createBrowserRegistry();
    expect(
      registry
        .descriptors()
        .map((descriptor) => descriptor.name)
        .sort(),
    ).toEqual([...BROWSER_TOOL_NAMES].sort());
    expect(BROWSER_EXECUTORS).toHaveLength(3);
  });
});
