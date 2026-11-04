/**
 * P8 会话与项目收口实测。
 *
 * 覆盖四条验收线：
 * 1. 会话状态机：create→draft、send→running、回合完成→settled、异常→failed、可重开；
 * 2. 重启恢复：descriptor 根路径落盘，重启后按路径重开且不污染活动根；
 * 3. 最近项目：真实写入、路径规范化去重、删除后消失、空列表不造假；
 * 4. 两次进程启动日志：设置 P8_EVIDENCE_DIR 时第一次建态、第二次验态（由外部跑两次）。
 *
 * 作者：Sam（@sam）
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { SessionStatus } from '@aster/contracts';
import { createHostAdapters, type HostAdapters } from './index.js';
import { createJsonRecentProjectStore } from './recent-store.js';
import { createJsonWorkspaceDescriptorStore } from './workspace-descriptor-store.js';
import { createWorkspaceHost } from './workspace-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const SIGNAL = new AbortController().signal;

const roots: string[] = [];
function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true })));
});

interface HostFixture {
  readonly host: HostAdapters;
  readonly projectDir: string;
  readonly projectId: string;
  readonly recentPath: string;
  readonly stateRoot: string;
  readonly checkpointRoot: string;
}

/** 装配一个真实宿主：打开并信任工作区，返回可复用的路径 */
async function makeHostFixture(dir: string, instruction: string): Promise<HostFixture> {
  const projectDir = join(dir, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'a.txt'), "const hello = 'hello';\n", 'utf8');
  const recentPath = join(dir, 'recent-projects.json');
  const stateRoot = join(dir, 'agent-state');
  const checkpointRoot = join(dir, 'checkpoints');
  const host = createHostAdapters({
    recentStorePath: recentPath,
    agentStateRoot: stateRoot,
    checkpointRoot,
    proposePatch: async () => ({ content: `${instruction}\n` }),
  });
  const workspaceApi = host.workspace;
  if (workspaceApi?.open === undefined || workspaceApi.setTrust === undefined) {
    throw new Error('workspace 适配器未装配');
  }
  const opened = (await workspaceApi.open({ traceId: TRACE_ID, path: projectDir }, SIGNAL)) as {
    workspaceId: string;
  };
  await workspaceApi.setTrust(
    { traceId: TRACE_ID, workspaceId: opened.workspaceId, trust: 'trusted' },
    SIGNAL,
  );
  return {
    host,
    projectDir,
    projectId: opened.workspaceId,
    recentPath,
    stateRoot,
    checkpointRoot,
  };
}

async function listedStatus(host: HostAdapters, sessionId: string): Promise<SessionStatus> {
  const listed = await host.sessions.list(SIGNAL);
  const status = listed.sessions.find((item) => item.id === sessionId)?.status;
  if (status === undefined) throw new Error(`会话 ${sessionId} 未回传状态`);
  return status;
}

/** 建会话 → 发指令 → 产出 diff → 应用 → 回合按 turn.done 收尾 */
async function completeOneTurn(fixture: HostFixture): Promise<string> {
  const created = await fixture.host.sessions.create(
    { traceId: TRACE_ID, projectId: fixture.projectId },
    SIGNAL,
  );
  await fixture.host.turns.send(
    { traceId: TRACE_ID, sessionId: created.sessionId, content: '更新 a.txt' },
    SIGNAL,
  );
  const outcome = (await fixture.host.turns.runStep(
    { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
    SIGNAL,
  )) as { kind: string; diff?: { diffId: string; checkpointId: string } };
  expect(outcome.kind).toBe('diff');
  const diff = outcome.diff;
  if (diff === undefined) throw new Error('diff 缺失');
  await fixture.host.turns.applyDiff(
    {
      traceId: TRACE_ID,
      taskId: created.sessionId,
      diffId: diff.diffId,
      checkpointId: diff.checkpointId,
    },
    SIGNAL,
  );
  return created.sessionId;
}

describe('P8 会话状态机', () => {
  it('draft → running → settled，异常回合进入 failed，终态后可重开', async () => {
    const fixture = await makeHostFixture(tempRoot('aster-p8-status-'), 'const next = 1;');

    const created = await fixture.host.sessions.create(
      { traceId: TRACE_ID, projectId: fixture.projectId },
      SIGNAL,
    );
    expect(await listedStatus(fixture.host, created.sessionId)).toBe('draft');

    await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '更新 a.txt' },
      SIGNAL,
    );
    expect(await listedStatus(fixture.host, created.sessionId)).toBe('running');

    const outcome = (await fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; diff?: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');
    const diff = outcome.diff;
    if (diff === undefined) throw new Error('diff 缺失');
    await fixture.host.turns.applyDiff(
      {
        traceId: TRACE_ID,
        taskId: created.sessionId,
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
      },
      SIGNAL,
    );
    // 回合完成 = turn.done：列表必须回传 settled，不再是恒定草稿
    expect(await listedStatus(fixture.host, created.sessionId)).toBe('settled');

    // 终态后可重开：再次发送进入新的 running 回合
    const reopened = await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '再次更新 a.txt' },
      SIGNAL,
    );
    expect(reopened.turnId).not.toBe('');
    expect(await listedStatus(fixture.host, created.sessionId)).toBe('running');
  });

  it('没有任何可见产出的回合以 failed 收尾', async () => {
    const fixture = await makeHostFixture(tempRoot('aster-p8-failed-'), 'unused');
    const created = await fixture.host.sessions.create(
      { traceId: TRACE_ID, projectId: fixture.projectId },
      SIGNAL,
    );
    await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: '只回答，不改文件' },
      SIGNAL,
    );
    const outcome = (await fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; error?: { code: string } };
    expect(outcome.kind).toBe('failed');
    expect(outcome.error?.code).toBe('ASTER-NOT-EXECUTED');
    expect(await listedStatus(fixture.host, created.sessionId)).toBe('failed');
  });
});

