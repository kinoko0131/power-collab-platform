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
import { mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { SessionStatus } from '@aster/contracts';
import { createHostAdapters, type HostAdapters } from './index.js';
import { createJsonRecentProjectStore } from './recent-store.js';
import {
  MAX_PERSISTED_DESCRIPTORS,
  createJsonWorkspaceDescriptorStore,
  upsertDescriptorRecord,
} from './workspace-descriptor-store.js';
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

type WorkspaceHandlers = NonNullable<HostAdapters['workspace']> & {
  readonly open: NonNullable<NonNullable<HostAdapters['workspace']>['open']>;
  readonly setTrust: NonNullable<NonNullable<HostAdapters['workspace']>['setTrust']>;
};

/** project.list 同样是可选装配：测试里显式取用 */
function listProjectsOf(
  host: HostAdapters,
): NonNullable<NonNullable<HostAdapters['project']>['list']> {
  const list = host.project?.list;
  if (list === undefined) throw new Error('project 适配器未装配');
  return list;
}

/** workspace 端口是可选装配：测试里显式取用，避免把未装配当成空实现 */
function workspaceOf(host: HostAdapters): WorkspaceHandlers {
  const api = host.workspace;
  if (api?.open === undefined || api.setTrust === undefined) {
    throw new Error('workspace 适配器未装配');
  }
  return api as WorkspaceHandlers;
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
    await restarted.turns.send({ traceId: TRACE_ID, sessionId, content: '更新 a.txt' }, SIGNAL);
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
    expect(listed.items.map((item) => item.path)).toEqual([resolve(projectB), resolve(projectA)]);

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

describe('P8 补：descriptor 淘汰按引用而非纯时间', () => {
  it('超限时被会话引用的 descriptor 优先保留，只淘汰无引用且最旧的', () => {
    const base = 1_700_000_000_000;
    const records = Array.from({ length: MAX_PERSISTED_DESCRIPTORS }, (_, index) => ({
      workspaceId: `w${String(index).padStart(2, '0')}`,
      rootPath: `/tmp/project-${String(index)}`,
      openedAt: base + index,
    }));
    // w00 最旧但被会话引用；w01 次旧且无引用
    const next = upsertDescriptorRecord(
      records,
      { workspaceId: 'w-new', rootPath: '/tmp/project-new', openedAt: base + 100 },
      new Set(['w00']),
    );
    const ids = next.map((item) => item.workspaceId);
    expect(next).toHaveLength(MAX_PERSISTED_DESCRIPTORS);
    expect(ids).toContain('w00');
    expect(ids).not.toContain('w01');
    expect(ids).toContain('w-new');
  });
});

describe('P8 补：目录移动/改名后的重新绑定', () => {
  it('按新路径重新绑定：会话迁移、descriptor 的 rootPath 更新、旧记录清理，且新根可写', async () => {
    const dir = tempRoot('aster-p8-rebind-ok-');
    const fixture = await makeHostFixture(dir, 'const next = 1;');
    const sessionId = await completeOneTurn(fixture);

    const renamed = join(dir, 'renamed');
    await rename(fixture.projectDir, renamed);

    const rebound = (await workspaceOf(fixture.host).open(
      {
        traceId: TRACE_ID,
        path: renamed,
        rebindProjectId: fixture.projectId,
      },
      SIGNAL,
    )) as { workspaceId: string; rootPath: string };
    expect(rebound.workspaceId).not.toBe(fixture.projectId);
    expect(rebound.rootPath).toBe(resolve(renamed));

    // 会话归属已迁移到新根，不再挂在不存在的旧目录
    const sessions = await fixture.host.sessions.list(SIGNAL);
    expect(sessions.sessions.find((item) => item.id === sessionId)?.projectId).toBe(
      rebound.workspaceId,
    );
    const descriptors = JSON.parse(
      await readFile(join(dir, 'workspace-descriptors.json'), 'utf8'),
    ) as { workspaceId: string; rootPath: string }[];
    expect(descriptors.find((item) => item.workspaceId === fixture.projectId)).toBeUndefined();
    expect(descriptors.find((item) => item.workspaceId === rebound.workspaceId)?.rootPath).toBe(
      resolve(renamed),
    );

    // 新 descriptor 默认 restricted：显式信任后写入应落在新目录
    await workspaceOf(fixture.host).setTrust(
      {
        traceId: TRACE_ID,
        workspaceId: rebound.workspaceId,
        trust: 'trusted',
      },
      SIGNAL,
    );
    // 复位基线，否则确定性提案与磁盘相同会得到“无变更”
    await writeFile(join(renamed, 'a.txt'), "const hello = 'hello';\n", 'utf8');
    await fixture.host.turns.send({ traceId: TRACE_ID, sessionId, content: '更新 a.txt' }, SIGNAL);
    const outcome = (await fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; diff?: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');
    const diff = outcome.diff;
    if (diff === undefined) throw new Error('diff 缺失');
    await fixture.host.turns.applyDiff(
      {
        traceId: TRACE_ID,
        taskId: sessionId,
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
      },
      SIGNAL,
    );
    expect(await readFile(join(renamed, 'a.txt'), 'utf8')).toBe('const next = 1;\n');
  });

  it('候选目录不含会话引用文件时拒绝绑定，旧会话与旧 descriptor 都不改', async () => {
    const dir = tempRoot('aster-p8-rebind-fail-');
    const fixture = await makeHostFixture(dir, 'const next = 1;');
    const sessionId = await completeOneTurn(fixture);

    const other = join(dir, 'other');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'b.txt'), 'b\n', 'utf8');

    const thrown = (await workspaceOf(fixture.host)
      .open({ traceId: TRACE_ID, path: other, rebindProjectId: fixture.projectId }, SIGNAL)
      .then(
        () => null,
        (error: unknown) => error,
      )) as { code?: string; details?: { reason?: string } } | null;
    expect(thrown?.code).toBe('ASTER-FS-INVALID-ARGS');
    expect(thrown?.details?.reason).toBe('rebind_refs_not_found');

    const sessions = await fixture.host.sessions.list(SIGNAL);
    expect(sessions.sessions.find((item) => item.id === sessionId)?.projectId).toBe(
      fixture.projectId,
    );
    const descriptors = JSON.parse(
      await readFile(join(dir, 'workspace-descriptors.json'), 'utf8'),
    ) as { workspaceId: string }[];
    expect(descriptors.map((item) => item.workspaceId)).toEqual([fixture.projectId]);
  });

  it('旧 projectId 没有任何会话时拒绝重新绑定', async () => {
    const dir = tempRoot('aster-p8-rebind-unknown-');
    const fixture = await makeHostFixture(dir, 'const next = 1;');
    const other = join(dir, 'other');
    await mkdir(other, { recursive: true });

    const thrown = (await workspaceOf(fixture.host)
      .open({ traceId: TRACE_ID, path: other, rebindProjectId: 'f'.repeat(32) }, SIGNAL)
      .then(
        () => null,
        (error: unknown) => error,
      )) as { code?: string; details?: { reason?: string } } | null;
    expect(thrown?.code).toBe('ASTER-FS-INVALID-ARGS');
    expect(thrown?.details?.reason).toBe('rebind_project_unknown');
  });
});

describe('P8 补：project.list 与会话归属同一真实路径 ID', () => {
  it('经符号链接打开的项目，列表 ID 仍等于 workspace.open 的 workspaceId', async () => {
    const dir = tempRoot('aster-p8-symlink-');
    const fixture = await makeHostFixture(dir, 'const next = 1;');
    const link = join(dir, 'link-project');
    await symlink(fixture.projectDir, link, 'dir');

    const opened = (await workspaceOf(fixture.host).open(
      { traceId: TRACE_ID, path: link },
      SIGNAL,
    )) as { workspaceId: string };
    const listed = (await listProjectsOf(fixture.host)({ traceId: TRACE_ID }, SIGNAL)) as {
      projects: { id: string; path: string }[];
    };
    // 列表按 realpath 归一，避免符号链接路径算出另一个 ID 导致会话挂不回项目
    expect(listed.projects.find((item) => item.path === link)?.id).toBe(opened.workspaceId);
  });
});

describe('P8 补：重启后写入前的信任确认', () => {
  it('重开为 restricted 时写操作可见失败且磁盘不变；显式 setTrust 后才落盘', async () => {
    const dir = tempRoot('aster-p8-trust-gate-');
    const fixture = await makeHostFixture(dir, 'const next = 1;');
    const sessionId = await completeOneTurn(fixture);
    const filePath = join(fixture.projectDir, 'a.txt');
    const before = await readFile(filePath, 'utf8');

    const restarted = createHostAdapters({
      recentStorePath: fixture.recentPath,
      agentStateRoot: fixture.stateRoot,
      checkpointRoot: fixture.checkpointRoot,
      proposePatch: async () => ({ content: 'const next = 1;\n' }),
    });
    await restarted.turns.send({ traceId: TRACE_ID, sessionId, content: '更新 a.txt' }, SIGNAL);
    const blocked = (await restarted.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; error?: { code?: string } };
    expect(blocked.kind).toBe('failed');
    expect(blocked.error?.code).toBe('ASTER-WORKSPACE-UNTRUSTED');
    expect(await readFile(filePath, 'utf8')).toBe(before);

    // 等价于界面点“信任”后调用 workspace.setTrust：显式确认后才允许写入
    await workspaceOf(restarted).setTrust(
      {
        traceId: TRACE_ID,
        workspaceId: fixture.projectId,
        trust: 'trusted',
      },
      SIGNAL,
    );
    // 复位基线，否则确定性提案与磁盘相同会得到“无变更”
    await writeFile(filePath, "const hello = 'hello';\n", 'utf8');
    await restarted.turns.send({ traceId: TRACE_ID, sessionId, content: '更新 a.txt' }, SIGNAL);
    const outcome = (await restarted.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    )) as { kind: string; diff?: { diffId: string; checkpointId: string } };
    expect(outcome.kind).toBe('diff');
    const diff = outcome.diff;
    if (diff === undefined) throw new Error('diff 缺失');
    await restarted.turns.applyDiff(
      {
        traceId: TRACE_ID,
        taskId: sessionId,
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
      },
      SIGNAL,
    );
    expect(await readFile(filePath, 'utf8')).toBe('const next = 1;\n');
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
      // eslint-disable-next-line no-console -- 两次启动取证：外部按 P8_EVIDENCE_DIR 跑两次后读这两行 boot 日志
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
    // eslint-disable-next-line no-console -- 两次启动取证：外部按 P8_EVIDENCE_DIR 跑两次后读这两行 boot 日志
    console.log(
      `[P8-BOOT#2] phase=verify session=${record?.id} projectId=${record?.projectId} root=${restored?.root.realRootPath} status=${record?.status}`,
    );
    await restoredHost.dispose();
  });
});
