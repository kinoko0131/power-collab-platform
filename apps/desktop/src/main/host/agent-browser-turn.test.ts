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
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckpointStore, type PreviewToolPort } from '@aster/agent-runtime';
import type { ModelChatResult, TaskView } from '@aster/contracts';
import type { WebContents } from 'electron';
import { createPreviewService } from '../preview-service.js';
import type { PreviewEgressPolicy } from '../preview-policy.js';
import type { ApprovalGateway } from '../agent/approval-service.js';
import { createPreviewGuestRegistry, type PreviewGuestRegistry } from '../preview-guest.js';
import { createAgentStateStore, type SessionRecord } from './agent-state-store.js';
import { createAgentTurnHost } from './agent-turn-host.js';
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
      // 对齐 Electron 旧版 console-message 签名：(event, level, message)
      for (const listener of listeners.get('console-message') ?? []) listener({}, level, message);
    },
    destroy() {
      for (const listener of listeners.get('destroyed') ?? []) listener();
    },
  };
}

function makePreviewService(guests: PreviewGuestRegistry, egress?: PreviewEgressPolicy) {
  return createPreviewService({
    guests,
    // 缺省沿用 ASTER_MODEL_ALLOWED_HOSTS（测试环境为空集，仅精确回环放行）；
    // 需要非回环主机导航成功的用例显式注入一份命中清单，模拟管理员已下发白名单
    ...(egress === undefined ? {} : { egress }),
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

/**
 * 用户审批网关替身：browser.navigate 是 R2/`always`、browser.screenshot 是 R1/`policy`，
 * 必须有"人已批准"的来源才会真正执行（AGENTS §7 红线 3：无有效审批一律拒绝）。
 * 这里模拟的是生产装配的 ApprovalGateway —— ask 返回 allowed 后，ToolBus 仍会
 * 签发绑定 callId+argsHash+risk 的一次性令牌，审批链路一行未减，只是把"用户点了批准"
 * 变成可脚本化的测试条件；绝不放宽描述符、绝不硬编码 approved。
 */
function makeApprovedGateway(): ApprovalGateway {
  return {
    ask: async (spec) => ({
      decision: 'allowed',
      scope: spec.scopes[0] ?? 'once',
      reason: 'user-approved',
      decidedBy: 'user',
      expiresAt: NOW() + 300_000,
      consumed: false,
    }),
    decide: () => ({ ok: true, expiresAt: NOW() + 300_000 }),
    abortAll: () => undefined,
  };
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
  it('真实模型请求体的 tools 含 browser.*，且不含模型不可见的写盘执行器', async () => {
    const guests = createPreviewGuestRegistry({ now: NOW });
    const runtime = await makeRuntime(guests, makePreviewService(guests));
    const loop = createToolLoop({
      chat: makeScriptedChat(() => ({ name: '', args: {}, text: '无需工具。' })),
      runtime,
      now: NOW,
    });
    const outcome = await loop.run(
      {
        traceId: TRACE_ID,
        sessionId: SESSION_ID,
        turnId: TURN_ID,
        messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
      },
      new AbortController().signal,
    );
    // 审计口径：必须看模型实际收到的 request.tools，而不是执行层 listTools
    const sentNames = (outcome.traces[0]?.request.tools ?? []).map((spec) => spec.name);
    // 留一行原文，方便审计直接核对模型可见工具集合
    // eslint-disable-next-line no-console -- 验收取证输出（模型可见工具集合），不进入应用结构化日志
    console.log('[browser-turn] request.tools =', sentNames.join(','));
    expect(sentNames).toContain('browser.navigate');
    expect(sentNames).toContain('browser.screenshot');
    expect(sentNames).toContain('browser.console');
    expect(sentNames).not.toContain('fs.write_file');
    expect(sentNames).not.toContain('fs.apply_patch');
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
      approvals: makeApprovedGateway(),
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

    // 截图只写 preview artifact store（这里落 /tmp），工作区不得出现 png
    const workspaceFiles = await readdir(root, { recursive: true });
    expect(workspaceFiles.filter((file) => String(file).endsWith('.png'))).toHaveLength(0);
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
      approvals: makeApprovedGateway(),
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
      approvals: makeApprovedGateway(),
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

describe('计划步骤的真实执行点', () => {
  function emptyView(taskId: string): TaskView {
    return {
      taskId,
      title: '页面步骤验收',
      goal: '',
      createdAt: 1,
      updatedAt: 2,
      runtimeStatus: 'executing',
      plan: null,
      messages: [],
      activities: [],
      approvals: [],
      preauth: null,
      diff: null,
      diffAppliedAt: null,
      diffRevertedAt: null,
      terminal: null,
      summary: null,
      pendingApproval: null,
    } as unknown as TaskView;
  }

  async function seedPageTask(caseRoot: string) {
    const store = createAgentStateStore(path.join(caseRoot, 'agent-state'));
    const taskId = 'task_page_step';
    const sessions: SessionRecord[] = [
      { id: SESSION_ID, name: '', createdAt: 1, updatedAt: 2, taskId },
    ];
    await store.writeSessions(sessions);
    await store.writeTask({ sessionId: SESSION_ID, turnId: '', view: emptyView(taskId) });
    return { store, taskId };
  }

  it('URL 步骤直执 browser.navigate，活动流可核验，截图/控制台证据受控', async () => {
    const caseRoot = await mkdtemp(path.join(tmpdir(), 'aster-page-step-'));
    try {
      const { store, taskId } = await seedPageTask(caseRoot);
      const guests = createPreviewGuestRegistry({ now: NOW });
      const guest = createFakeGuest(11);
      guests.register(guest.contents, SESSION_ID);
      // 出网闸门对非回环主机只看管理员清单：本用例证明"命中清单的主机能真正导航成功"，
      // 故注入含 example.com 的清单（等价于生产下发 ASTER_MODEL_ALLOWED_HOSTS），不改判定逻辑
      const preview = makePreviewService(guests, { allowedHosts: new Set(['example.com']) });
      const turns = createAgentTurnHost({
        store,
        checkpointRoot: path.join(caseRoot, 'checkpoints'),
        preview,
        now: NOW,
      });
      const signal = new AbortController().signal;

      await turns.send(
        {
          sessionId: SESSION_ID,
          content: '打开 https://example.com/ 并检查页面',
          traceId: TRACE_ID,
        },
        signal,
      );
      const step = (await store.readTask(taskId))?.view.plan?.steps[0];
      expect(step?.title).toBe('打开/检查页面');

      const outcome = await turns.runStep(
        { taskId, stepId: step?.stepId ?? '', traceId: TRACE_ID },
        signal,
      );
      expect(outcome.kind).toBe('done');

      const after = await store.readTask(taskId);
      const toolLine = after?.view.activities.find((activity) => activity.kind === 'tool');
      expect(toolLine?.text).toContain('browser.navigate');
      expect(toolLine?.status).toBe('success');
      expect(guest.contents.getURL()).toBe('https://example.com/');

      // 截图产物真实存在，且摘要长度固定
      const shot = await preview.screenshot({ traceId: TRACE_ID, sessionId: SESSION_ID });
      expect(shot.sha256).toHaveLength(64);
      expect(shot.bytes).toBeGreaterThan(0);

      // 超长控制台文本被裁剪，读取条数受 limit 约束
      guest.emitConsole(2, 'x'.repeat(5000));
      const consoleRead = await preview.readConsole({
        traceId: TRACE_ID,
        sessionId: SESSION_ID,
        limit: 5,
      });
      expect(consoleRead.entries.length).toBeLessThanOrEqual(5);
      const last = consoleRead.entries.at(-1);
      expect(last?.text.endsWith('…[truncated]')).toBe(true);
      expect(Buffer.byteLength(last?.text ?? '', 'utf8')).toBeLessThan(4 * 1024 + 64);
    } finally {
      await rm(caseRoot, { recursive: true, force: true });
    }
  });

  it('预览端口未接线时 URL 步骤显式失败，不落成 NOT-EXECUTED', async () => {
    const caseRoot = await mkdtemp(path.join(tmpdir(), 'aster-page-step-nopv-'));
    try {
      const { store, taskId } = await seedPageTask(caseRoot);
      const turns = createAgentTurnHost({
        store,
        checkpointRoot: path.join(caseRoot, 'checkpoints'),
        now: NOW,
      });
      const signal = new AbortController().signal;
      await turns.send(
        {
          sessionId: SESSION_ID,
          content: '打开 https://example.com/ 并检查页面',
          traceId: TRACE_ID,
        },
        signal,
      );
      const step = (await store.readTask(taskId))?.view.plan?.steps[0];
      const outcome = await turns.runStep(
        { taskId, stepId: step?.stepId ?? '', traceId: TRACE_ID },
        signal,
      );
      expect(outcome.kind).toBe('failed');
      if (outcome.kind === 'failed') {
        expect(outcome.error.code).toBe('ASTER-AGENT-UNAVAILABLE');
      }
    } finally {
      await rm(caseRoot, { recursive: true, force: true });
    }
  });
});