describe('P8 重启恢复会话归属与工作区根', () => {
  it('descriptor 根路径落盘后可按路径重开；重开根不成为活动根，写入仍要求信任', async () => {
    const dir = tempRoot('aster-p8-restore-');
    const projectDir = join(dir, 'project');
    await mkdir(projectDir, { recursive: true });
    const realProject = await realpath(projectDir);
    const recentPath = join(dir, 'recent-projects.json');
    const descriptorPath = join(dir, 'workspace-descriptors.json');

    const first = createWorkspaceHost({
      store: createJsonRecentProjectStore(recentPath),
      descriptors: createJsonWorkspaceDescriptorStore(descriptorPath),
    });
    const opened = (await first.workspace.open({
      traceId: TRACE_ID,
      path: projectDir,
    })) as { workspaceId: string };
    await first.dispose();

    // 模拟进程重启：全新 registry / 同一份落盘
    const second = createWorkspaceHost({
      store: createJsonRecentProjectStore(recentPath),
      descriptors: createJsonWorkspaceDescriptorStore(descriptorPath),
    });
    const restored = await second.restoreProjectWorkspace(opened.workspaceId);
    expect(restored).not.toBeNull();
    expect(restored?.root.realRootPath).toBe(realProject);
    // 重开默认 restricted：未确认信任前不可写
    expect(restored?.trustState).toBe('restricted');
    // 关键：重开根不得被当成活动根，否则后续回合会“偷偷”落到旧目录
    expect(second.activeWorkspace()).toBeNull();

    const trusted = (await second.workspace.setTrust({
      traceId: TRACE_ID,
      workspaceId: opened.workspaceId,
      trust: 'trusted',
    })) as { trustState: string };
    expect(trusted.trustState).toBe('trusted');
    await second.dispose();
  });

  it('重启后带 projectId 的会话按持久化根解析，找不到时拒绝而不是回落活动根', async () => {
    const dir = tempRoot('aster-p8-session-root-');
    const fixture = await makeHostFixture(dir, 'const next = 1;');
    const sessionId = await completeOneTurn(fixture);

    // 截断 descriptor 落盘，模拟根记录丢失
    const descriptorPath = join(dir, 'workspace-descriptors.json');
    const records = JSON.parse(await readFile(descriptorPath, 'utf8')) as unknown[];
    expect(records).toHaveLength(1);
    await writeFile(descriptorPath, '[]', 'utf8');

    const restarted = createHostAdapters({
      recentStorePath: fixture.recentPath,
      agentStateRoot: fixture.stateRoot,
      checkpointRoot: fixture.checkpointRoot,
    });
    const sessions = await restarted.sessions.list(SIGNAL);
    const record = sessions.sessions.find((item) => item.id === sessionId);
    expect(record?.projectId).toBe(fixture.projectId);
    expect(record?.status).toBe('settled');

    // 会话仍有归属但根不可还原：send 仍可产计划，runStep 必须报“不可还原”，不回落活动根
    await restarted.turns.send(
      { traceId: TRACE_ID, sessionId, content: '更新 a.txt' },
      SIGNAL,
    );
    expect(await listedStatus(restarted, sessionId)).toBe('running');
    const outcome = (await restarted.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; error?: { code: string } };
    expect(outcome.kind).toBe('failed');
    expect(outcome.error?.code).toBe('ASTER-AGENT-UNAVAILABLE');
  });
});

