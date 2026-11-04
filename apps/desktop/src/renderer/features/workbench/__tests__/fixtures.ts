/**
 * K2 界面测试夹具（仅测试使用，不进入生产 bundle）。
 * 数据对应 spec/12 §3.1 的运行时状态与 spec/37 §3.1 的六态投影。
 *
 * 作者：Sam（@sam）
 */
import type {
  AgentUiEvent,
  AppGateway,
  ApprovalRequest,
  DiffProposal,
  GatewayResult,
  ModelOption,
  Plan,
  ProjectSummary,
  SessionSummary,
  TaskView,
  TerminalState,
  WorkbenchState,
} from '../types.js';
import { createInitialState, PREAUTH_WINDOW_MS, toWorkState } from '../machine.js';

export const NOW = 1_760_000_000_000;

export function makePlan(at = NOW): Plan {
  return {
    planId: 'plan-k2-001',
    taskId: 'task-k2-001',
    goal: '把设置页接到 DeepSeek，并在应用变更前给我审批。',
    riskSummary: 'R2 · 2 个写入步骤 / 1 个受控命令',
    createdAt: at,
    steps: [
      {
        stepId: 's1',
        title: '读取设置页与契约',
        summary: '读取 settings-view、settings-client 与 token 口径',
        target: 'apps/desktop/src/renderer',
        risk: 'R0',
        acceptance: '只读，不产生变更',
        status: 'pending',
        gate: 'none',
      },
      {
        stepId: 's2',
        title: '起草模型接入表单',
        summary: '补齐 DeepSeek 端点、模型与密钥写入路径',
        target: 'settings-view.ts',
        risk: 'R1',
        acceptance: '表单字段与 settings.save 对齐',
        status: 'pending',
        gate: 'none',
      },
      {
        stepId: 's3',
        title: '运行类型检查',
        summary: '执行 pnpm typecheck 验证渲染层类型',
        target: 'pnpm typecheck',
        risk: 'R2',
        acceptance: '退出码 0，无新增错误',
        status: 'pending',
        gate: 'approval',
      },
      {
        stepId: 's4',
        title: '生成设置页变更集',
        summary: '把表单、密钥提示与保存状态写入 diff',
        target: 'diff',
        risk: 'R1',
        acceptance: '逐文件可审阅，含回退点',
        status: 'pending',
        gate: 'diff',
      },
      {
        stepId: 's5',
        title: '总结并保留回退点',
        summary: '记录验证结论与应用时间',
        target: 'task summary',
        risk: 'R0',
        acceptance: '回退点可追溯',
        status: 'pending',
        gate: 'none',
      },
    ],
  };
}

export function makeTask(overrides: Partial<TaskView> = {}, at = NOW): TaskView {
  const plan = makePlan(at);
  const base: TaskView = {
    taskId: plan.taskId,
    title: '接入 DeepSeek 设置页',
    goal: plan.goal,
    createdAt: at,
    updatedAt: at,
    runtimeStatus: 'awaiting_plan_approval',
    plan,
    messages: [
      { id: 'm1', role: 'user', text: plan.goal, at: at - 2_000 },
      {
        id: 'm2',
        role: 'assistant',
        text: '已生成计划，共 5 步。批准后我会自动执行到下一个需要你决策的位置。',
        at,
        streaming: true,
      },
    ],
    activities: [{ id: 'a1', kind: 'note', text: '任务已创建 · 等待计划批准', at, status: 'note' }],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: null,
    pendingApproval: null,
  };
  return { ...base, ...overrides };
}

export function makeApproval(at = NOW, overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    approvalRequestId: 'ap-k2-001',
    taskId: 'task-k2-001',
    stepId: 's3',
    callId: 'call-001',
    tool: 'term.run',
    risk: 'R2',
    summary: '运行 pnpm typecheck 验证类型；命令只读工作区，不联网。',
    preview: { command: 'pnpm typecheck', paths: ['apps/desktop/src/renderer'] },
    policySource: 'user',
    allowTaskScope: true,
    askedAt: at,
    expiresAt: at + 300_000,
    ...overrides,
  };
}

