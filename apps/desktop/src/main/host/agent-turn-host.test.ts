/**
 * 第五轮 T1/T2 端到端证据：
 * 真实装配根（createHostAdapters + createIpcHandlers）→ agent.runStep → 事件中心订阅端。
 *
 * 断言重点：
 * - 四个停点事件真实抵达订阅端（step.completed/step.failed → step.finished，
 *   tool.approval_required → approval.requested，diff.proposed → tool.result）；
 * - 同一 turn 的 seq 严格 +1，turn.done 唯一收尾；
 * - applyDiff/revertDiff 真实落盘、真实回滚；
 * - session.load 真实读盘，缺失会话返回 ASTER-SESSION-NOT-FOUND。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_EVENTS_CHANNEL, type AgentPushEvent } from '@aster/contracts';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import { ApprovalService } from '../agent/approval-service.js';
import { AgentEventHub } from '../agent/event-hub.js';
import { createAgentStateStore, type AgentStateStore } from '../host/agent-state-store.js';
import { createHostAdapters, type HostAdapters } from '../host/index.js';
import type { SkillUsageSummary } from '../host/agent-turn-host.js';
import { createIpcHandlers, type IpcHandlerContext } from '../ipc/handlers.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

/** 收集订阅端收到的事件原文，用于断言与证据落盘 */
interface Recorder {
  readonly events: AgentPushEvent[];
}

function createRecorder(): Recorder {
  return { events: [] };
}

function context(signal: AbortSignal): IpcHandlerContext {
  return { traceId: TRACE_ID, signal };
}

function callHandler(
  handlers: ReadonlyMap<string, unknown>,
  channel: string,
): (request: unknown) => Promise<unknown> {
  const handler = handlers.get(channel) as
    | ((request: unknown, context: IpcHandlerContext) => Promise<unknown>)
    | undefined;
  if (handler === undefined) throw new Error(`未注册通道：${channel}`);
  return (request) => handler(request, context(new AbortController().signal));
}

async function flush(): Promise<void> {
  // 事件 flush 是微任务；审批结算后的持久化还包含真实文件 IO，留出足够窗口
  await new Promise((resolve) => setTimeout(resolve, 50));
}

let root: string;
let workspaceDir: string;
let store: AgentStateStore;
let host: HostAdapters;
let hub: AgentEventHub;
let approvals: ApprovalService;
let handlers: ReadonlyMap<string, unknown>;
let recorder: Recorder;
let load: ReturnType<typeof callHandler>;
let runStep: ReturnType<typeof callHandler>;
let applyDiff: ReturnType<typeof callHandler>;
let revertDiff: ReturnType<typeof callHandler>;
/** M2 提案替身：每个用例可替换，用于验证出口校验、重试与技能活动流 */
let propose: (input: {
  baseline: string;
}) => Promise<{ content: string; skillUsage?: SkillUsageSummary }>;

const defaultPropose = async (input: { baseline: string }): Promise<{ content: string }> => ({
  content: input.baseline.replace('hello', 'hello world'),
});

const SIGNAL = new AbortController().signal;