describe('P8 最近项目真实写入与去重', () => {
  it('同一路径重复打开只保留一条；删除后消失；空列表为空', async () => {
    const dir = tempRoot('aster-p8-recent-');
    const projectA = join(dir, 'alpha');
    const projectB = join(dir, 'beta');
    await mkdir(projectA, { recursive: true });
    await mkdir(projectB, { recursive: true });
    const recentPath = join(dir, 'recent-projects.json');
    // 稳定的单调时钟，避免同一毫秒打开时按路径排序掩盖“最近优先”
    let clock = 1_700_000_000_000;
    const host = createWorkspaceHost({
      store: createJsonRecentProjectStore(recentPath),
      now: () => (clock += 1_000),
    });
    const workspaceApi = host.workspace;
    if (workspaceApi?.listRecent === undefined || workspaceApi.removeRecent === undefined) {
      throw new Error('workspace 适配器未装配');
    }

    await workspaceApi.open({ traceId: TRACE_ID, path: projectA });
    await workspaceApi.open({ traceId: TRACE_ID, path: join(projectA, '.') });
    // 确认写入真实文件，而不是只留在内存
    const persisted = JSON.parse(await readFile(recentPath, 'utf8')) as unknown[];
    expect(persisted).toHaveLength(1);

    let listed = (await workspaceApi.listRecent({ traceId: TRACE_ID })) as {
      items: readonly { path: string }[];
    };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.path).toBe(resolve(projectA));

    await workspaceApi.open({ traceId: TRACE_ID, path: projectB });
    listed = (await workspaceApi.listRecent({ traceId: TRACE_ID })) as typeof listed;
    expect(listed.items.map((item) => item.path)).toEqual([
      resolve(projectB),
      resolve(projectA),
    ]);

    await workspaceApi.removeRecent({ traceId: TRACE_ID, path: projectA });
    listed = (await workspaceApi.listRecent({ traceId: TRACE_ID })) as typeof listed;
    expect(listed.items.map((item) => item.path)).toEqual([resolve(projectB)]);

    await workspaceApi.removeRecent({ traceId: TRACE_ID, path: projectB });
    listed = (await workspaceApi.listRecent({ traceId: TRACE_ID })) as typeof listed;
    expect(listed.items).toEqual([]);
    expect(JSON.parse(await readFile(recentPath, 'utf8')) as unknown[]).toEqual([]);
    await host.dispose();
  });
});

describe('P8 两次启动日志', () => {
  const evidenceDir = process.env['P8_EVIDENCE_DIR'];
  const stateFile = 'p8-restart-state.json';

  it('第一次建态、第二次按落盘恢复（用同一 P8_EVIDENCE_DIR 跑两次即得到两行 boot 日志）', async () => {
    const dir = evidenceDir ?? tempRoot('aster-p8-boot-');
    await mkdir(dir, { recursive: true });
    const statePath = join(dir, stateFile);

    if (!existsSync(statePath)) {
      // 第一次启动：建工作区、建会话、跑完一回合
      const fixture = await makeHostFixture(dir, 'const next = 1;');
      const sessionId = await completeOneTurn(fixture);
      const status = await listedStatus(fixture.host, sessionId);
      expect(status).toBe('settled');
      await writeFile(
        statePath,
        JSON.stringify(
          {
            sessionId,
            projectId: fixture.projectId,
            projectPath: fixture.projectDir,
            realProjectPath: await realpath(fixture.projectDir),
          },
          null,
          2,
        ),
        'utf8',
      );
      console.log(
        `[P8-BOOT#1] phase=create session=${sessionId} projectId=${fixture.projectId} root=${await realpath(fixture.projectDir)} status=${status}`,
      );
      return;
    }

    // 第二次启动：只读落盘恢复
    const saved = JSON.parse(await readFile(statePath, 'utf8')) as {
      sessionId: string;
      projectId: string;
      projectPath: string;
      realProjectPath: string;
    };
    const host = createHostAdapters({
      recentStorePath: join(dir, 'recent-projects.json'),
      agentStateRoot: join(dir, 'agent-state'),
      checkpointRoot: join(dir, 'checkpoints'),
    });
    const sessions = await host.sessions.list(SIGNAL);
    const record = sessions.sessions.find((item) => item.id === saved.sessionId);
    expect(record?.projectId).toBe(saved.projectId);
    expect(record?.status).toBe('settled');

    const restoredHost = createWorkspaceHost({
      store: createJsonRecentProjectStore(join(dir, 'recent-projects.json')),
      descriptors: createJsonWorkspaceDescriptorStore(join(dir, 'workspace-descriptors.json')),
    });
    const restored = await restoredHost.restoreProjectWorkspace(saved.projectId);
    expect(restored?.root.realRootPath).toBe(saved.realProjectPath);
    expect(restoredHost.activeWorkspace()).toBeNull();
    console.log(
      `[P8-BOOT#2] phase=verify session=${record?.id} projectId=${record?.projectId} root=${restored?.root.realRootPath} status=${record?.status}`,
    );
    await restoredHost.dispose();
  });
});
