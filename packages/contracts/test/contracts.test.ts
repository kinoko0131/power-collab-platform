/**
 * M0 契约层单测（spec/34 §1.4：契约与通道的自动化位置）。
 * 覆盖：通道登记完整性、请求/响应 schema 边界、统一结果信封、错误码注册表、traceId 生成。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_NAMES,
  AGENT_PUSH_EVENT_NAMES,
  AgentPushEventSchema,
  DEPRECATED_ERROR_CODES,
  ERROR_CODES,
  ERROR_REGISTRY,
  IPC_CHANNELS,
  IPC_PERMISSIONS,
  agentApprove,
  agentApplyDiff,
  agentCancel,
  agentPing,
  agentRevertDiff,
  agentRunStep,
  agentSend,
  agentSubscribeEvents,
  agentUnsubscribeEvents,
  appGetVersion,
  automationApply,
  automationRun,
  automationRuns,
  createAppError,
  createIpcResultSchema,
  createTraceId,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsSubscribeEvents,
  fsUnsubscribeEvents,
  fsUnwatch,
  fsWatch,
  isAgentEventName,
  isAppError,
  marketDetail,
  marketDownload,
  marketEvents,
  marketInstall,
  marketInvoke,
  marketList,
  marketSetEnabled,
  marketUninstall,
  marketUpdate,
  modelChat,
  modelList,
  modelRemove,
  modelSave,
  previewConsole,
  previewNavigate,
  previewOpenArtifact,
  previewScreenshot,
  projectList,
  sessionCreate,
  sessionList,
  sessionLoad,
  sessionRename,
  sessionUpdate,
  settingsGet,
  settingsSet,
  skillsLoad,
  terminalCancel,
  terminalRun,
  terminalSubscribe,
  terminalUnsubscribe,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspacePickFolder,
  workspaceRemoveRecent,
  workspaceSetTrust,
  type AnyIpcChannel,
} from '@aster/contracts';

const VALID_TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
/** M1 createWorkspaceId 的 32 位小写十六进制形态 */
const VALID_WORKSPACE_ID = '0123456789abcdef0123456789abcdef';

/** 通过原型链确认 schema 继承自 zod 的 ZodType，避免根测试目录直接依赖 zod */
function isZodType(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof Reflect.get(value, 'safeParse') !== 'function') {
    return false;
  }
  let prototype: unknown = Object.getPrototypeOf(value);
  while (prototype !== null && typeof prototype === 'object') {
    const constructor: unknown = Reflect.get(prototype, 'constructor');
    if (typeof constructor === 'function' && constructor.name === 'ZodType') {
      return true;
    }
    prototype = Object.getPrototypeOf(prototype);
  }
  return false;
}

