/**
 * 核心执行链路实测（spec/54）。
 *
 * 断言不是“通道存在”，而是“真能用”：
 * - ToolBus 实例化后 fs.write_file 的越界拒绝、基线与补丁冲突拒绝、原子写；
 * - 回合闭环：send 产计划 → runStep 产 diff（含 before/after/unified）→ apply 落盘 → revert 字节一致；
 * - session.create 的 projectId 由主进程落库且重开存储仍在。
 *
 * 作者：Sam（@sam）
 */
import { mkdtempSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckpointStore, sha256Text } from '@aster/agent-runtime';
import { AGENT_EVENTS_CHANNEL, type AgentPushEvent } from '@aster/contracts';
import { AgentEventHub } from '../agent/event-hub.js';
import { createAgentStateStore } from '../host/agent-state-store.js';
import { createTaskToolRuntime, type ToolPlanView } from '../host/agent-tools.js';
import { createHostAdapters, type HostAdapters } from '../host/index.js';
import { createSessionHost } from '../host/session-host.js';

const runFile = promisify(execFile);

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const SIGNAL = new AbortController().signal;

const PLAN: ToolPlanView = {
  planId: 'plan_test',
  goal: '编辑 a.txt',
  steps: [
    {
      stepId: 'step_01',
      title: '更新目标文件',
      summary: '整文件原子替换',
      target: 'a.txt',
      risk: 'R1',
      acceptance: '内容按指令更新',
      gate: 'diff',
    },
  ],
};

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'aster-exec-chain-'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** 工具级夹具：独立工作区 + 真实 checkpoint，运行时可复用 */
async function makeRuntime(dirName: string) {
  const workspaceDir = join(root, dirName, 'workspace');
  const checkpointDir = join(root, dirName, 'checkpoints');
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, 'a.txt'), "const hello = 'hello';\n", 'utf8');
  // macOS 的 /tmp 是指向 /private/tmp 的符号链接：夹具必须用真实路径，等价于 workspace-host 的 realRootPath
  const realWorkspaceDir = await realpath(workspaceDir);
  const workspace = { rootPath: realWorkspaceDir, realRootPath: realWorkspaceDir };
  const now = () => 1_700_000_000_000;
  const checkpoints = new CheckpointStore({
    workspaceRoot: realWorkspaceDir,
    checkpointRoot: checkpointDir,
    now,
  });
  const manifest = await checkpoints.create({
    taskId: 'task_test',
    trigger: 'propose_patch',
    message: 'step:step_01',
    paths: ['a.txt'],
  });
  const runtime = createTaskToolRuntime({
    workspace,
    checkpoints,
    taskId: 'task_test',
    sessionId: 'sess_test',
    now,
  });
  const writeFileWith = (path: string, content: string, baselineSha256: string | null) =>
    runtime.writeFile({
      path,
      content,
      baselineSha256,
      checkpointId: manifest.checkpointId,
      plan: PLAN,
      stepId: 'step_01',
      traceId: TRACE_ID,
      signal: SIGNAL,
    });
  return { workspaceDir, checkpoints, runtime, manifest, writeFileWith };
}