export function makeDiff(at = NOW): DiffProposal {
  return {
    diffId: 'diff-k2-001',
    taskId: 'task-k2-001',
    checkpointId: 'cp-k2-0001',
    createdAt: at,
    files: [
      {
        path: 'apps/desktop/src/renderer/features/workbench/views/settings-view.ts',
        status: 'modified',
        additions: 12,
        deletions: 3,
        binary: false,
        hunks: [
          {
            hunkId: 'h1',
            header: '@@ -88,6 +88,14 @@',
            decision: 'pending',
            lines: [
              { kind: 'context', oldLine: 88, newLine: 88, text: '  const provider = select(' },
              {
                kind: 'context',
                oldLine: 89,
                newLine: 89,
                text: "    'provider', t('settings.provider'),",
              },
              { kind: 'del', oldLine: 90, newLine: null, text: "    [['deepseek', 'DeepSeek']]," },
              { kind: 'add', oldLine: null, newLine: 90, text: "    [['deepseek', 'DeepSeek']," },
              {
                kind: 'add',
                oldLine: null,
                newLine: 91,
                text: "     ['openai-compatible', '私有化端点']],",
              },
              { kind: 'context', oldLine: 91, newLine: 92, text: '  );' },
            ],
          },
        ],
      },
      {
        path: 'apps/desktop/src/renderer/features/workbench/settings-client.ts',
        status: 'modified',
        additions: 6,
        deletions: 2,
        binary: false,
        hunks: [
          {
            hunkId: 'h2',
            header: '@@ -28,5 +28,9 @@',
            decision: 'pending',
            lines: [
              {
                kind: 'context',
                oldLine: 28,
                newLine: 28,
                text: '  const result = await preload.settings.get();',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 29,
                text: '  if (result.value.records.length === 0) return defaultForm;',
              },
              {
                kind: 'context',
                oldLine: 29,
                newLine: 30,
                text: '  const record = records.find(...)',
              },
            ],
          },
        ],
      },
      {
        path: 'apps/desktop/src/renderer/features/workbench/i18n.ts',
        status: 'added',
        additions: 4,
        deletions: 0,
        binary: false,
        hunks: [
          {
            hunkId: 'h3',
            header: '@@ -0,0 +1,4 @@',
            decision: 'pending',
            lines: [
              {
                kind: 'add',
                oldLine: null,
                newLine: 1,
                text: "  'settings.model.note': '密钥只写入系统钥匙串…',",
              },
              { kind: 'add', oldLine: null, newLine: 2, text: "  'settings.saved': '设置已保存'," },
            ],
          },
        ],
      },
    ],
  };
}

export function makeTerminal(at = NOW, running = true): TerminalState {
  return {
    taskId: 'task-k2-001',
    command: 'pnpm typecheck',
    cwd: '/Users/sam/LocalAgent',
    running,
    cancelledAt: running ? null : at + 2_000,
    lines: [
      { seq: 1, stream: 'system', text: '$ pnpm typecheck', at },
      { seq: 2, stream: 'stdout', text: '> tsc -p tsconfig.node.json', at: at + 500 },
      { seq: 3, stream: 'stdout', text: '> tsc -p tsconfig.renderer.json', at: at + 900 },
      {
        seq: 4,
        stream: 'stderr',
        text: 'src/renderer/index.ts(3,21): error TS2307',
        at: at + 1_200,
      },
      {
        seq: 5,
        stream: 'stdout',
        text: 'ELIFECYCLE  Command failed with exit code 2',
        at: at + 1_600,
      },
    ],
  };
}

export function makeState(task: TaskView | null, at = NOW): WorkbenchState {
  const base = createInitialState(at, true, 'demo');
  if (task === null) return base;
  return {
    ...base,
    tasks: [task],
    sessions: [
      {
        taskId: task.taskId,
        projectId: 'grid-console',
        title: task.title,
        state: toWorkState(task),
        updatedAt: task.updatedAt,
        pendingDecision: task.pendingApproval === null ? 0 : 1,
      },
    ],
    activeTaskId: task.taskId,
  };
}

const PROJECTS: readonly ProjectSummary[] = [
  { projectId: 'grid-console', name: '电网调度中台', path: '/work/grid-console' },
];