/** 每个通道的合法请求；新增通道必须在此给出最小合法样本 */
function validRequestFor(channel: AnyIpcChannel): Record<string, unknown> {
  switch (channel.name) {
    case agentPing.name:
      return { traceId: VALID_TRACE_ID, taskId: 'task-1' };
    case workspaceOpen.name:
      return { traceId: VALID_TRACE_ID, path: '/tmp/ws' };
    case workspaceCreate.name:
      return { traceId: VALID_TRACE_ID, parentPath: '/tmp', name: 'ws' };
    case workspaceListRecent.name:
      return { traceId: VALID_TRACE_ID, limit: 5 };
    case workspaceRemoveRecent.name:
      return { traceId: VALID_TRACE_ID, path: '/tmp/ws' };
    case workspaceSetTrust.name:
      return { traceId: VALID_TRACE_ID, workspaceId: VALID_WORKSPACE_ID, trust: 'trusted' };
    case fsUnwatch.name:
      return { traceId: VALID_TRACE_ID, subscriptionId: 'sub-1' };
    case fsReadDir.name:
      return { traceId: VALID_TRACE_ID, workspaceId: VALID_WORKSPACE_ID, path: 'src' };
    case fsReadFile.name:
    case fsSave.name:
      return {
        traceId: VALID_TRACE_ID,
        workspaceId: VALID_WORKSPACE_ID,
        path: 'src/a.ts',
        content: 'export {};\n',
      };
    case fsWatch.name:
      return { traceId: VALID_TRACE_ID, workspaceId: VALID_WORKSPACE_ID, paths: ['src'] };
    case workspacePickFolder.name:
      return { traceId: VALID_TRACE_ID };
    case projectList.name:
    case sessionList.name:
      return { traceId: VALID_TRACE_ID };
    case sessionLoad.name:
      return { traceId: VALID_TRACE_ID, taskId: 'task-1' };
    case sessionCreate.name:
      return {
        traceId: VALID_TRACE_ID,
        name: '新会话',
        skillPackageIds: ['pc.skill.json'],
      };
    case sessionRename.name:
      return {
        traceId: VALID_TRACE_ID,
        sessionId: 's-1',
        name: '改名',
      };
    case sessionUpdate.name:
      return {
        traceId: VALID_TRACE_ID,
        sessionId: 's-1',
        skillPackageIds: ['pc.skill.json', 'pc.skill.zh'],
      };
    case agentSend.name:
      return { traceId: VALID_TRACE_ID, sessionId: 's-1', content: '你好' };
    case agentCancel.name:
      return { traceId: VALID_TRACE_ID, sessionId: 's-1', turnId: 't-1' };
    case agentApprove.name:
      return {
        traceId: VALID_TRACE_ID,
        approvalId: 'a-1',
        decision: 'approved',
        scope: 'once',
      };
    case agentSubscribeEvents.name:
      return { traceId: VALID_TRACE_ID };
    case agentUnsubscribeEvents.name:
      return { traceId: VALID_TRACE_ID, subscriptionId: 'sub-1' };
    case agentRunStep.name:
      return { traceId: VALID_TRACE_ID, taskId: 'task-1', stepId: 'step-1' };
    case agentApplyDiff.name:
    case agentRevertDiff.name:
      return {
        traceId: VALID_TRACE_ID,
        taskId: 'task-1',
        diffId: 'diff-1',
        checkpointId: 'ckpt-1',
      };
    case marketInstall.name:
      return { traceId: VALID_TRACE_ID, packageId: 'pc.plugin.hello' };
    case marketInvoke.name:
      return {
        traceId: VALID_TRACE_ID,
        packageId: 'pc.plugin.hello',
        commandId: 'greet',
      };
    case marketList.name:
    case marketDetail.name:
    case marketUninstall.name:
    case marketUpdate.name:
      return { traceId: VALID_TRACE_ID, packageId: 'pc.plugin.hello' };
    case marketSetEnabled.name:
      return { traceId: VALID_TRACE_ID, packageId: 'pc.plugin.hello', enabled: true };
    case marketDownload.name:
      return { traceId: VALID_TRACE_ID, packageId: 'pc.plugin.hello' };
    case marketEvents.name:
      return { traceId: VALID_TRACE_ID };
    case skillsLoad.name:
      return { traceId: VALID_TRACE_ID, packageId: 'pc.skill.official-doc.draft' };
    case fsSubscribeEvents.name:
      return {
        traceId: VALID_TRACE_ID,
        workspaceId: '0123456789abcdef0123456789abcdef',
      };
    case fsUnsubscribeEvents.name:
      return { traceId: VALID_TRACE_ID, subscriptionId: 'sub-1' };
    case terminalRun.name:
      return { traceId: VALID_TRACE_ID, sessionId: 's-1', command: 'pwd' };
    case terminalCancel.name:
      return { traceId: VALID_TRACE_ID, terminalId: 'term-1' };
    case terminalSubscribe.name:
      return { traceId: VALID_TRACE_ID };
    case terminalUnsubscribe.name:
      return { traceId: VALID_TRACE_ID, subscriptionId: 'sub-1' };
    case modelList.name:
      return { traceId: VALID_TRACE_ID };
    case modelSave.name:
      return {
        traceId: VALID_TRACE_ID,
        input: {
          mode: 'create',
          label: '内网模型',
          provider: 'openai-compatible',
          baseUrl: 'https://llm.example.internal/v1',
          model: 'internal-chat',
        },
      };
    case modelRemove.name:
      return { traceId: VALID_TRACE_ID, input: { endpointId: 'user-0123abcd' } };
    case settingsGet.name:
      return { traceId: VALID_TRACE_ID };
    case settingsSet.name:
      return { traceId: VALID_TRACE_ID, input: { endpointId: 'ep-1' } };
    case previewNavigate.name:
      return { traceId: VALID_TRACE_ID, sessionId: 's-1', url: 'http://127.0.0.1:8899/' };
    case previewScreenshot.name:
    case previewConsole.name:
      return { traceId: VALID_TRACE_ID, sessionId: 's-1' };
    case previewOpenArtifact.name:
      return {
        traceId: VALID_TRACE_ID,
        sessionId: 's-1',
        artifactId: 'preview-1700000000000-abc123.png',
      };
    case modelChat.name:
      return {
        traceId: VALID_TRACE_ID,
        sessionId: 's-1',
        turnId: 't-1',
        modelId: 'deepseek',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      };
    case automationApply.name:
      return {
        op: 'create',
        traceId: VALID_TRACE_ID,
        draft: { name: '汇总', prompt: '写一段摘要', trigger: { kind: 'manual' }, enabled: false },
      };
    case automationRun.name:
    case automationRuns.name:
      return { traceId: VALID_TRACE_ID, automationId: 'aut_1' };
    default:
      return { traceId: VALID_TRACE_ID };
  }
}

