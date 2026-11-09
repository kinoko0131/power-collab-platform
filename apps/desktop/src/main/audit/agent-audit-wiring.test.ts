/** M4-T11：真实宿主回合、应用与桌面导出使用同一条持久审计链。作者：Sam（@sam） */
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentPushEvent } from '@aster/contracts';
import type { AgentEvent } from '@aster/agent-runtime';
import type { Transport } from '@aster/model-provider';
import { AgentEventHub } from '../agent/event-hub.js';
import { createHostAdapters, type HostAdapters } from '../host/index.js';
import { createAgentAuditEventSink, resetAgentAuditCounters } from './agent-event-sink.js';
import { appendChainedJsonl, exportAuditBundle, verifyAuditFile } from './local-audit.js';
import { createDesktopAuditSources } from './paths.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const SIGNAL = new AbortController().signal;
const BEFORE = 'export const answer = 41;\n';
const AFTER = 'export const answer = 42;\n';
let root = '';
let userData = '';
let workspace = '';
let agentFile = '';
const hosts: HostAdapters[] = [];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pc-audit-wiring-')));
  userData = join(root, 'user-data');
  workspace = join(root, 'private-workspace');
  agentFile = join(userData, 'audit', 'agent-events.jsonl');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'guarded.ts'), BEFORE);
});

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
  resetAgentAuditCounters(agentFile);
  await rm(root, { recursive: true, force: true });
});

function frame(delta: unknown, finish: string | null): Uint8Array {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
  );
}

/** 只替换传输层：工具选择经真实 SSE 解析及 host 工具循环，不直接调用 runtime。 */
function toolTransport(tool: string, args: Readonly<Record<string, unknown>>): Transport {
  let round = 0;
  return {
    async open() {
      round += 1;
      const chunks =
        round === 1
          ? [
              frame(
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_audit',
                      type: 'function',
                      function: { name: tool, arguments: JSON.stringify(args) },
                    },
                  ],
                },
                'tool_calls',
              ),
            ]
          : [frame({ content: '已处理。' }, 'stop')];
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* () {
          for (const chunk of chunks) yield chunk;
          yield new TextEncoder().encode('data: [DONE]\n\n');
        })(),
        text: async () => '',
      };
    },
  };
}

function hostFor(transport: Transport, events: AgentPushEvent[] = []): HostAdapters {
  const hub = new AgentEventHub({});
  hub.subscribe({
    send: (_channel, payload) => events.push(payload as AgentPushEvent),
    isDestroyed: () => false,
  });
  const host = createHostAdapters({
    recentStorePath: join(userData, 'recent-projects.json'),
    events: hub,
    model: {
      transport,
      settings: {
        list: () => [
          {
            endpointId: 'audit-local',
            label: '审计传输',
            provider: 'openai-compatible',
            baseUrl: 'http://127.0.0.1:9123/v1',
            model: 'audit-model',
            enabled: true,
          },
        ],
        resolveSecret: async () => 'test-credential',
        getPreferences: async () => ({ modelId: 'audit-local' }),
      },
    },
  });
  hosts.push(host);
  return host;
}

async function openWorkspace(host: HostAdapters): Promise<void> {
  const api = host.workspace;
  if (api?.open === undefined || api.setTrust === undefined) throw new Error('工作区端口缺失');
  const opened = (await api.open({ traceId: TRACE_ID, path: workspace }, SIGNAL)) as {
    workspaceId: string;
  };
  await api.setTrust(
    { traceId: TRACE_ID, workspaceId: opened.workspaceId, trust: 'trusted' },
    SIGNAL,
  );
}

async function chat(host: HostAdapters, sessionId: string, turnId: string): Promise<void> {
  const result = await host.model.chat(
    {
      traceId: TRACE_ID,
      sessionId,
      turnId,
      messages: [{ role: 'user', content: [{ type: 'text', text: '检查 guarded.ts' }] }],
    },
    SIGNAL,
  );
  expect(result.finishReason).toBe('stop');
}

async function start(tool: string, args: Readonly<Record<string, unknown>>) {
  const events: AgentPushEvent[] = [];
  const host = hostFor(toolTransport(tool, args), events);
  await openWorkspace(host);
  const session = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
  const turn = await host.turns.send(
    { traceId: TRACE_ID, sessionId: session.sessionId, content: '更新 guarded.ts' },
    SIGNAL,
  );
  await chat(host, session.sessionId, turn.turnId);
  return { host, events, sessionId: session.sessionId, turnId: turn.turnId };
}