const MODELS: readonly ModelOption[] = [
  { id: 'deepseek-chat', label: 'DeepSeek Chat', detail: 'deepseek.com' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', detail: 'deepseek.com' },
];

const ok = <T>(value: T): GatewayResult<T> => ({ ok: true, value });

/**
 * 可控假网关：与 K1 的 aster.v1.* 契约同形，按步骤返回 done / approval / diff。
 * `emit()` 让测试直接注入事件流，验证 reducer 与视图的真实响应。
 */
export class FakeGateway implements AppGateway {
  readonly available = true;
  readonly source = 'host' as const;
  approved = false;
  denied = false;
  diffApplied = false;
  cancelled = false;
  /** 真实调用记录：用于验证信任确认与重新绑定走的确实是同一条通道 */
  readonly openCalls: { path: string; rebindProjectId?: string }[] = [];
  readonly trustCalls: string[] = [];
  private task: TaskView;
  private readonly now: () => number;
  private readonly listeners = new Set<(event: AgentUiEvent) => void>();

  constructor(now: () => number = () => NOW) {
    this.now = now;
    this.task = makeTask({}, now());
  }

  get currentTask(): TaskView {
    return this.task;
  }

  emit(event: AgentUiEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  subscribe(listener: (event: AgentUiEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async listProjects(): Promise<GatewayResult<readonly ProjectSummary[]>> {
    return ok(PROJECTS);
  }

  async listSessions(): Promise<GatewayResult<readonly SessionSummary[]>> {
    return ok([
      {
        taskId: this.task.taskId,
        projectId: 'grid-console',
        title: this.task.title,
        state: toWorkState(this.task),
        updatedAt: this.task.updatedAt,
        pendingDecision: this.task.pendingApproval === null ? 0 : 1,
      },
    ]);
  }

  async createSession(
    projectId: string | null,
    title: string,
  ): Promise<GatewayResult<SessionSummary>> {
    return ok({
      taskId: `task-${String(this.now())}`,
      projectId: projectId ?? 'grid-console',
      title,
      state: 'W-DRAFT',
      updatedAt: this.now(),
      pendingDecision: 0,
    });
  }

  async loadTask(taskId: string): Promise<GatewayResult<TaskView>> {
    return ok({ ...this.task, taskId });
  }

  async pickFolder(): Promise<GatewayResult<string>> {
    return ok('/work/grid-console');
  }

  /** 测试桩：模拟真实 workspace.open 返回的稳定 projectId（路径基名同形） */
  async openWorkspace(path: string, rebindProjectId?: string): Promise<GatewayResult<string>> {
    this.openCalls.push(rebindProjectId === undefined ? { path } : { path, rebindProjectId });
    return ok(
      path
        .split('/')
        .filter((part) => part.length > 0)
        .at(-1) ?? path,
    );
  }

  async setWorkspaceTrust(workspaceId: string): Promise<GatewayResult<null>> {
    this.trustCalls.push(workspaceId);
    return ok(null);
  }

  async listModels(): Promise<GatewayResult<readonly ModelOption[]>> {
    return ok(MODELS);
  }

  async startTask(goal: string): Promise<GatewayResult<{ task: TaskView }>> {
    const at = this.now();
    this.task = makeTask(
      {
        goal,
        title: goal.slice(0, 24),
        createdAt: at,
        updatedAt: at,
        messages: [{ id: 'm1', role: 'user', text: goal, at }],
      },
      at,
    );
    this.emit({ type: 'turn.start', taskId: this.task.taskId });
    return ok({ task: this.task });
  }

  async cancelTurn(): Promise<GatewayResult<null>> {
    this.cancelled = true;
    this.task = { ...this.task, runtimeStatus: 'cancelled' };
    // 与真实宿主一致：取消终态由推送事件承载，渲染层不在本地伪造
    this.emit({ type: 'turn.cancelled', taskId: this.task.taskId });
    return ok(null);
  }

  async approvePlan(): Promise<GatewayResult<null>> {
    return ok(null);
  }

  async rejectPlan(): Promise<GatewayResult<null>> {
    return ok(null);
  }

  async runStep(
    _taskId: string,
    stepId: string,
  ): Promise<GatewayResult<import('../types.js').StepOutcome>> {
    const at = this.now();
    if (stepId === 's3' && !this.approved && !this.denied) {
      return ok({ kind: 'approval', request: makeApproval(at) });
    }
    if (stepId === 's4' && !this.diffApplied) {
      return ok({ kind: 'diff', diff: makeDiff(at) });
    }
    return ok({ kind: 'done', summary: `步骤 ${stepId} 完成` });
  }

  async decideApproval(
    _taskId: string,
    _id: string,
    decision: 'allowed' | 'denied',
  ): Promise<GatewayResult<null>> {
    if (decision === 'denied') this.denied = true;
    else this.approved = true;
    return ok(null);
  }

  async applyDiff(): Promise<GatewayResult<null>> {
    this.diffApplied = true;
    return ok(null);
  }

  async revertDiff(): Promise<GatewayResult<null>> {
    this.diffApplied = false;
    return ok(null);
  }

  /** 假网关：返回可断言的固定 terminalId，测试可自行 emit 终端事件 */
  async runTerminal(
    _sessionId: string,
    command: string,
  ): Promise<GatewayResult<{ terminalId: string }>> {
    this.terminalCommands.push(command);
    return ok({ terminalId: 'term-test' });
  }

  async cancelTerminal(): Promise<GatewayResult<{ cancelled: boolean }>> {
    return ok({ cancelled: true });
  }

  subscribeTerminal(): () => void {
    return () => undefined;
  }

  readonly terminalCommands: string[] = [];

  async openPreviewArtifact(): Promise<GatewayResult<null>> {
    return ok(null);
  }

  get preauthWindow(): number {
    return PREAUTH_WINDOW_MS;
  }
}