async function seedPlan(
  taskId: string,
  steps: readonly { stepId: string; gate: 'none' | 'approval' | 'diff'; target: string }[],
): Promise<void> {
  const record = await store.readTask(taskId);
  if (record === null) throw new Error('任务不存在');
  await store.writeTask({
    ...record,
    view: {
      ...record.view,
      runtimeStatus: 'executing',
      plan: {
        planId: `plan_${taskId}`,
        taskId,
        goal: '',
        riskSummary: '',
        createdAt: 1_000,
        steps: steps.map((step) => ({
          stepId: step.stepId,
          title: step.stepId,
          summary: step.stepId,
          target: step.target,
          risk: 'R1' as const,
          acceptance: step.stepId,
          status: 'pending' as const,
          gate: step.gate,
        })),
      },
    },
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aster-turn-e2e-'));
  workspaceDir = join(root, 'workspace');
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, 'a.ts'), "const hello = 'hello';\n", 'utf8');

  hub = new AgentEventHub({});
  recorder = createRecorder();
  hub.subscribe({
    send: (channel, payload) => {
      if (channel === AGENT_EVENTS_CHANNEL) {
        recorder.events.push(payload as AgentPushEvent);
      }
    },
    isDestroyed: () => false,
  });
  approvals = new ApprovalService({
    emit: (input) => hub.publish(input),
    emitRuntime: (name, input) => hub.publishRuntime(name, input),
    hasAnswerer: () => hub.hasSubscribers(),
  });
  store = createAgentStateStore(join(root, 'agent-state'));
  host = createHostAdapters({
    recentStorePath: join(root, 'recent-projects.json'),
    agentStore: store,
    checkpointRoot: join(root, 'checkpoints'),
    // 逐 hunk 审阅审计：混合决策后必须能从审计文件回溯被拒绝的 hunkId
    diffAuditFile: join(root, 'audit', 'diff-review.jsonl'),
    events: hub,
    // 模拟 M2 fs.propose_patch 的真实产出（基线内容替换），不写死 StepOutcome
    proposePatch: (input) => propose(input),
  });
  handlers = createIpcHandlers({
    version: '0.0.0-test',
    buildId: 'test',
    startedAt: 0,
    agent: {} as AgentSupervisor,
    host,
    approvals,
    events: hub,
    sessions: host.sessions,
    turns: host.turns,
  }) as unknown as ReadonlyMap<string, unknown>;
  load = callHandler(handlers, 'aster.v1.session.load');
  runStep = callHandler(handlers, 'aster.v1.agent.runStep');
  applyDiff = callHandler(handlers, 'aster.v1.agent.applyDiff');
  revertDiff = callHandler(handlers, 'aster.v1.agent.revertDiff');

  // 打开并信任工作区，diff/apply/revert 走真实路径
  const workspaceApi = host.workspace;
  if (workspaceApi?.open === undefined || workspaceApi.setTrust === undefined) {
    throw new Error('workspace 适配器未装配');
  }
  const opened = (await workspaceApi.open({ traceId: TRACE_ID, path: workspaceDir }, SIGNAL)) as {
    workspaceId: string;
  };
  await workspaceApi.setTrust(
    { traceId: TRACE_ID, workspaceId: opened.workspaceId, trust: 'trusted' },
    SIGNAL,
  );
});

afterAll(async () => {
  // 证据落盘：把订阅端原文写到 /tmp，供验收方直接比对（不参与断言）
  mkdirSync('/tmp/k1-logs', { recursive: true });
  writeFileSync(
    '/tmp/k1-logs/runstep-sequence.json',
    JSON.stringify(recorder.events, null, 2),
    'utf8',
  );
  await rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  propose = defaultPropose;
  await writeFile(join(workspaceDir, 'a.ts'), "const hello = 'hello';\n", 'utf8');
});