async function applyProposal(input: Awaited<ReturnType<typeof start>>): Promise<void> {
  const proposal = input.events.find(
    (event) => event.type === 'tool.result' && event.payload['toolName'] === 'fs.propose_patch',
  );
  expect(proposal).toBeDefined();
  await input.host.turns.applyDiff(
    {
      traceId: TRACE_ID,
      taskId: input.sessionId,
      diffId: String(proposal?.payload['diffId']),
      checkpointId: String(proposal?.payload['checkpointId']),
    },
    SIGNAL,
  );
}

async function seedDesktopSources() {
  await start('fs.read_file', { path: 'guarded.ts' });
  const sources = createDesktopAuditSources(userData);
  for (const source of sources.filter((source) => source.label !== 'agent')) {
    for (let index = 0; index < 3; index += 1) {
      appendChainedJsonl(source.path, { eventId: `audit_${index}`, type: 'audit.test' });
    }
  }
  return sources;
}

function prototypeEvent(payload: AgentEvent['payload']): AgentEvent {
  return {
    eventId: 'evt_proto',
    taskId: 'task_proto',
    seq: 1,
    type: 'tool.result',
    createdAt: 1,
    visibility: 'internal',
    payload,
  };
}

describe('桌面默认审计接线', () => {
  it('真实回合和用户 apply 均写 userData 链，冷实例续写同一任务序号', async () => {
    const input = await start('fs.propose_patch', {
      path: 'guarded.ts',
      edits: [{ find: 'answer = 41', replace: 'answer = 42' }],
    });
    expect(await readFile(join(workspace, 'guarded.ts'), 'utf8')).toBe(BEFORE);
    const before = verifyAuditFile(agentFile);
    expect(before.total).toBeGreaterThan(0);
    expect(before.valid).toBe(true);
    await applyProposal(input);
    expect(await readFile(join(workspace, 'guarded.ts'), 'utf8')).toBe(AFTER);
    const applied = verifyAuditFile(agentFile);
    expect(
      applied.records.some(
        (record) =>
          record['type'] === 'tool.result' &&
          (record['payload'] as Record<string, unknown>)['tool'] === 'fs.write_file',
      ),
    ).toBe(true);
    expect(applied.records.every((record) => record['taskId'] === input.turnId)).toBe(true);
    resetAgentAuditCounters(agentFile);
    const reopened = hostFor(toolTransport('fs.read_file', { path: 'guarded.ts' }));
    await openWorkspace(reopened);
    await chat(reopened, input.sessionId, input.turnId);
    const resumed = verifyAuditFile(agentFile);
    expect(resumed.valid).toBe(true);
    expect(resumed.total).toBeGreaterThan(applied.total);
    expect(resumed.records.map((record) => record['taskSeq'])).toEqual(
      resumed.records.map((_record, index) => index + 1),
    );
    const text = JSON.stringify(resumed.records);
    expect([BEFORE.trim(), AFTER.trim(), root].some((secret) => text.includes(secret))).toBe(false);
    const sources = createDesktopAuditSources(userData);
    expect(sources.find((source) => source.label === 'agent')?.path).toBe(agentFile);
    const bundle = exportAuditBundle({ sources, outDir: join(root, 'export') });
    expect(bundle.recordCount).toBe(resumed.total);
    expect(bundle.files.some((file) => file.endsWith('-agent.jsonl'))).toBe(true);
  });

  it('未产生事件时统一导出明确记录 Agent 为零', async () => {
    const bundle = exportAuditBundle({
      sources: createDesktopAuditSources(userData),
      outDir: join(root, 'empty-export'),
    });
    expect(bundle.recordCount).toBe(0);
    expect(bundle.files.filter((file) => file.endsWith('.jsonl'))).toEqual([]);
    const note = await readFile(bundle.files[0] ?? '', 'utf8');
    expect(note).toContain('agent：0 条');
  });

  it.each(['market', 'settings', 'diff-review', 'agent'])(
    '%s 来源被篡改时整个统一导出拒绝且不留部分产物',
    async (label) => {
      const sources = await seedDesktopSources();
      const selected = sources.find((source) => source.label === label);
      if (selected === undefined) throw new Error('来源缺失');
      const text = await readFile(selected.path, 'utf8');
      await writeFile(selected.path, text.replace('"type":', '"alteredType":'));
      const outDir = join(root, 'rejected-export');
      expect(() => exportAuditBundle({ sources, outDir })).toThrow('哈希链校验失败');
      await expect(stat(outDir)).rejects.toThrow();
    },
  );

  it('删除 Agent 中间行阻止全部导出，其他来源在未篡改时完整导出', async () => {
    const sources = await seedDesktopSources();
    const total = sources.reduce((sum, source) => sum + verifyAuditFile(source.path).total, 0);
    const good = exportAuditBundle({ sources, outDir: join(root, 'complete-export') });
    expect(good.recordCount).toBe(total);
    expect(good.files.filter((file) => file.endsWith('.jsonl'))).toHaveLength(4);
    expect(
      good.files
        .filter((file) => file.endsWith('.jsonl'))
        .every((file) => verifyAuditFile(file).valid),
    ).toBe(true);
    const lines = (await readFile(agentFile, 'utf8')).trimEnd().split('\n');
    lines.splice(1, 1);
    await writeFile(agentFile, `${lines.join('\n')}\n`);
    expect(() => exportAuditBundle({ sources, outDir: join(root, 'deleted-export') })).toThrow(
      '哈希链校验失败',
    );
  });

  it('未知根外绝对路径的拒绝审计不带输入路径', async () => {
    const unknownPath = join(root, 'ungranted-secret.txt');
    await start('fs.read_file', { path: unknownPath });
    const records = verifyAuditFile(agentFile).records;
    expect(
      records.some(
        (record) =>
          (record['payload'] as Record<string, unknown>)['code'] === 'ASTER-FS-OUTSIDE-WORKSPACE',
      ),
    ).toBe(true);
    expect(JSON.stringify(records).includes(unknownPath)).toBe(false);
  });

  it('持久出口拒绝短正文、嵌套内容和伪元数据，保留可重放关联信息', () => {
    const sink = createAgentAuditEventSink(agentFile);
    const metadata = { callId: 'call_safe', tool: 'fs.read_file', status: 'ok', totalBytes: 12 };
    sink.append({
      eventId: 'evt_safe',
      taskId: 'task_safe',
      seq: 1,
      type: 'tool.result',
      createdAt: 1,
      visibility: 'internal',
      payload: {
        ...metadata,
        content: '短正文',
        afterContent: '短正文',
        diff: '短差异',
        path: root,
        nested: { body: '短正文' },
        sha256: root,
        checkpointId: root,
        reason: 'private_ascii_body',
        unknown: '短正文',
      },
    });
    resetAgentAuditCounters(agentFile);
    const reopened = createAgentAuditEventSink(agentFile);
    expect(reopened.lastSeq('task_safe')).toBe(1);
    expect(reopened.listByTask('task_safe')[0]?.payload).toEqual(metadata);
    expect(reopened.listByTask('task_safe', 1)).toEqual([]);
    expect(verifyAuditFile(agentFile).valid).toBe(true);
  });

  it('实际桌面菜单使用统一 userData 来源清单', async () => {
    const entry = await readFile(new URL('../index.ts', import.meta.url), 'utf8');
    expect(
      /installAuditExportMenu\(\{\s*sources: createDesktopAuditSources\(userData\)/u.test(entry),
    ).toBe(true);
  });

  it.each(['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf', 'toLocaleString'])(
    '未知自有字段 %s 被过滤，连续追加不丢失任务序号',
    (key) => {
      const sink = createAgentAuditEventSink(agentFile);
      const payload = JSON.parse(`{"${key}":"private","callId":"call_3"}`) as Record<
        string,
        unknown
      >;
      expect(Object.hasOwn(payload, key)).toBe(true);
      const event = prototypeEvent(payload);
      expect(() => sink.append(event)).not.toThrow();
      sink.append({
        ...event,
        eventId: 'evt_next',
        seq: sink.lastSeq(event.taskId) + 1,
        payload: { callId: 'call_4' },
      });
      expect(sink.listByTask(event.taskId).map((item) => item.payload)).toEqual([
        { callId: 'call_3' },
        { callId: 'call_4' },
      ]);
      expect(sink.listByTask(event.taskId).map((item) => item.seq)).toEqual([1, 2]);
      expect(verifyAuditFile(agentFile).valid).toBe(true);
    },
  );

  it('真实写入失败不推进计数，排除障碍后仍从首个序号落盘', async () => {
    const sink = createAgentAuditEventSink(agentFile);
    await mkdir(agentFile, { recursive: true });
    const event = prototypeEvent({ callId: 'call_3' });
    expect(() => sink.append(event)).toThrow();
    expect(sink.lastSeq(event.taskId)).toBe(0);
    await rm(agentFile, { recursive: true });
    sink.append({ ...event, seq: sink.lastSeq(event.taskId) + 1 });
    expect(sink.listByTask(event.taskId).map((item) => item.seq)).toEqual([1]);
    expect(verifyAuditFile(agentFile).valid).toBe(true);
  });
});
