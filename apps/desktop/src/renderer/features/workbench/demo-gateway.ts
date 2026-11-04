/**
 * 预览网关（仅开发/截图/测试使用）：完整走状态机的本地事件流。
 *
 * 它不是生产数据源；界面会显示「预览数据」标识。所有交互仍经控制器与 reducer，
 * 不直接改 DOM，因此与 K1 真实通道接入后的行为一致。
 *
 * 作者：Sam（@sam）
 */
import type {
  AgentUiEvent,
  AppGateway,
  ApprovalRequest,
  DiffProposal,
  ModelOption,
  Plan,
  ProjectSummary,
  SessionSummary,
  StepOutcome,
  TaskView,
} from './types.js';
import { toWorkState } from './machine.js';

const PROJECTS: readonly ProjectSummary[] = [
  { projectId: 'grid-console', name: '电网调度中台', path: '/work/grid-console' },
  { projectId: 'distribution-tools', name: '配网巡检工具', path: '/work/distribution-tools' },
  // 无会话项目：用于预览项目区的展开/收起状态
  { projectId: 'substation-config', name: '变电站配置中心', path: '/work/substation-config' },
];

const MODELS: readonly ModelOption[] = [
  { id: 'deepseek-chat', label: 'DeepSeek Chat', detail: 'deepseek.com' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', detail: 'deepseek.com' },
  { id: 'qwen-max', label: 'Qwen Max', detail: '私有化端点' },
];

const now = (): number => Date.now();

function planFor(taskId: string, goal: string): Plan {
  const at = now();
  return {
    planId: `${taskId}-plan`,
    taskId,
    goal,
    riskSummary: '2 个 R0/R1 步骤，1 个 R2 命令审批，1 个变更审阅',
    createdAt: at,
    steps: [
      {
        stepId: `${taskId}-s1`,
        title: '读取项目结构与依赖',
        summary: '扫描 workspace 清单与构建脚本，确认改动边界。',
        target: 'package.json · apps/desktop',
        risk: 'R0',
        acceptance: '列出受影响的包与入口文件',
        status: 'pending',
        gate: 'none',
      },
      {
        stepId: `${taskId}-s2`,
        title: '起草变更方案',
        summary: '在内存中生成补丁草案，不落盘。',
        target: 'renderer/features/workbench',
        risk: 'R1',
        acceptance: '补丁草案覆盖全部验收点',
        status: 'pending',
        gate: 'none',
      },
      {
        stepId: `${taskId}-s3`,
        title: '运行类型检查',
        summary: '执行 pnpm typecheck，捕获类型回归。',
        target: 'pnpm typecheck',
        risk: 'R2',
        acceptance: '退出码 0，无新增类型错误',
        status: 'pending',
        gate: 'approval',
      },
      {
        stepId: `${taskId}-s4`,
        title: '生成变更补丁',
        summary: '汇总为可审阅的 diff，并创建回退点。',
        target: '3 个文件',
        risk: 'R1',
        acceptance: '每个文件可逐块接受或拒绝',
        status: 'pending',
        gate: 'diff',
      },
      {
        stepId: `${taskId}-s5`,
        title: '汇总结果',
        summary: '记录验收结论与回退点，结束任务。',
        target: '任务摘要',
        risk: 'R0',
        acceptance: '结果写入会话，可继续追问',
        status: 'pending',
        gate: 'none',
      },
    ],
  };
}

function approvalFor(taskId: string): ApprovalRequest {
  const at = now();
  return {
    approvalRequestId: `${taskId}-appr`,
    taskId,
    stepId: `${taskId}-s3`,
    callId: `${taskId}-call-1`,
    tool: 'pnpm typecheck',
    risk: 'R2',
    summary: '需要在工作区执行类型检查命令，会读取 node_modules 并写入缓存。',
    preview: {
      command: 'corepack pnpm typecheck',
      paths: ['apps/desktop/src/renderer', 'packages/ui-kit'],
    },
    policySource: 'user',
    allowTaskScope: true,
    askedAt: at,
    expiresAt: at + 300_000,
  };
}

function diffFor(taskId: string): DiffProposal {
  const at = now();
  return {
    diffId: `${taskId}-diff`,
    taskId,
    checkpointId: `cp-${taskId.slice(-6)}`,
    createdAt: at,
    files: [
      {
        path: 'apps/desktop/src/renderer/features/workbench/views/app-shell.ts',
        status: 'modified',
        additions: 12,
        deletions: 4,
        binary: false,
        hunks: [
          {
            hunkId: 'h1',
            header: '@@ -54,7 +54,11 @@',
            decision: 'pending',
            lines: [
              {
                kind: 'context',
                oldLine: 54,
                newLine: 54,
                text: 'const element = el("div", { className: "pc-app" });',
              },
              {
                kind: 'del',
                oldLine: 55,
                newLine: null,
                text: 'element.append(skip, topbar, main);',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 55,
                text: 'element.append(skip, sidebar, main);',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 56,
                text: 'sidebar.append(newTaskButton, nav);',
              },
              {
                kind: 'context',
                oldLine: 56,
                newLine: 57,
                text: 'main.append(workbench.element, chat.element);',
              },
            ],
          },
        ],
      },
      {
        path: 'apps/desktop/src/renderer/features/workbench/styles/app.css',
        status: 'modified',
        additions: 24,
        deletions: 18,
        binary: false,
        hunks: [
          {
            hunkId: 'h2',
            header: '@@ -80,9 +80,12 @@',
            decision: 'pending',
            lines: [
              {
                kind: 'del',
                oldLine: 80,
                newLine: null,
                text: '.pc-app { grid-template-rows: 56px minmax(0, 1fr); }',
              },
              {
                kind: 'del',
                oldLine: 81,
                newLine: null,
                text: '.pc-topbar { border-bottom: 1px solid #dce2e8; }',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 80,
                text: '.pc-app { grid-template-columns: 260px minmax(0, 1fr); }',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 81,
                text: '.pc-sidebar { border-right: 1px solid #e6e8eb; }',
              },
              {
                kind: 'context',
                oldLine: 82,
                newLine: 82,
                text: '.pc-app__main { overflow: hidden; }',
              },
            ],
          },
        ],
      },
      {
        path: 'apps/desktop/src/renderer/features/workbench/views/composer.ts',
        status: 'added',
        additions: 96,
        deletions: 0,
        binary: false,
        hunks: [
          {
            hunkId: 'h3',
            header: '@@ -0,0 +1,12 @@',
            decision: 'pending',
            lines: [
              {
                kind: 'add',
                oldLine: null,
                newLine: 1,
                text: 'export function createComposer(handlers: ComposerHandlers): ComposerView {',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 2,
                text: '  const field = el("form", { className: "pc-prompt" });',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 3,
                text: '  const input = el("textarea", { attrs: { rows: "2" } });',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 4,
                text: '  const send = sendButton(handlers.onSend);',
              },
              {
                kind: 'add',
                oldLine: null,
                newLine: 5,
                text: '  return { element: field, input, update };',
              },
              { kind: 'add', oldLine: null, newLine: 6, text: '}' },
            ],
          },
        ],
      },
    ],
  };
}

function pastTask(
  taskId: string,
  projectId: string,
  title: string,
  goal: string,
  runtimeStatus: TaskView['runtimeStatus'],
  minutesAgo: number,
): { task: TaskView; session: SessionSummary } {
  const at = now() - minutesAgo * 60_000;
  const task: TaskView = {
    taskId,
    title,
    goal,
    createdAt: at,
    updatedAt: at + 60_000,
    runtimeStatus,
    plan: null,
    messages: [
      { id: `${taskId}-u1`, role: 'user', text: goal, at },
      {
        id: `${taskId}-a1`,
        role: 'assistant',
        text:
          runtimeStatus === 'completed'
            ? '已完成 5 个步骤，变更已应用并保留回退点 cp-4f21a0。'
            : '计划已生成，等待你批准后开始执行。',
        at: at + 30_000,
      },
    ],
    activities: [
      { id: `${taskId}-x1`, kind: 'step', text: '步骤 1/5 · 读取项目结构', at, status: 'success' },
    ],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: runtimeStatus === 'completed' ? '变更已应用，回退点已保留。' : null,
    pendingApproval: null,
  };
  return {
    task,
    session: {
      taskId,
      projectId,
      title,
      state: toWorkState(task),
      updatedAt: task.updatedAt,
      pendingDecision: 0,
    },
  };
}

interface DemoOptions {
  /** 事件间隔，截图时可调慢以便捕捉中间态 */
  readonly stepDelayMs?: number;
}

export function createDemoGateway(options: DemoOptions = {}): AppGateway {
  const delay = options.stepDelayMs ?? 240;
  const listeners = new Set<(event: AgentUiEvent) => void>();
  /** 记录已授权的审批，模拟"工具在授权后继续执行并完成步骤" */
  const approvedTasks = new Set<string>();
  const tasks = new Map<string, TaskView>();
  const sessions = new Map<string, SessionSummary>();
  const extraSessions: SessionSummary[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();

  for (const item of [
    pastTask(
      'demo-1',
      'grid-console',
      '梳理调度告警链路',
      '梳理告警从采集到推送的链路，标出可观测点。',
      'completed',
      42,
    ),
    pastTask(
      'demo-2',
      'grid-console',
      '补全巡检报告导出',
      '为巡检报告增加 CSV 导出与字段校验。',
      'awaiting_plan_approval',
      128,
    ),
    pastTask(
      'demo-3',
      'distribution-tools',
      '修复拓扑导入失败',
      '定位配网拓扑文件导入失败的原因。',
      'completed',
      300,
    ),
  ]) {
    tasks.set(item.task.taskId, item.task);
    sessions.set(item.session.taskId, item.session);
  }

  const emit = (event: AgentUiEvent): void => {
    for (const listener of listeners) listener(event);
  };

  const later = (fn: () => void, ms: number): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
  };

  return {
    available: true,
    source: 'demo',
    // 预览适配器没有真实工作区：终端入口不显示，也不提供假执行
    terminalAvailable: false,
    async listProjects() {
      return { ok: true, value: PROJECTS };
    },
    async listSessions(projectId) {
      const list = [...sessions.values(), ...extraSessions].filter(
        (session) => session.projectId === projectId,
      );
      return { ok: true, value: list.sort((a, b) => b.updatedAt - a.updatedAt) };
    },
    async createSession(projectId, title) {
      const id = `demo-${String(Date.now())}`;
      const session: SessionSummary = {
        taskId: id,
        projectId: projectId ?? 'grid-console',
        title,
        state: 'W-DRAFT',
        updatedAt: now(),
        pendingDecision: 0,
      };
      extraSessions.unshift(session);
      return { ok: true, value: session };
    },
    async pickFolder() {
      await new Promise<void>((resolve) => later(() => resolve(), 60));
      return { ok: true, value: '/work/grid-console' };
    },
    async openWorkspace(path) {
      // 预览态固定示例项目，不读取真实文件系统
      void path;
      return { ok: true, value: 'grid-console' };
    },
    async setWorkspaceTrust() {
      // 演示适配器无真实文件系统，信任不产生副作用
      return { ok: true, value: null };
    },
    async listModels() {
      return { ok: true, value: MODELS };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async runTerminal() {
      return {
        ok: false,
        error: {
          code: 'ASTER-IPC-UNIMPLEMENTED',
          message: '预览场景不提供终端执行。',
          recoverAction: 'retry' as const,
        },
      };
    },
    async cancelTerminal() {
      return { ok: true, value: { cancelled: false } };
    },
    subscribeTerminal() {
      return () => undefined;
    },
    async startTask(goal, _context, at) {
      const taskId = `demo-task-${String(at)}`;
      emit({ type: 'turn.start', taskId });
      const base: TaskView = {
        taskId,
        title: goal.length > 24 ? `${goal.slice(0, 24)}…` : goal,
        goal,
        createdAt: at,
        updatedAt: at,
        runtimeStatus: 'planning',
        plan: null,
        messages: [{ id: `${taskId}-m1`, role: 'user', text: goal, at }],
        activities: [],
        approvals: [],
        preauth: null,
        diff: null,
        diffAppliedAt: null,
        diffRevertedAt: null,
        terminal: null,
        summary: null,
        pendingApproval: null,
      };
      tasks.set(taskId, base);
      const session: SessionSummary = {
        taskId,
        projectId: 'grid-console',
        title: base.title,
        state: 'W-DRAFT',
        updatedAt: at,
        pendingDecision: 0,
      };
      extraSessions.unshift(session);

      const chunks = [
        '先确认工作区与依赖边界……',
        '读取到 3 个候选入口。',
        '我会先给出 5 步计划，其中类型检查需要你审批一次，变更需要你审阅后应用。',
      ];
      chunks.forEach((chunk, index) => {
        later(() => emit({ type: 'text', taskId, delta: chunk }), delay * (index + 1));
      });
      later(
        () => {
          const plan = planFor(taskId, goal);
          const current = tasks.get(taskId);
          if (current !== undefined) tasks.set(taskId, { ...current, plan });
          emit({ type: 'text.end', taskId });
          emit({ type: 'plan', taskId, plan });
          emit({ type: 'retry.clear', taskId });
        },
        delay * (chunks.length + 2),
      );

      return { ok: true, value: { task: base } };
    },
    async cancelTurn(taskId) {
      const current = tasks.get(taskId);
      if (current === undefined) return { ok: true, value: null };
      tasks.set(taskId, {
        ...current,
        runtimeStatus: 'cancelled',
        summary: '已停止',
      });
      emit({ type: 'turn.cancelled', taskId });
      return { ok: true, value: null };
    },
    async approvePlan(taskId) {
      const current = tasks.get(taskId);
      if (current !== undefined) tasks.set(taskId, { ...current, runtimeStatus: 'executing' });
      return { ok: true, value: null };
    },
    async rejectPlan(taskId) {
      const current = tasks.get(taskId);
      if (current !== undefined) tasks.set(taskId, { ...current, runtimeStatus: 'cancelled' });
      return { ok: true, value: null };
    },
    async runStep(taskId, stepId) {
      await new Promise<void>((resolve) => later(resolve, delay));
      if (stepId.endsWith('-s2')) {
        const terminal = {
          taskId,
          command: 'corepack pnpm typecheck',
          cwd: '/work/grid-console',
          running: true,
          cancelledAt: null,
          lines: [
            { seq: 1, stream: 'system' as const, text: '启动类型检查', at: now() },
            {
              seq: 2,
              stream: 'stdout' as const,
              text: 'Scope: 3 of 4 workspace projects',
              at: now(),
            },
            {
              seq: 3,
              stream: 'stdout' as const,
              text: 'apps/desktop typecheck: tsc -p tsconfig.renderer.json',
              at: now(),
            },
          ],
        };
        emit({ type: 'terminal', taskId, terminal });
      }
      if (stepId.endsWith('-s3') && !approvedTasks.has(taskId)) {
        const request = approvalFor(taskId);
        const outcome: StepOutcome = { kind: 'approval', request };
        return { ok: true, value: outcome };
      }
      if (stepId.endsWith('-s3')) {
        emit({
          type: 'activity',
          taskId,
          line: {
            id: `${taskId}-a3`,
            kind: 'tool',
            text: '类型检查通过（退出码 0）',
            at: now(),
            status: 'success',
          },
        });
        return { ok: true, value: { kind: 'done', summary: '类型检查通过，退出码 0。' } };
      }
      if (stepId.endsWith('-s4')) {
        return { ok: true, value: { kind: 'diff', diff: diffFor(taskId) } };
      }
      if (stepId.endsWith('-s5')) {
        return { ok: true, value: { kind: 'done', summary: '验收通过，回退点已写入会话。' } };
      }
      return { ok: true, value: { kind: 'done', summary: '步骤完成，输出已归档。' } };
    },
    async decideApproval(taskId, approvalRequestId, decision) {
      const current = tasks.get(taskId);
      if (current !== undefined) tasks.set(taskId, { ...current, runtimeStatus: 'executing' });
      if (decision === 'allowed') approvedTasks.add(taskId);
      void approvalRequestId;
      return { ok: true, value: null };
    },
    async applyDiff(taskId, diffId, checkpointId) {
      await new Promise<void>((resolve) => later(resolve, delay));
      void diffId;
      void checkpointId;
      return { ok: true, value: null };
    },
    async revertDiff(taskId) {
      const current = tasks.get(taskId);
      if (current !== undefined) tasks.set(taskId, { ...current, diffAppliedAt: null });
      return { ok: true, value: null };
    },
    /** 预览模式不读真实磁盘：明确失败，避免用假数据撑起文件树/编辑器 */
    fs: {
      async readDir() {
        return {
          ok: false as const,
          error: {
            code: 'ASTER-IPC-UNIMPLEMENTED',
            message: '预览模式不读取真实目录。',
            recoverAction: 'retry',
          },
        };
      },
      async readFile() {
        return {
          ok: false as const,
          error: {
            code: 'ASTER-IPC-UNIMPLEMENTED',
            message: '预览模式不读取真实文件。',
            recoverAction: 'retry',
          },
        };
      },
      async saveFile() {
        return {
          ok: false as const,
          error: {
            code: 'ASTER-IPC-UNIMPLEMENTED',
            message: '预览模式不写入磁盘。',
            recoverAction: 'retry',
          },
        };
      },
    },
    async openPreviewArtifact() {
      // 演示模式没有真实产物目录，明确失败而不是伪造“已打开”
      return {
        ok: false,
        error: {
          code: 'ASTER-IPC-UNIMPLEMENTED',
          message: '演示模式不支持打开产物。',
          recoverAction: 'manual_takeover',
        },
      };
    },
    async loadTask(taskId) {
      const task = tasks.get(taskId);
      if (task === undefined) {
        return {
          ok: false,
          error: {
            code: 'ASTER-FS-NOT-FOUND',
            message: '预览会话不存在。',
            recoverAction: 'retry',
          },
        };
      }
      return { ok: true, value: task };
    },
  };
}

export function demoModelList(): readonly ModelOption[] {
  return MODELS;
}