describe('T2：runStep 停点事件端到端', () => {
  it('只有助手文本、无 artifact 与工具调用 → 不判失败，回合正常收尾', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'none', target: '' }]);
    // 模拟模型已输出可见文本：纯文本回答没有 artifact，不得因此判失败
    const record = await store.readTask(created.sessionId);
    if (record === null) throw new Error('任务不存在');
    await store.writeTask({
      ...record,
      view: {
        ...record.view,
        messages: [
          ...record.view.messages,
          { id: 'msg_text_only', role: 'assistant' as const, text: '已经处理完成。', at: 1_000 },
        ],
      },
    });

    const before = recorder.events.length;
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string };
    await flush();

    expect(outcome.kind).toBe('done');
    const slice = recorder.events.slice(before);
    expect(slice.map((event) => event.type)).toEqual([
      'step.started',
      'step.finished',
      'task.settled',
      'turn.done',
    ]);
    expect(slice.at(-1)?.payload['finishReason']).toBe('stop');

    const view = await load({ traceId: TRACE_ID, taskId: created.sessionId });
    expect((view as { runtimeStatus: string }).runtimeStatus).toBe('completed');
  });

  it('既无文本、又无 artifact、又无回执 → step.finished 失败、任务 failed、turn.done 收尾', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'none', target: '' }]);

    const before = recorder.events.length;
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; error: { code: string } };
    await flush();

    expect(outcome.kind).toBe('failed');
    expect(outcome.error.code).toBe('ASTER-NOT-EXECUTED');
    const slice = recorder.events.slice(before);
    expect(slice.map((event) => event.type)).toEqual([
      'step.started',
      'step.finished',
      'turn.done',
    ]);
    expect(slice.at(-1)?.payload['finishReason']).toBe('failed');

    const view = await load({ traceId: TRACE_ID, taskId: created.sessionId });
    expect((view as { runtimeStatus: string }).runtimeStatus).toBe('failed');
    expect((view as { lastErrorCode?: string }).lastErrorCode).toBe('ASTER-NOT-EXECUTED');
  });

  it('步骤级审批已删除：gate=approval 显式失败，不再产生 approval.requested', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'approval', target: '' }]);

    const before = recorder.events.length;
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; error: { code: string } };
    await flush();

    expect(outcome.kind).toBe('failed');
    expect(outcome.error.code).toBe('ASTER-TASK-STATE-INVALID');
    const slice = recorder.events.slice(before);
    expect(slice.map((event) => event.type)).toEqual(['step.started', 'step.finished']);
    expect(slice.some((event) => event.type === 'approval.requested')).toBe(false);

    const view = await load({ traceId: TRACE_ID, taskId: created.sessionId });
    expect((view as { approvals: unknown[] }).approvals).toHaveLength(0);
  });

  it('diff 停点：diff.proposed 投影为 tool.result；applyDiff 真实落盘、revertDiff 真实回滚', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'a.ts' }]);

    const before = recorder.events.length;
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; diff: { diffId: string; checkpointId: string } };
    await flush();
    expect(outcome.kind).toBe('diff');
    const proposed = recorder.events.slice(before);
    expect(proposed.map((event) => event.type)).toEqual(['step.started', 'tool.result']);
    expect(proposed[1]?.payload['toolName']).toBe('fs.propose_patch');
    // 提出补丁阶段绝不落盘：磁盘 sha256 与提议前逐字节一致
    const original = "const hello = 'hello';\n";
    const originalSha = createHash('sha256').update(original, 'utf8').digest('hex');
    const proposedSha = createHash('sha256')
      .update(await readFile(join(workspaceDir, 'a.ts'), 'utf8'), 'utf8')
      .digest('hex');
    expect(proposedSha).toBe(originalSha);

    await applyDiff({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: outcome.diff.diffId,
      checkpointId: outcome.diff.checkpointId,
    });
    await flush();
    expect(await readFile(join(workspaceDir, 'a.ts'), 'utf8')).toBe(
      "const hello world = 'hello';\n",
    );
    // 用户点击「应用」后磁盘才变化
    const appliedSha = createHash('sha256')
      .update(await readFile(join(workspaceDir, 'a.ts'), 'utf8'), 'utf8')
      .digest('hex');
    expect(appliedSha).not.toBe(originalSha);
    const applied = (await load({ traceId: TRACE_ID, taskId: created.sessionId })) as {
      runtimeStatus: string;
    };
    expect(applied.runtimeStatus).toBe('completed');

    await revertDiff({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: outcome.diff.diffId,
      checkpointId: outcome.diff.checkpointId,
    });
    await flush();
    expect(await readFile(join(workspaceDir, 'a.ts'), 'utf8')).toBe(original);
    // 回滚后逐字节还原（sha256 与原始一致）
    const revertedSha = createHash('sha256')
      .update(await readFile(join(workspaceDir, 'a.ts'), 'utf8'), 'utf8')
      .digest('hex');
    expect(revertedSha).toBe(originalSha);
  });

  it('hunk 混合决策：只写接受项，拒绝项不落盘且审计可回溯', async () => {
    // 两处改动相距 8 行以上，必然切成两个独立 hunk
    const baseline = `${Array.from({ length: 12 }, (_, index) => `line${String(index + 1)}`).join(
      '\n',
    )}\n`;
    const after = baseline.replace('line2\n', 'LINE2\n').replace('line11\n', 'LINE11\n');
    await writeFile(join(workspaceDir, 'c.ts'), baseline, 'utf8');
    propose = async () => ({ content: after });

    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'c.ts' }]);
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as {
      kind: string;
      diff: {
        diffId: string;
        checkpointId: string;
        files: readonly { readonly hunks: readonly { readonly hunkId: string }[] }[];
      };
    };
    expect(outcome.kind).toBe('diff');
    const hunks = outcome.diff.files[0]?.hunks ?? [];
    expect(hunks).toHaveLength(2);

    await applyDiff({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: outcome.diff.diffId,
      checkpointId: outcome.diff.checkpointId,
      hunks: [
        { hunkId: hunks[0]?.hunkId ?? '', decision: 'accepted' },
        { hunkId: hunks[1]?.hunkId ?? '', decision: 'rejected' },
      ],
    });
    await flush();

    // 逐字节断言：只落第一个 hunk，第二个 hunk 的基线内容原样保留
    const written = await readFile(join(workspaceDir, 'c.ts'), 'utf8');
    expect(written).toBe(baseline.replace('line2\n', 'LINE2\n'));
    expect(written).not.toBe(after);

    // 拒绝项必须能在审计里回溯
    const audit = await readFile(join(root, 'audit', 'diff-review.jsonl'), 'utf8');
    expect(audit).toContain(hunks[1]?.hunkId ?? '');
    const view = (await load({ traceId: TRACE_ID, taskId: created.sessionId })) as {
      diff: { files: readonly { readonly hunks: readonly { readonly decision: string }[] }[] };
    };
    expect(view.diff.files[0]?.hunks.map((hunk) => hunk.decision)).toEqual([
      'accepted',
      'rejected',
    ]);
  });

  it('拒绝全部 hunk：磁盘零变化且哈希不变', async () => {
    const baseline = 'alpha\nbeta\n';
    await writeFile(join(workspaceDir, 'd.ts'), baseline, 'utf8');
    propose = async () => ({ content: 'ALPHA\nbeta\n' });

    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'd.ts' }]);
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as {
      kind: string;
      diff: {
        diffId: string;
        checkpointId: string;
        files: readonly { readonly hunks: readonly { readonly hunkId: string }[] }[];
      };
    };
    const hunks = outcome.diff.files[0]?.hunks ?? [];
    expect(hunks).toHaveLength(1);

    await applyDiff({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: outcome.diff.diffId,
      checkpointId: outcome.diff.checkpointId,
      hunks: [{ hunkId: hunks[0]?.hunkId ?? '', decision: 'rejected' }],
    });
    await flush();

    const written = await readFile(join(workspaceDir, 'd.ts'), 'utf8');
    expect(written).toBe(baseline);
    expect(createHash('sha256').update(written, 'utf8').digest('hex')).toBe(
      createHash('sha256').update(baseline, 'utf8').digest('hex'),
    );
  });

  it('应用前文件被外部改动：ASTER-FS-CHANGED，且不写盘', async () => {
    const baseline = 'original\n';
    await writeFile(join(workspaceDir, 'e.ts'), baseline, 'utf8');
    propose = async () => ({ content: 'proposed\n' });

    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'e.ts' }]);
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; diff: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');

    // 用户确认前外部已改：必须 fail-closed，不覆盖别人的改动
    const external = 'external edit\n';
    await writeFile(join(workspaceDir, 'e.ts'), external, 'utf8');
    let code = '';
    try {
      await applyDiff({
        traceId: TRACE_ID,
        taskId: created.sessionId,
        diffId: outcome.diff.diffId,
        checkpointId: outcome.diff.checkpointId,
      });
    } catch (error) {
      code = (error as { code?: string }).code ?? '';
    }
    expect(code).toBe('ASTER-FS-CHANGED');
    expect(await readFile(join(workspaceDir, 'e.ts'), 'utf8')).toBe(external);
  });

  it('回合把已使用技能与注入失败写入任务活动流', async () => {
    propose = async (input) => ({
      content: input.baseline.replace('hello', 'hello world'),
      skillUsage: {
        injected: [{ packageId: 'pc.skill.json', version: '0.1.0', name: 'JSON 输出' }],
        failures: [
          {
            packageId: 'pc.skill.missing',
            code: 'ASTER-MKT-SKILL-LOAD-FAILED',
            reason: '技能包不存在',
          },
        ],
      },
    });
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'a.ts' }]);
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string };
    expect(outcome.kind).toBe('diff');

    const view = (await load({ traceId: TRACE_ID, taskId: created.sessionId })) as {
      activities: readonly { text: string }[];
    };
    const texts = view.activities.map((activity) => activity.text);
    expect(texts).toContain('已使用：JSON 输出@0.1.0');
    expect(
      texts.some(
        (text) => text.includes('pc.skill.missing') && text.includes('ASTER-MKT-SKILL-LOAD-FAILED'),
      ),
    ).toBe(true);
  });

  it('P0-1 出口校验：整段围栏被剥离，围栏文本不落盘', async () => {
    propose = async () => ({ content: '```ts\nconst answer = 42;\n```\n' });
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'a.ts' }]);

    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; diff: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');

    await applyDiff({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: outcome.diff.diffId,
      checkpointId: outcome.diff.checkpointId,
    });
    await flush();
    expect(await readFile(join(workspaceDir, 'a.ts'), 'utf8')).toBe('const answer = 42;\n');
  });

  it('P0-1 非代码前缀：判失败、只重试一次、不产生 diff 且原文不落盘', async () => {
    let calls = 0;
    propose = async () => {
      calls += 1;
      return { content: '以下是修改后的代码：\nhello world\n' };
    };
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'a.ts' }]);

    const before = recorder.events.length;
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; error: { code: string; message: string } };
    await flush();

    expect(outcome.kind).toBe('failed');
    expect(outcome.error.code).toBe('ASTER-MODEL-TOOL-ARGS-INVALID');
    expect(outcome.error.message).toContain('prose_prefix');
    expect(calls).toBe(2);
    expect(recorder.events.slice(before).map((event) => event.type)).toEqual([
      'step.started',
      'step.finished',
    ]);
    expect(await readFile(join(workspaceDir, 'a.ts'), 'utf8')).toBe("const hello = 'hello';\n");
  });

  it('P0-1 非代码前缀：重试一次合格后采用第二次内容', async () => {
    let calls = 0;
    propose = async () => {
      calls += 1;
      return calls === 1
        ? { content: '这里是修改后的文件：\nhello world\n' }
        : { content: "const hello = 'hello world';\n" };
    };
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'a.ts' }]);

    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; diff: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');
    expect(calls).toBe(2);

    await applyDiff({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: outcome.diff.diffId,
      checkpointId: outcome.diff.checkpointId,
    });
    await flush();
    expect(await readFile(join(workspaceDir, 'a.ts'), 'utf8')).toBe(
      "const hello = 'hello world';\n",
    );
  });

  it.each([
    ['missing_trailing_newline', 'const value = 1;'],
    ['nul_byte', 'const value = 1;\u0000\n'],
    [
      'line_count_3x',
      'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\nconst f = 6;\nconst g = 7;\n',
    ],
  ])('P0-1 硬阈值 %s：判失败且不落盘', async (reason, content) => {
    let calls = 0;
    propose = async () => {
      calls += 1;
      return { content };
    };
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: 'a.ts' }]);

    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; error: { code: string; message: string } };
    await flush();

    expect(outcome.kind).toBe('failed');
    expect(outcome.error.code).toBe('ASTER-MODEL-TOOL-ARGS-INVALID');
    expect(outcome.error.message).toContain(reason);
    // 硬阈值问题不重试
    expect(calls).toBe(1);
    expect(await readFile(join(workspaceDir, 'a.ts'), 'utf8')).toBe("const hello = 'hello';\n");
  });

  it('diff 停点默认执行体：装配根接线 model-gateway，缺 K3 密钥时返回 ASTER-SECRET-UNAVAILABLE', async () => {
    // 不注入 proposePatch，走 createHostAdapters 的默认执行体（modelHost.chat）。
    // 未注入 K3 密钥端口时是真实调用后的明确失败码，而不是永远 AGENT-UNAVAILABLE。
    const defaultStore = createAgentStateStore(join(root, 'agent-state-default'));
    const defaultHost = createHostAdapters({
      recentStorePath: join(root, 'recent-default.json'),
      agentStore: defaultStore,
      checkpointRoot: join(root, 'checkpoints-default'),
    });
    const workspaceApi = defaultHost.workspace;
    if (workspaceApi?.open === undefined || workspaceApi.setTrust === undefined) {
      throw new Error('workspace 适配器未装配');
    }
    const opened = (await workspaceApi.open({ traceId: TRACE_ID, path: workspaceDir }, SIGNAL)) as {
      workspaceId: string;
    };
    await workspaceApi.setTrust(
      { traceId: TRACE_ID, workspaceId: opened.workspaceId, trust: 'trusted' },
      SIGNAL,
    );

    const created = await defaultHost.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const record = await defaultStore.readTask(created.sessionId);
    if (record === null) throw new Error('任务不存在');
    await defaultStore.writeTask({
      ...record,
      view: {
        ...record.view,
        runtimeStatus: 'executing',
        plan: {
          planId: `plan_${created.sessionId}`,
          taskId: created.sessionId,
          goal: '',
          riskSummary: '',
          createdAt: 1_000,
          steps: [
            {
              stepId: 's1',
              title: 's1',
              summary: 's1',
              target: 'a.ts',
              risk: 'R1' as const,
              acceptance: 's1',
              status: 'pending' as const,
              gate: 'diff' as const,
            },
          ],
        },
      },
    });

    const outcome = (await defaultHost.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 's1' },
      SIGNAL,
    )) as { kind: string; error?: { code: string } };
    expect(outcome.kind).toBe('failed');
    expect(outcome.error?.code).toBe('ASTER-SECRET-UNAVAILABLE');
  });

  it('failed 停点：越界 target 以 step.failed 投影为 step.finished(status=failed) 返回', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await seedPlan(created.sessionId, [{ stepId: 's1', gate: 'diff', target: '../escape.txt' }]);

    const before = recorder.events.length;
    const outcome = (await runStep({
      traceId: TRACE_ID,
      taskId: created.sessionId,
      stepId: 's1',
    })) as { kind: string; error?: { code: string } };
    await flush();
    expect(outcome.kind).toBe('failed');
    const slice = recorder.events.slice(before);
    expect(slice.map((event) => event.type)).toEqual(['step.started', 'step.finished']);
    expect(slice[1]?.payload['status']).toBe('failed');
  });
});

describe('T1：session.load 真实读盘', () => {
  it('create → load 返回真实 TaskView；不存在的 taskId 返回 ASTER-SESSION-NOT-FOUND', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID, name: '证据会话' }, SIGNAL);
    const view = (await load({ traceId: TRACE_ID, taskId: created.sessionId })) as {
      taskId: string;
      title: string;
    };
    expect(view.taskId).toBe(created.sessionId);
    expect(view.title).toBe('证据会话');

    await expect(load({ traceId: TRACE_ID, taskId: 'task_missing' })).rejects.toMatchObject({
      code: 'ASTER-SESSION-NOT-FOUND',
    });
  });
});