describe('IPC 通道登记', () => {
  it('登记 68 条通道，名称、版本、超时、权限与错误码全部合法', () => {
    // 16（main）+ 3（K3 auth）+ 16（K1 产品面/宿主面，含 session.update）
    // + 4（K8 update.*）+ 2（auth.login.cancel/auth.startupState）
    // + 3（M1 市场: market.list/install/invoke）+ 1（v0.13 skills.load）
    // + 5（市场治理: market.detail/uninstall/update/setEnabled/events）
    // + 1（v1-userface account.get 只读账户）
    // + 2（settings-model model.save/model.remove，与 settings.set 分离）
    // + 2（P5 fs.events: fs.subscribeEvents/fs.unsubscribeEvents）
    // + 4（P1 终端: terminal.run/cancel/subscribe/unsubscribe）
    // + 4（自动化 v1: automation.list/apply/run/runs）
    // + 4（P7 二期 preview.navigate/screenshot/console/openArtifact）
    // + 1（market.download 真实下载安装）= 68
    expect(IPC_CHANNELS).toHaveLength(68);

    const names = IPC_CHANNELS.map((channel) => channel.name);
    expect(new Set(names).size).toBe(names.length);

    for (const channel of IPC_CHANNELS) {
      // 允许两级以上方法路径（如 auth.login.cancel），每级以小写字母开头
      expect(channel.name).toMatch(/^aster\.v1\.[a-z][a-z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/);
      expect(channel.version).toBe(1);
      expect(channel.timeoutMs).toBeGreaterThan(0);
      expect(IPC_PERMISSIONS).toContain(channel.permission);
      expect(channel.errorCodes.length).toBeGreaterThan(0);
      for (const code of channel.errorCodes) {
        expect(Object.hasOwn(ERROR_REGISTRY, code)).toBe(true);
      }
      expect(isZodType(channel.request), channel.name).toBe(true);
      expect(isZodType(channel.response), channel.name).toBe(true);
    }
  });
});

describe('请求 schema', () => {
  it('缺少 traceId 或 traceId 不是 26 位 ULID 时拒绝，合法请求通过', () => {
    for (const channel of IPC_CHANNELS) {
      const valid = validRequestFor(channel);
      expect(channel.request.safeParse(valid).success, channel.name).toBe(true);

      const withoutTraceId = { ...valid };
      delete withoutTraceId['traceId'];
      expect(channel.request.safeParse(withoutTraceId).success, channel.name).toBe(false);

      expect(channel.request.safeParse({ ...valid, traceId: 'not-a-ulid' }).success).toBe(false);
      expect(
        channel.request.safeParse({ ...valid, traceId: VALID_TRACE_ID.toLowerCase() }).success,
      ).toBe(false);
      expect(channel.request.safeParse({ ...valid, traceId: `${VALID_TRACE_ID}0` }).success).toBe(
        false,
      );
    }
  });

  it('rename 拒绝技能字段；update 只接受白名单字段且不接受改名', () => {
    const base = { traceId: VALID_TRACE_ID, sessionId: 's-1' };
    // 改名通道回归纯改名：夹带 skillPackageIds 必须整包拒绝
    expect(
      sessionRename.request.safeParse({ ...base, name: '改名', skillPackageIds: ['pc.skill.a'] })
        .success,
    ).toBe(false);
    expect(sessionRename.request.safeParse({ ...base, name: '改名' }).success).toBe(true);

    // 元数据通道只认 skillPackageIds；只传 name 或未知字段必须拒绝
    expect(
      sessionUpdate.request.safeParse({ ...base, skillPackageIds: ['pc.skill.a'] }).success,
    ).toBe(true);
    expect(sessionUpdate.request.safeParse({ ...base, name: '改名' }).success).toBe(false);
    expect(
      sessionUpdate.request.safeParse({
        ...base,
        skillPackageIds: ['pc.skill.a'],
        title: '标题',
      }).success,
    ).toBe(false);
  });
});

describe('响应 schema', () => {
  it('app.getVersion 缺少 version 或 buildId 时拒绝', () => {
    expect(
      appGetVersion.response.safeParse({ version: '0.1.0', buildId: 'test-build' }).success,
    ).toBe(true);
    expect(appGetVersion.response.safeParse({ version: '0.1.0' }).success).toBe(false);
    expect(appGetVersion.response.safeParse({ buildId: 'test-build' }).success).toBe(false);
  });

  it('agent.ping 拒绝 seq=0 与非正 agentPid', () => {
    const valid = { pong: true, seq: 1, agentPid: 4321, echo: 'task-1' };
    expect(agentPing.response.safeParse(valid).success).toBe(true);
    expect(agentPing.response.safeParse({ ...valid, seq: 0 }).success).toBe(false);
    expect(agentPing.response.safeParse({ ...valid, agentPid: 0 }).success).toBe(false);
    expect(agentPing.response.safeParse({ ...valid, agentPid: -1 }).success).toBe(false);
  });
});

describe('市场列表响应 schema（v0.11 可选字段）', () => {
  /** 既有 6 字段基线：不含两个新增可选字段时也必须能解析 */
  const baseItem = {
    packageId: 'pc.plugin.pro',
    kind: 'plugin',
    name: 'Pro 插件',
    version: '1.0.0',
    summary: '一句话用途',
    installed: false,
    installedVersion: null,
  };

  it('含 requiredLicense 与已安装条目的 commands 时解析通过，且字段不被 strip', () => {
    const parsed = marketList.response.parse({
      items: [
        {
          ...baseItem,
          installed: true,
          installedVersion: '1.0.0',
          requiredLicense: 'license.pro',
          commands: [{ id: 'greet', title: '打招呼' }],
        },
      ],
    });

    // parse 是响应唯一校验边界（preload parseIpcResult），此处直接证明字段能活到渲染层
    expect(parsed.items[0]?.requiredLicense).toBe('license.pro');
    expect(parsed.items[0]?.commands).toEqual([{ id: 'greet', title: '打招呼' }]);
  });

  it('不含两个可选字段时解析通过，向后兼容既有 6 字段条目', () => {
    const parsed = marketList.response.parse({ items: [baseItem] });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.requiredLicense).toBeUndefined();
    expect(parsed.items[0]?.commands).toBeUndefined();
  });

  it('commands 只允许出现在已安装条目', () => {
    const commands = [{ id: 'greet', title: '打招呼' }];

    expect(marketList.response.safeParse({ items: [{ ...baseItem, commands }] }).success).toBe(
      false,
    );
    expect(
      marketList.response.safeParse({
        items: [{ ...baseItem, installed: true, installedVersion: '1.0.0', commands }],
      }).success,
    ).toBe(true);
  });
});