describe('ToolBus：工作区根是唯一信任边界', () => {
  it('父目录穿越与根外绝对路径均返回结构化 ASTER-FS-OUTSIDE-WORKSPACE', async () => {
    const { workspaceDir, writeFileWith } = await makeRuntime('escape');
    for (const path of ['../escape.txt', '/tmp/aster-escape.txt']) {
      const result = await writeFileWith(path, 'x\n', null);
      expect(result.status).not.toBe('ok');
      expect(result.error?.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
    // 越界内容不得出现在工作区内或根外
    await expect(readFile(join(root, 'escape', 'escape.txt'), 'utf8')).rejects.toThrow();
    expect(await readdir(workspaceDir)).toEqual(['a.txt']);
  });

  it('符号链接逃逸返回 ASTER-FS-OUTSIDE-WORKSPACE', async () => {
    const { workspaceDir, writeFileWith } = await makeRuntime('symlink');
    const outside = join(root, 'symlink', 'outside');
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(workspaceDir, 'link'));
    const result = await writeFileWith('link/evil.txt', 'x\n', null);
    expect(result.status).not.toBe('ok');
    expect(result.error?.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    await expect(readFile(join(outside, 'evil.txt'), 'utf8')).rejects.toThrow();
  });

  it('基线漂移拒绝写入（ASTER-FS-CHANGED），磁盘保持外部修改后的内容', async () => {
    const { workspaceDir, writeFileWith } = await makeRuntime('drift');
    await writeFile(join(workspaceDir, 'a.txt'), "const hello = '外部改动';\n", 'utf8');
    const result = await writeFileWith(
      'a.txt',
      "const hello = 'hello world';\n",
      sha256Text("const hello = 'hello';\n"),
    );
    expect(result.status).not.toBe('ok');
    expect(result.error?.code).toBe('ASTER-FS-CHANGED');
    expect(await readFile(join(workspaceDir, 'a.txt'), 'utf8')).toBe("const hello = '外部改动';\n");
  });

  it('直接构造 fs.apply_patch 绕过清单也被主进程拒（ASTER-FS-PERMISSION），文件不变', async () => {
    const { workspaceDir, runtime, manifest } = await makeRuntime('patch-conflict');
    const result = await runtime.call({
      tool: 'fs.apply_patch',
      args: {
        path: 'a.txt',
        edits: [{ find: '不存在的片段', replace: 'x' }],
        checkpointId: manifest.checkpointId,
        dryRun: false,
      },
      plan: PLAN,
      stepId: 'step_01',
      traceId: TRACE_ID,
      approved: true,
      signal: SIGNAL,
    });
    expect(result.status).toBe('denied');
    expect(result.error?.code).toBe('ASTER-FS-PERMISSION');
    expect(result.error?.details).toMatchObject({ reason: 'model_write_forbidden' });
    expect(await readFile(join(workspaceDir, 'a.txt'), 'utf8')).toBe("const hello = 'hello';\n");
  });

  it('原子写：内容与 sha 一致，目录内不残留临时文件', async () => {
    const { workspaceDir, writeFileWith } = await makeRuntime('atomic');
    const next = "const hello = 'hello world';\n";
    const result = await writeFileWith('a.txt', next, sha256Text("const hello = 'hello';\n"));
    expect(result.status).toBe('ok');
    expect(await readFile(join(workspaceDir, 'a.txt'), 'utf8')).toBe(next);
    expect((result.output as { sha256: string }).sha256).toBe(sha256Text(next));
    expect(await readdir(workspaceDir)).toEqual(['a.txt']);
  });
});

describe('会话级工作区解析：projectId 优先，活动根仅回落', () => {
  let host2: HostAdapters;
  let dirA: string;
  let dirB: string;

  beforeAll(async () => {
    dirA = join(root, 'scope-a', 'workspace');
    dirB = join(root, 'scope-b', 'workspace');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });
    await writeFile(join(dirA, 'a.txt'), "const hello = 'A';\n", 'utf8');
    await writeFile(join(dirB, 'a.txt'), "const hello = 'B';\n", 'utf8');
    host2 = createHostAdapters({
      recentStorePath: join(root, 'scope', 'recent-projects.json'),
      agentStateRoot: join(root, 'scope', 'agent-state'),
      checkpointRoot: join(root, 'scope', 'checkpoints'),
      // 假模型网关：基于传入 baseline 生成新内容，便于区分两个工作区
      proposePatch: async (input) => ({ content: input.baseline.replace('hello', 'hello world') }),
    });
  });

  it('同一进程两个 projectId 的会话各自 apply 到各自根，不串台', async () => {
    const workspaceApi = host2.workspace;
    if (workspaceApi?.open === undefined || workspaceApi.setTrust === undefined) {
      throw new Error('workspace 适配器未装配');
    }
    const openedA = (await workspaceApi.open({ traceId: TRACE_ID, path: dirA }, SIGNAL)) as {
      workspaceId: string;
    };
    await workspaceApi.setTrust(
      { traceId: TRACE_ID, workspaceId: openedA.workspaceId, trust: 'trusted' },
      SIGNAL,
    );
    const openedB = (await workspaceApi.open({ traceId: TRACE_ID, path: dirB }, SIGNAL)) as {
      workspaceId: string;
    };
    await workspaceApi.setTrust(
      { traceId: TRACE_ID, workspaceId: openedB.workspaceId, trust: 'trusted' },
      SIGNAL,
    );

    async function runSession(projectId: string): Promise<void> {
      const created = await host2.sessions.create({ traceId: TRACE_ID, projectId }, SIGNAL);
      await host2.turns.send(
        { traceId: TRACE_ID, sessionId: created.sessionId, content: '更新 a.txt' },
        SIGNAL,
      );
      const outcome = (await host2.turns.runStep(
        { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
        SIGNAL,
      )) as { kind: string; diff?: { diffId: string; checkpointId: string } };
      expect(outcome.kind).toBe('diff');
      const diff = outcome.diff;
      if (diff === undefined) throw new Error('diff 缺失');
      await host2.turns.applyDiff(
        {
          traceId: TRACE_ID,
          taskId: created.sessionId,
          diffId: diff.diffId,
          checkpointId: diff.checkpointId,
        },
        SIGNAL,
      );
    }

    // 先 A 后 B：活动工作区（最近打开）是 B，A 会话必须仍写 A 根
    await runSession(openedA.workspaceId);
    expect(await readFile(join(dirA, 'a.txt'), 'utf8')).toBe("const hello world = 'A';\n");
    expect(await readFile(join(dirB, 'a.txt'), 'utf8')).toBe("const hello = 'B';\n");

    await runSession(openedB.workspaceId);
    expect(await readFile(join(dirB, 'a.txt'), 'utf8')).toBe("const hello world = 'B';\n");
    expect(await readFile(join(dirA, 'a.txt'), 'utf8')).toBe("const hello world = 'A';\n");
  });
});

describe('回合闭环：plan → diff → apply → revert', () => {
  let host: HostAdapters;
  let recorder: { events: AgentPushEvent[] };
  let workspaceDir: string;
  let projectId: string;
  let stateDir: string;

  beforeAll(async () => {
    workspaceDir = join(root, 'e2e', 'workspace');
    stateDir = join(root, 'e2e', 'agent-state');
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(join(workspaceDir, 'a.txt'), "const hello = 'hello';\n", 'utf8');
    const hub = new AgentEventHub({});
    recorder = { events: [] };
    hub.subscribe({
      send: (channel, payload) => {
        if (channel === AGENT_EVENTS_CHANNEL) recorder.events.push(payload as AgentPushEvent);
      },
      isDestroyed: () => false,
    });
    host = createHostAdapters({
      recentStorePath: join(root, 'e2e', 'recent-projects.json'),
      agentStateRoot: stateDir,
      checkpointRoot: join(root, 'e2e', 'checkpoints'),
      events: hub,
      // 假模型网关：返回修改后的整文件内容（等价于携带补丁的模型响应）
      proposePatch: async () => ({ content: "const hello = 'hello world';\n" }),
    });
    const workspaceApi = host.workspace;
    if (workspaceApi?.open === undefined || workspaceApi.setTrust === undefined) {
      throw new Error('workspace 适配器未装配');
    }
    const opened = (await workspaceApi.open({ traceId: TRACE_ID, path: workspaceDir }, SIGNAL)) as {
      workspaceId: string;
    };
    projectId = opened.workspaceId;
    await workspaceApi.setTrust(
      { traceId: TRACE_ID, workspaceId: projectId, trust: 'trusted' },
      SIGNAL,
    );
  });

  it('send 产出真实计划；runStep 不再返回 plan_missing，并给出可审阅 diff', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await host.turns.send(
      {
        traceId: TRACE_ID,
        sessionId: created.sessionId,
        content: '把 a.txt 的 hello 改成 hello world',
      },
      SIGNAL,
    );
    const planEvent = recorder.events.find((event) => event.type === 'plan.proposed');
    expect(planEvent?.payload['steps']).toMatchObject([
      { stepId: 'step_01', target: 'a.txt', gate: 'diff' },
    ]);

    const outcome = (await host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as {
      kind: string;
      error?: { code: string };
      diff?: { diffId: string; checkpointId: string };
    };
    expect(outcome.kind).toBe('diff');
    expect(outcome.error).toBeUndefined();

    const diffEvent = recorder.events.at(-1);
    expect(diffEvent?.type).toBe('tool.result');
    const payload = diffEvent?.payload as Record<string, unknown>;
    expect(payload['diffId']).toBe(outcome.diff?.diffId);
    expect(payload['checkpointId']).toBe(outcome.diff?.checkpointId);
    expect(payload['files']).toMatchObject([
      {
        path: 'a.txt',
        status: 'modified',
        before: "const hello = 'hello';\n",
        after: "const hello = 'hello world';\n",
      },
    ]);
    expect(payload['stats']).toEqual({ files: 1, additions: 1, deletions: 1 });
    expect(payload['unified']).toContain("-const hello = 'hello';");
    expect(payload['unified']).toContain("+const hello = 'hello world';");

    const diff = outcome.diff;
    if (diff === undefined) throw new Error('diff 缺失');
    await host.turns.applyDiff(
      {
        traceId: TRACE_ID,
        taskId: created.sessionId,
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
      },
      SIGNAL,
    );
    expect(await readFile(join(workspaceDir, 'a.txt'), 'utf8')).toBe(
      "const hello = 'hello world';\n",
    );
    // apply 也投影为 tool.result，工具名为 fs.write_file
    expect(
      recorder.events.filter((event) => event.type === 'tool.result').at(-1)?.payload['toolName'],
    ).toBe('fs.write_file');

    await host.turns.revertDiff(
      {
        traceId: TRACE_ID,
        taskId: created.sessionId,
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
      },
      SIGNAL,
    );
    const reverted = await readFile(join(workspaceDir, 'a.txt'));
    expect(reverted.equals(Buffer.from("const hello = 'hello';\n", 'utf8'))).toBe(true);
  });

  it('diff 提案后文件被外部改动：apply 拒绝（ASTER-FS-CHANGED）且不覆盖', async () => {
    await writeFile(join(workspaceDir, 'a.txt'), "const hello = 'hello';\n", 'utf8');
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '更新 a.txt' },
      SIGNAL,
    );
    const outcome = (await host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; diff?: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');

    const external = "const hello = '外部改动';\n";
    await writeFile(join(workspaceDir, 'a.txt'), external, 'utf8');
    const diff = outcome.diff;
    if (diff === undefined) throw new Error('diff 缺失');
    await expect(
      host.turns.applyDiff(
        {
          traceId: TRACE_ID,
          taskId: created.sessionId,
          diffId: diff.diffId,
          checkpointId: diff.checkpointId,
        },
        SIGNAL,
      ),
    ).rejects.toMatchObject({ code: 'ASTER-FS-CHANGED' });
    expect(await readFile(join(workspaceDir, 'a.txt'), 'utf8')).toBe(external);
  });

  it('session.create 落库 projectId：与 workspace.open 的 workspaceId 一致，重开存储仍在', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const sessions = await createAgentStateStore(stateDir).readSessions();
    const record = sessions.find((item) => item.id === created.sessionId);
    expect(record?.projectId).toBe(projectId);

    // 模拟重启：新进程用同一目录重建存储
    const reopened = await createAgentStateStore(stateDir).readSessions();
    expect(reopened.find((item) => item.id === created.sessionId)?.projectId).toBe(projectId);
  });

  it('session.list 回传 projectId：显式值与落库一致，重建存储后仍一致', async () => {
    const created = await host.sessions.create(
      { traceId: TRACE_ID, projectId: 'proj_list_scope' },
      SIGNAL,
    );
    const listed = await host.sessions.list(SIGNAL);
    expect(listed.sessions.find((item) => item.id === created.sessionId)?.projectId).toBe(
      'proj_list_scope',
    );

    // 全新存储实例读同一目录，证明值来自落盘而不是进程内存
    const reopened = createSessionHost({ store: createAgentStateStore(stateDir) });
    const again = await reopened.list(SIGNAL);
    expect(again.sessions.find((item) => item.id === created.sessionId)?.projectId).toBe(
      'proj_list_scope',
    );
  });
});

