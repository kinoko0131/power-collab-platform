/**
 * Skill 注入验收实测（spec/24 §3.3）：
 * 1) 同一回合在注入 / 不注入时的系统提示与模型响应差异（假端点）；
 * 2) 会话级选择优先、用户级默认与总开关；
 * 3) skill 加载失败不阻断回合，原因随结果返回。
 *
 * 作者：Sam（@sam）
 */
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Transport } from '@aster/model-provider';
import type { TaskView } from '@aster/contracts';
import {
  createAgentStateStore,
  type AgentStateStore,
  type SessionRecord,
} from './agent-state-store.js';
import { buildTurnContext, DEFAULT_WINDOW_TOKENS } from './context-pipeline.js';
import { createModelHost } from './model-host.js';
import { createModelProposePatch } from './index.js';
import { createSessionHost } from './session-host.js';

const SESSION_ID = 'sess_skill_inject';
const TASK_ID = 'task_skill_inject';
const SKILL_ID = 'pc.skill.test.json-only';
const SKILL_BODY = '【强制格式】只输出一个 JSON 对象，不得包含解释或 Markdown 代码块。';

let root: string;
let store: AgentStateStore;

function emptyView(): TaskView {
  return {
    taskId: TASK_ID,
    title: 'skill 注入验收',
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

async function writeSession(skillPackageIds?: readonly string[]): Promise<void> {
  const sessions: SessionRecord[] = [
    {
      id: SESSION_ID,
      name: '',
      createdAt: 1,
      updatedAt: 2,
      taskId: TASK_ID,
      projectId: null,
      ...(skillPackageIds === undefined ? {} : { skillPackageIds }),
    },
  ];
  await store.writeSessions(sessions);
}

function systemTextOf(body: Record<string, unknown>): string {
  const messages = body['messages'] as
    | Array<{ role?: string; content?: string | Array<{ text?: string }> }>
    | undefined;
  const system = messages?.find((message) => message.role === 'system');
  if (system === undefined) return '';
  if (typeof system.content === 'string') return system.content;
  return (system.content ?? []).map((part) => part.text ?? '').join('');
}

/** 假模型端点：按系统提示是否含 skill 标记返回不同内容，证明注入改变模型行为 */
function createSkillAwareTransport(requests: string[]): Transport {
  return {
    async open(request) {
      const systemText = systemTextOf(request.body);
      requests.push(systemText);
      const answer = systemText.includes('强制格式')
        ? '{"format":"json","ok":true}'
        : '```ts\nconst hello = "world";\n```';
      const chunks = [
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: answer }, finish_reason: null }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })}\n\n`,
        'data: [DONE]\n\n',
      ];
      const body = chunks.join('');
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* () {
          yield new TextEncoder().encode(body);
        })(),
        text: async () => body,
      };
    },
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aster-skill-inject-'));
  store = createAgentStateStore(root);
  await writeSession();
  await store.writeTask({ sessionId: SESSION_ID, turnId: 'turn_skill', view: emptyView() });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function buildModelHost(transport: Transport) {
  return createModelHost({
    transport,
    profile: 'dev',
    now: () => 1,
    settings: {
      list: () => [
        {
          endpointId: 'ep_test',
          label: 'fake',
          provider: 'deepseek',
          baseUrl: 'https://api.deepseek.com',
          model: 'fake-model',
          keyRef: 'k',
          enabled: true,
          source: 'preset',
        },
      ],
      resolveSecret: async () => 'sk-test',
    },
  });
}

describe('回合内 skill 注入', () => {
  it('注入 / 不注入两回合：系统提示与端点响应均不同', async () => {
    const requests: string[] = [];
    const transport = createSkillAwareTransport(requests);
    const modelHost = buildModelHost(transport);
    const loadSkill = async (input: { packageId: string }) => {
      if (input.packageId !== SKILL_ID) {
        throw Object.assign(new Error(`未安装 ${input.packageId}`), {
          code: 'ASTER-MKT-SKILL-LOAD-FAILED',
        });
      }
      return {
        packageId: SKILL_ID,
        version: '1.0.0',
        digest: `sha256:${'1'.repeat(64)}`,
        body: SKILL_BODY,
        name: 'JSON Only',
      };
    };
    const input = {
      taskId: TASK_ID,
      stepId: 'step_01',
      target: 'a.txt',
      baseline: "const hello = 'hello';\n",
      baselineSha256: null,
      sessionId: SESSION_ID,
      instruction: '把 hello 改成 world',
    };

    const plain = await createModelProposePatch(modelHost, store)(input);
    const skilled = await createModelProposePatch(modelHost, store, {
      packageIds: [SKILL_ID],
      loadSkill,
    })(input);

    // 两次请求的系统提示差异
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toContain('强制格式');
    expect(requests[1]).toContain('【技能资产（由会话/用户选择）】');
    expect(requests[1]).toContain(SKILL_BODY);
    // 端点按系统提示返回不同内容，证明注入改变了模型行为
    expect(plain.content).toContain('const hello = "world";');
    expect(skilled.content).toBe('{"format":"json","ok":true}');
    // 回合级追溯：注入结果随提案返回，供上层写入任务活动流
    expect(plain.skillUsage).toBeUndefined();
    expect(skilled.skillUsage?.injected).toEqual([
      { packageId: SKILL_ID, version: '1.0.0', name: 'JSON Only' },
    ]);
  });

  it('经 session.rename 保存的选择在下一次回合进入系统提示', async () => {
    await writeSession();
    const sessions = createSessionHost({ store });
    await sessions.rename(
      {
        sessionId: SESSION_ID,
        name: '技能会话',
        skillPackageIds: [SKILL_ID],
        traceId: 't-rename-skill',
      },
      new AbortController().signal,
    );
    const loadSkill = async () => ({
      packageId: SKILL_ID,
      version: '1.0.0',
      digest: `sha256:${'1'.repeat(64)}`,
      body: SKILL_BODY,
      name: 'JSON Only',
    });
    const requests: string[] = [];
    const result = await createModelProposePatch(
      buildModelHost(createSkillAwareTransport(requests)),
      store,
      {
        loadSkill,
      },
    )({
      taskId: TASK_ID,
      stepId: 'step_02',
      target: 'a.txt',
      baseline: "const hello = 'hello';\n",
      baselineSha256: null,
      sessionId: SESSION_ID,
      instruction: '把 hello 改成 world',
    });

    // 请求体片段：系统提示中确实带上了 SKILL.md 正文
    expect(requests[0]).toContain('【技能资产（由会话/用户选择）】');
    expect(requests[0]).toContain(SKILL_BODY);
    if (process.env['SKILL_INJECT_EVIDENCE'] === '1') {
      const body = requests[0] ?? '';
      const marker = body.indexOf('【技能资产');
      // eslint-disable-next-line no-console -- 仅在显式证据模式下输出请求体片段
      console.log(
        `[skill request body] ${JSON.stringify(body.slice(marker, marker + SKILL_BODY.length + 80))}`,
      );
    }
    expect(result.skillUsage?.injected).toEqual([
      { packageId: SKILL_ID, version: '1.0.0', name: 'JSON Only' },
    ]);
  });

  it('会话级选择优先于用户级默认；总开关可关闭', async () => {
    await writeSession([SKILL_ID]);
    const load = async () => ({
      packageId: SKILL_ID,
      version: '1.0.0',
      digest: `sha256:${'1'.repeat(64)}`,
      body: SKILL_BODY,
    });
    const baseInput = {
      store,
      sessionId: SESSION_ID,
      instruction: '',
      windowTokens: DEFAULT_WINDOW_TOKENS,
      skillInjection: { enabled: true, packageIds: ['pc.skill.user-default'], load },
    };
    const selected = await buildTurnContext(baseInput);
    expect(selected.injectedSkills.map((item) => item.packageId)).toEqual([SKILL_ID]);
    expect((selected.messages[0]?.content[0] as { text: string }).text).toContain(SKILL_BODY);

    // 取消勾选（会话显式空数组）优先于用户级默认，下一回合不再注入
    await writeSession([]);
    const emptied = await buildTurnContext(baseInput);
    expect(emptied.injectedSkills).toEqual([]);
    expect((emptied.messages[0]?.content[0] as { text: string }).text).not.toContain(SKILL_BODY);

    const disabled = await buildTurnContext({
      ...baseInput,
      skillInjection: { enabled: false, packageIds: ['pc.skill.user-default'], load },
    });
    expect(disabled.injectedSkills).toEqual([]);
    expect((disabled.messages[0]?.content[0] as { text: string }).text).not.toContain(SKILL_BODY);
  });

  it('skill 不存在时回合继续，并记录失败原因', async () => {
    await writeSession(['pc.skill.missing', SKILL_ID]);
    const context = await buildTurnContext({
      store,
      sessionId: SESSION_ID,
      instruction: '继续',
      windowTokens: DEFAULT_WINDOW_TOKENS,
      skillInjection: {
        load: async (input) => {
          if (input.packageId === 'pc.skill.missing') {
            throw Object.assign(new Error('skill 未安装'), {
              code: 'ASTER-MKT-SKILL-LOAD-FAILED',
            });
          }
          return {
            packageId: input.packageId,
            version: '1.0.0',
            digest: `sha256:${'1'.repeat(64)}`,
            body: SKILL_BODY,
          };
        },
      },
    });
    // 回合没有抛错，正常组装出系统 + 用户两条消息
    expect(context.messages).toHaveLength(2);
    expect(context.injectedSkills.map((item) => item.packageId)).toEqual([SKILL_ID]);
    expect(context.skillFailures).toEqual([
      {
        packageId: 'pc.skill.missing',
        code: 'ASTER-MKT-SKILL-LOAD-FAILED',
        reason: 'skill 未安装',
      },
    ]);
  });
});