describe('统一结果信封', () => {
  it('createIpcResultSchema 校验成功 value，并拒绝缺 error 的失败分支', () => {
    const schema = createIpcResultSchema(appGetVersion);

    expect(
      schema.safeParse({
        ok: true,
        value: { version: '0.1.0', buildId: 'test-build' },
        traceId: VALID_TRACE_ID,
      }).success,
    ).toBe(true);

    expect(
      schema.safeParse({ ok: true, value: { version: '0.1.0' }, traceId: VALID_TRACE_ID }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ok: true, value: { version: 1, buildId: 'b' }, traceId: VALID_TRACE_ID })
        .success,
    ).toBe(false);
    expect(schema.safeParse({ ok: false }).success).toBe(false);
    expect(
      schema.safeParse({ ok: false, error: createAppError('ASTER-INTERNAL', VALID_TRACE_ID) })
        .success,
    ).toBe(true);
  });
});

describe('错误码注册表', () => {
  it('基线 145 个码，其中市场域 11 个、预览域 3 个（spec/47 §6.4 / spec/56 已实现子集）', () => {
    // 120（HEAD 基线：ASTER 103 + AUTH 13 + ORG 4）+ 11 个 ASTER-MKT-*
    // （M1 的 9 个 + v0.13 的 SKILL-LOAD-FAILED / SKILL-NOT-EXECUTABLE）
    // + 1 个 ASTER-ACCOUNT-UNCONFIGURED + 1 个 ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE
    // + 4 个自定义模型码（CUSTOM-DISABLED / ENDPOINT-NOT-USER / HOST-NOT-ALLOWED / CUSTOM-LIMIT）
    // + 3 个自动化码（NOT-FOUND / BUSY / DENIED）
    // + 3 个 P7 二期预览码（NO-PANEL / URL-REJECTED / CAPTURE-FAILED）
    // + 2 个描述符自洽码（DESC-APPROVAL-INCOHERENT / DESC-EGRESS-OPTOUT）= 145
    expect(ERROR_CODES).toHaveLength(145);
    expect(ERROR_CODES.filter((code) => code.startsWith('ASTER-MKT-'))).toHaveLength(11);
    expect(ERROR_CODES.filter((code) => code.startsWith('ASTER-PREVIEW-'))).toHaveLength(3);
    // 元数据与码必须一一对应，零缺口
    expect(Object.keys(ERROR_REGISTRY)).toHaveLength(145);
  });

  it('每个错误码都有中文文案、恢复动作与布尔可重试标记', () => {
    expect(Object.keys(ERROR_REGISTRY)).toHaveLength(ERROR_CODES.length);

    for (const code of ERROR_CODES) {
      const definition = ERROR_REGISTRY[code];
      expect(definition.message.length, code).toBeGreaterThan(0);
      expect(definition.message, code).toMatch(/[\u4e00-\u9fff]/);
      expect(definition.recoverActions.length, code).toBeGreaterThan(0);
      expect(typeof definition.retryable, code).toBe('boolean');
    }
  });

  it('createAppError 文案与动作和注册表一致，isAppError 拒绝非对象输入', () => {
    for (const code of ERROR_CODES) {
      const error = createAppError(code, VALID_TRACE_ID);
      expect(error.message).toBe(ERROR_REGISTRY[code].message);
      expect(error.retryable).toBe(ERROR_REGISTRY[code].retryable);
      expect(error.recoverActions).toEqual([...ERROR_REGISTRY[code].recoverActions]);
      expect(isAppError(error)).toBe(true);
    }

    expect(isAppError(null)).toBe(false);
    expect(isAppError('ASTER-INTERNAL')).toBe(false);
    expect(isAppError({ code: 'ASTER-INTERNAL' })).toBe(false);
  });

  it('模型错误重试语义与 spec/14 §4.4、§7.5 对齐', () => {
    // 冲突时取更保守一侧：context_overflow 与 unknown 均不可自动重试
    expect(ERROR_REGISTRY['ASTER-MODEL-CONTEXT'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-MODEL-UNKNOWN'].retryable).toBe(false);
    // 表格中明确可重试的类别仍保持可重试
    for (const code of [
      'ASTER-MODEL-RATE-LIMIT',
      'ASTER-MODEL-SERVER',
      'ASTER-MODEL-NETWORK',
      'ASTER-MODEL-TIMEOUT',
    ] as const) {
      expect(ERROR_REGISTRY[code].retryable, code).toBe(true);
    }
    for (const code of [
      'ASTER-MODEL-BAD-REQUEST',
      'ASTER-MODEL-AUTH',
      'ASTER-MODEL-QUOTA',
      'ASTER-MODEL-CONTENT-FILTER',
      'ASTER-MODEL-CANCELLED',
      // spec/14 §4.4 + ADR-026：流已部分消费（partial=true），重试会重复输出
      'ASTER-MODEL-STREAM-MALFORMED',
    ] as const) {
      expect(ERROR_REGISTRY[code].retryable, code).toBe(false);
    }
  });

  it('工具侧通用失败码重试语义与 spec/13 §1.4 对齐', () => {
    expect(ERROR_REGISTRY['ASTER-FS-CHANGED'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-APPROVAL-EXPIRED'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-APPROVAL-REPLAY'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-CANCELLED'].retryable).toBe(false);
  });

  it('spec/30 §2.4 的 5 个依赖统一码全部登记且不可重试', () => {
    const depCodes = [
      'ASTER-DEP-CREDENTIAL-MISSING',
      'ASTER-DEP-CONTRACT-MISMATCH',
      'ASTER-DEP-MODE-ILLEGAL',
      'ASTER-DEP-PROFILE-NOT-FOUND',
      'ASTER-DEP-ZEROCHANGE-VIOLATION',
    ] as const;

    for (const code of depCodes) {
      expect(ERROR_CODES, code).toContain(code);
      expect(ERROR_REGISTRY[code].retryable, code).toBe(false);
    }
    // 禁止各模块自造码：注册表外的 ASTER-DEP-* 一律视为契约缺口
    expect(ERROR_CODES.filter((code) => code.startsWith('ASTER-DEP-'))).toEqual([...depCodes]);
  });

  it('弃用错误码指向已登记的保留码，且只有既有通道引用旧码', () => {
    for (const [legacy, replacement] of Object.entries(DEPRECATED_ERROR_CODES)) {
      expect(ERROR_CODES, legacy).toContain(legacy);
      expect(ERROR_CODES, replacement).toContain(replacement);
      expect(ERROR_REGISTRY[replacement].message).toBe(ERROR_REGISTRY[legacy as never].message);

      // 新增引用即扩散：旧的双码只允许出现在迁移计划登记的既有通道上
      const referencing = IPC_CHANNELS.filter((channel) =>
        channel.errorCodes.includes(legacy as never),
      );
      expect(
        referencing.map((channel) => channel.name),
        legacy,
      ).toEqual(['aster.v1.workspace.open']);
    }
  });
});

describe('Agent 事件白名单（spec/12 §6.2）', () => {
  /** M2 运行时当前使用的 47 项；用于证明“契约 ⊇ 实现”，避免代码里有、契约里没有 */
  const M2_RUNTIME_EVENTS = [
    'session.created',
    'session.updated',
    'session.archived',
    'task.created',
    'task.state_changed',
    'task.paused',
    'task.resumed',
    'task.recovered',
    'task.completed',
    'task.failed',
    'task.cancelled',
    'plan.ready',
    'plan.approved',
    'plan.rejected',
    'plan.updated',
    'step.started',
    'step.completed',
    'step.failed',
    'tool.invoke',
    'tool.requested',
    'tool.approval_required',
    'tool.approved',
    'tool.denied',
    'tool.batch_started',
    'tool.started',
    'tool.progress',
    'tool.result',
    'tool.timeout',
    'tool.cancelled',
    'tool.batch_settled',
    'diff.proposed',
    'diff.reviewed',
    'diff.rejected',
    'diff.applied',
    'checkpoint.created',
    'checkpoint.restore_started',
    'checkpoint.restored',
    'checkpoint.failed',
    'checkpoint.retention_exceeded',
    'context.built',
    'context.budget_warning',
    'context.replace',
    'context.compressed',
    'context.compaction_started',
    'context.compaction_summary',
    'context.compaction_finished',
    'context.compaction_aborted',
  ];

  it('共 65 项且无重复，命名符合 <域>.<动作> 小写点分', () => {
    expect(AGENT_EVENT_NAMES).toHaveLength(65);
    expect(new Set(AGENT_EVENT_NAMES).size).toBe(AGENT_EVENT_NAMES.length);
    for (const name of AGENT_EVENT_NAMES) {
      // 单段名（如 notice）与点分名都合法；段内允许下划线（task.state_changed）
      expect(name).toMatch(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)*$/);
    }
  });

  it('M2 运行时事件名除 tool.invoke（RPC 方法名）外全部已被契约覆盖', () => {
    const missing = M2_RUNTIME_EVENTS.filter(
      (name) => name !== 'tool.invoke' && !isAgentEventName(name),
    );
    expect(missing).toEqual([]);
  });

  it('isAgentEventName 拒绝自造事件名与 tool.invoke', () => {
    expect(isAgentEventName('context.built')).toBe(true);
    expect(isAgentEventName('tool.invoke')).toBe(false);
    expect(isAgentEventName('task.made_up')).toBe(false);
  });
});

describe('K1 渲染面事件（M→R 推送）', () => {
  it('12 类事件名与 K2 清单一致，且要求 sessionId/turnId/seq', () => {
    expect([...AGENT_PUSH_EVENT_NAMES]).toEqual([
      'plan.proposed',
      'plan.approved',
      'step.started',
      'step.finished',
      'tool.call',
      'tool.result',
      'text.delta',
      'approval.requested',
      'task.settled',
      'turn.done',
      'turn.status',
      'error',
    ]);

    const base = {
      eventId: '01JABCDEFGHJKMNPQRSTVWXYZ0',
      type: 'step.started',
      seq: 1,
      sessionId: 's-1',
      turnId: 't-1',
      traceId: VALID_TRACE_ID,
      ts: 1_000,
      payload: {},
    };
    expect(AgentPushEventSchema.safeParse(base).success).toBe(true);
    for (const missing of ['seq', 'sessionId', 'turnId'] as const) {
      const candidate: Record<string, unknown> = { ...base };
      delete candidate[missing];
      expect(AgentPushEventSchema.safeParse(candidate).success, missing).toBe(false);
    }
    expect(AgentPushEventSchema.safeParse({ ...base, seq: 0 }).success).toBe(false);
  });

  it('settings.set 只接受偏好与端点选择，拒绝运维字段与空写入', () => {
    const base = { traceId: VALID_TRACE_ID };
    expect(
      settingsSet.request.safeParse({ ...base, input: { preferences: { theme: 'dark' } } }).success,
    ).toBe(true);
    // permissionTier 为闭集 standard|trusted，自由字符串一律拒绝
    expect(
      settingsSet.request.safeParse({ ...base, input: { preferences: { permissionTier: 'ask' } } })
        .success,
    ).toBe(false);
    expect(
      settingsSet.request.safeParse({
        ...base,
        input: { preferences: { permissionTier: 'trusted' } },
      }).success,
    ).toBe(true);
    expect(settingsSet.request.safeParse({ ...base, input: {} }).success).toBe(false);
    // 运维参数属于部署/服务端，用户侧一律拒绝
    for (const key of ['baseUrl', 'provider', 'model', 'contextWindowLimit']) {
      expect(
        settingsSet.request.safeParse({
          ...base,
          input: { endpointId: 'ep-1', [key]: key === 'baseUrl' ? 'https://x.test' : 1 },
        }).success,
      ).toBe(false);
    }
    // 密钥必须绑定端点；偏好里的未知字段同样拒绝
    expect(settingsSet.request.safeParse({ ...base, input: { apiKey: 'sk-test' } }).success).toBe(
      false,
    );
    expect(
      settingsSet.request.safeParse({
        ...base,
        input: { preferences: { theme: 'dark', baseUrl: 'https://x.test' } },
      }).success,
    ).toBe(false);
  });
});

describe('traceId 生成', () => {
  it('长度 26、字符集合规，时间前缀随时间单调不减', () => {
    const fixedRandom = (): number => 0.5;
    const earlier = createTraceId(1_000, fixedRandom);
    const later = createTraceId(2_000, fixedRandom);

    expect(earlier).toHaveLength(26);
    expect(later).toHaveLength(26);
    expect(earlier).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(later).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);

    // 固定随机段时只允许时间前缀变化
    expect(earlier.slice(10)).toBe(later.slice(10));
    expect(earlier.slice(0, 10) <= later.slice(0, 10)).toBe(true);
    expect(earlier.slice(0, 10) < later.slice(0, 10)).toBe(true);
  });
});