describe('多块 diff：最小 hunk 且 unified 可被标准 patch 解析', () => {
  const BASE = `${Array.from({ length: 14 }, (_, index) => `line_${index + 1}`).join('\n')}\n`;
  const NEXT = `${Array.from({ length: 14 }, (_, index) =>
    index === 1 ? 'line_2 changed' : index === 12 ? 'line_13 changed' : `line_${index + 1}`,
  ).join('\n')}\n`;
  let workspaceDir: string;
  let host: HostAdapters;
  let recorder: { events: AgentPushEvent[] };

  beforeAll(async () => {
    workspaceDir = join(root, 'minimal-hunks', 'workspace');
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(join(workspaceDir, 'm.txt'), BASE, 'utf8');
    const hub = new AgentEventHub({});
    recorder = { events: [] };
    hub.subscribe({
      send: (channel, payload) => {
        if (channel === AGENT_EVENTS_CHANNEL) recorder.events.push(payload as AgentPushEvent);
      },
      isDestroyed: () => false,
    });
    host = createHostAdapters({
      recentStorePath: join(root, 'minimal-hunks', 'recent-projects.json'),
      agentStateRoot: join(root, 'minimal-hunks', 'agent-state'),
      checkpointRoot: join(root, 'minimal-hunks', 'checkpoints'),
      events: hub,
      proposePatch: async () => ({ content: NEXT }),
    });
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

  it('两块改动 = +2/−2、两个 hunk；patch --dry-run 解析通过，apply 后磁盘为预期内容', async () => {
    const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '更新 m.txt' },
      SIGNAL,
    );
    const outcome = (await host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as {
      kind: string;
      diff?: {
        diffId: string;
        checkpointId: string;
        files: readonly {
          additions: number;
          deletions: number;
          hunks: readonly unknown[];
        }[];
      };
    };
    expect(outcome.kind).toBe('diff');
    const diff = outcome.diff;
    if (diff === undefined) throw new Error('diff 缺失');
    const file = diff.files[0];
    if (file === undefined) throw new Error('diff 文件缺失');
    expect(file.additions).toBe(2);
    expect(file.deletions).toBe(2);
    expect(file.hunks).toHaveLength(2);

    const payload = recorder.events.filter((event) => event.type === 'tool.result').at(-1)
      ?.payload as Record<string, unknown>;
    expect(payload['stats']).toEqual({ files: 1, additions: 2, deletions: 2 });
    const unified = payload['unified'];
    if (typeof unified !== 'string') throw new Error('unified 缺失');

    // 交给系统 patch 解析（不是自己解析自己的返回值），dry-run 成功才说明 hunk 头与上下文合法
    const patchFile = join(root, 'minimal-hunks', 'm.patch');
    await writeFile(patchFile, `${unified}\n`, 'utf8');
    await runFile('patch', ['--dry-run', '-p1', '-f', '-i', patchFile], { cwd: workspaceDir });

    await host.turns.applyDiff(
      {
        traceId: TRACE_ID,
        taskId: created.sessionId,
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
      },
      SIGNAL,
    );
    expect(await readFile(join(workspaceDir, 'm.txt'), 'utf8')).toBe(NEXT);
  });
});
