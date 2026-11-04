/**
 * 工作台控制器：把视图事件接到状态机与网关。
 *
 * 自动推进（D-37-01）由 `pump()` 体现：计划批准后循环执行 running 步骤，
 * 直到网关返回审批或 diff 事件（进入 W-GATE）、步骤失败或全部完成。
 * 文本增量与计划就绪来自网关事件流（K1: aster.v1.agent.events），
 * 所有副作用都经过网关；网关不可用时只进入错误态，不伪造结果。
 *
 * 作者：Sam（@sam）
 */
import type { TerminalEvent, TerminalExitEvent } from '@aster/contracts';
import {
  TERMINAL_LINE_LIMIT,
  activeTask,
  createInitialState,
  currentStep,
  reduce,
} from './machine.js';
import type { WorkbenchAction } from './machine.js';
import type {
  AgentUiEvent,
  AppGateway,
  ApprovalScope,
  GatewayResult,
  PageId,
  StepOutcome,
  TaskView,
  TerminalLine,
  TerminalState,
  TrustPromptInput,
  UiError,
  UiPreferences,
  WorkbenchState,
} from './types.js';

export interface ControllerOptions {
  readonly now?: () => number;
  readonly autoTick?: boolean;
  /** 模型切换持久化（本机偏好，非运行时真相） */
  readonly persistModel?: (modelId: string) => void;
  /** settings.get 回传的已选端点；仅在本地无最近选择时用于回填选择器 */
  readonly preferredModelId?: string | null;
  /** 打开目录/最近项目后的用户确认；缺失时按“仅浏览”处理，绝不默认信任 */
  readonly askTrust?: (input: TrustPromptInput) => Promise<'trusted' | 'restricted'>;
}

const TOAST_MS = 3_000;
const MODEL_STORAGE_KEY = 'aster.ui.model';

/** 无真实变更上下文时返回错误信封，避免按钮路径出现“假成功” */
function noDiff(): GatewayResult<null> {
  return {
    ok: false,
    error: {
      code: 'ASTER-TASK-STATE-INVALID',
      message: '没有可应用的变更。',
      recoverAction: 'retry',
    },
  };
}

/** 变更上下文只认真实 ID：优先 runStep 返回的 DiffProposal，其次宿主推送的 diffRef */
function diffRefOf(task: TaskView): { diffId: string; checkpointId: string } | null {
  if (task.diff !== null) {
    return { diffId: task.diff.diffId, checkpointId: task.diff.checkpointId };
  }
  return task.diffRef ?? null;
}

export class WorkbenchController {
  private state: WorkbenchState;
  private readonly listeners = new Set<(state: WorkbenchState) => void>();
  private readonly now: () => number;
  private readonly gateway: AppGateway;
  private readonly unsubscribe: () => void;
  private readonly preferredModelId: string | null;
  private readonly savedModelId: string | null;
  private readonly askTrust:
    | ((input: TrustPromptInput) => Promise<'trusted' | 'restricted'>)
    | null;
  /** 本次会话内的工作区确认结果：不落盘，重启后重新确认 */
  private readonly trustDecisions = new Map<string, 'trusted' | 'restricted'>();
  private pumping = false;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** 终端输出事件订阅：与 agent 事件订阅同构，销毁时一并摘除 */
  private readonly unsubscribeTerminal: () => void;
  /** taskId → 渲染层终端状态（按任务保存，切走再切回仍能看到输出） */
  private readonly terminalStates = new Map<string, TerminalState>();

  constructor(gateway: AppGateway, options: ControllerOptions = {}) {
    this.gateway = gateway;
    this.now = options.now ?? (() => Date.now());
    this.preferredModelId = options.preferredModelId ?? null;
    this.askTrust = options.askTrust ?? null;
    this.state = createInitialState(this.now(), gateway.available, gateway.source);
    this.savedModelId = readSavedModel();
    if (this.savedModelId !== null) {
      this.state = reduce(this.state, {
        type: 'composer.patch',
        patch: { modelId: this.savedModelId },
      });
    }
    this.unsubscribe = gateway.subscribe((event) => this.applyEvent(event));
    this.unsubscribeTerminal = gateway.subscribeTerminal((event) => this.applyTerminalEvent(event));
    if (options.autoTick === true) {
      this.ticker = setInterval(() => {
        this.tick(this.now());
      }, 1_000);
    }
    this.persistModel = options.persistModel ?? writeSavedModel;
  }

  private readonly persistModel: (modelId: string) => void;

  getState(): WorkbenchState {
    return this.state;
  }

  get gatewayAvailable(): boolean {
    return this.gateway.available;
  }

  /** 只有网关真的接到终端通道时才暴露入口，避免空壳按钮 */
  get terminalAvailable(): boolean {
    return this.gateway.terminalAvailable === true;
  }

  subscribe(listener: (state: WorkbenchState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  destroy(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.unsubscribe();
    this.unsubscribeTerminal();
    this.listeners.clear();
  }

  setPage(page: PageId): void {
    this.commit({ type: 'page', page });
  }

  setDraft(value: string): void {
    this.commit({ type: 'draft', value });
  }

  /** 启动装载：项目、会话、模型都来自宿主；失败只记录原因，不清空已有界面 */
  async boot(): Promise<void> {
    const models = await this.gateway.listModels();
    if (models.ok) {
      this.commit({ type: 'models', models: models.value });
      // 回填顺序：最近一次选择（localStorage）→ settings.get 的已选端点 → 列表首项。
      // 不固定取首项，避免用户已选端点被列表顺序覆盖。
      const available = new Set(models.value.map((model) => model.id));
      const candidate = [this.savedModelId, this.preferredModelId].find(
        (id): id is string => id !== null && available.has(id),
      );
      const target =
        candidate ??
        (available.has(this.state.composer.modelId) ? this.state.composer.modelId : undefined) ??
        models.value[0]?.id;
      if (target !== undefined && target !== this.state.composer.modelId) {
        this.commit({ type: 'composer.patch', patch: { modelId: target } });
      }
    }
    const projects = await this.gateway.listProjects();
    if (!projects.ok) {
      this.commit({ type: 'toast', message: projects.error.message });
      return;
    }
    this.commit({ type: 'projects.loaded', projects: projects.value });
    const first = projects.value[0];
    if (first !== undefined) await this.loadSessions(first.projectId);
  }

  private async loadSessions(projectId: string): Promise<void> {
    const result = await this.gateway.listSessions(projectId);
    if (!result.ok) {
      this.commit({ type: 'toast', message: result.error.message });
      return;
    }
    this.commit({ type: 'sessions.loaded', sessions: result.value });
  }

  async refreshProjects(): Promise<void> {
    this.commit({ type: 'error', error: null });
    const projects = await this.gateway.listProjects();
    if (!projects.ok) {
      this.commit({ type: 'error', error: projects.error });
      return;
    }
    this.commit({ type: 'projects.loaded', projects: projects.value });
    const active = this.state.activeProjectId ?? projects.value[0]?.projectId;
    if (active !== undefined) await this.loadSessions(active);
    this.commit({ type: 'toast', message: '项目列表已刷新' });
  }

  /**
   * 选择项目。`askTrust` 为用户点击最近项目时传入：先真实 workspace.open，
   * 再按本次会话记录决定是否弹信任确认（同一工作区不重复弹）。
   */
  async selectProject(projectId: string, askTrust = false): Promise<void> {
    const project = this.state.projects.find((item) => item.projectId === projectId);
    if (askTrust && project !== undefined) {
      const opened = await this.gateway.openWorkspace(project.path);
      if (!opened.ok) {
        this.commit({ type: 'error', error: opened.error });
      } else {
        // 重新 open 会把宿主 descriptor 还原为 restricted；已确认过的工作区在此静默恢复信任
        const decision = await this.resolveWorkspaceTrust(opened.value, project.path, project.name);
        if (decision === 'restricted') {
          this.commit({ type: 'toast', message: '仅浏览：Agent 不会写入此目录' });
        }
      }
    }
    this.commit({ type: 'project.selected', projectId });
    this.commit({ type: 'project.expanded', projectId, expanded: true });
    await this.loadSessions(projectId);
  }

  async toggleProject(projectId: string): Promise<void> {
    const expanded = !this.state.expandedProjectIds.includes(projectId);
    this.commit({ type: 'project.expanded', projectId, expanded });
    if (expanded) await this.loadSessions(projectId);
  }

  filterProjects(value: string): void {
    this.commit({ type: 'project.filter', value });
  }

  setProjectsCollapsed(collapsed: boolean): void {
    this.commit({ type: 'projects.collapse', collapsed });
  }

  async selectSession(taskId: string): Promise<void> {
    const existing = this.state.tasks.find((task) => task.taskId === taskId);
    if (existing !== undefined) {
      this.commit({ type: 'session.selected', taskId });
      return;
    }
    const result = await this.gateway.loadTask(taskId);
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return;
    }
    this.commit({ type: 'task.restored', task: result.value });
  }

  /** 新建任务：立即回到空输入态；会话落库需要宿主通道，失败时明确提示 */
  async newTask(): Promise<void> {
    this.commit({ type: 'new.task', at: this.now() });
    const result = await this.gateway.createSession(this.state.activeProjectId, '未命名任务');
    if (result.ok) {
      this.commit({ type: 'session.created', session: result.value });
      return;
    }
    this.commit({ type: 'toast', message: result.error.message });
  }

  tick(now: number): void {
    const task = activeTask(this.state);
    const pending = task?.pendingApproval ?? null;
    // 到期前先把拒绝决定回传 runtime，再本地收口；否则 runtime 会一直停在 executing
    if (task !== null && pending !== null && now >= pending.request.expiresAt) {
      const requestId = pending.request.approvalRequestId;
      void this.gateway
        .decideApproval(task.taskId, requestId, 'denied', 'once', now)
        .then((result) => {
          if (!result.ok) this.commit({ type: 'error', error: result.error });
        });
    }
    this.commit({ type: 'clock', now });
  }

  async send(): Promise<void> {
    const goal = this.state.draft.trim();
    if (goal.length === 0 || this.state.busy) return;
    this.commit({ type: 'error', error: null });
    this.commit({ type: 'busy', value: true });
    this.commit({ type: 'cancel.requested', value: false });
    const result = await this.gateway.startTask(
      goal,
      {
        permission: this.state.composer.permission,
        modelId: this.state.composer.modelId,
        workspacePath: this.state.composer.workspacePath,
        attachments: this.state.composer.attachments,
        sessionId: this.state.activeTaskId,
        projectId: this.state.activeProjectId,
        history: activeTask(this.state)?.messages ?? [],
      },
      this.now(),
    );
    if (!result.ok) {
      this.commit({ type: 'busy', value: false });
      this.commit({ type: 'error', error: result.error });
      return;
    }
    // task.created 会重置 cancelRequested，先暂存用户点“停止”的意图
    const cancelledWhileSending = this.state.cancelRequested;
    this.commit({ type: 'task.created', task: result.value.task });
    this.commit({ type: 'composer.patch', patch: { attachments: [] } });
    if (cancelledWhileSending) {
      const created = activeTask(this.state);
      if (created !== null) await this.halt(created);
      return;
    }
    // 计划在 agent.send 内同步生成，plan 事件早于 task.created 到达时会被丢弃；
    // 以宿主回传的计划为准补一次自动推进（无 approval 门时），避免回合停在计划态
    const planned = activeTask(this.state);
    if (
      planned !== null &&
      planned.runtimeStatus === 'executing' &&
      planned.plan !== null &&
      planned.plan !== undefined &&
      !planned.plan.steps.some((step) => step.gate === 'approval')
    ) {
      this.commit({ type: 'plan.approved', at: this.now() });
      void this.pump();
    }
  }

  async stop(): Promise<void> {
    if (!this.state.busy) return;
    const task = activeTask(this.state);
    if (task === null) {
      // agent.send 仍在途、任务尚未建立：先记取消意图，回包后立即中止，避免“停止”变成空按钮
      this.commit({ type: 'cancel.requested', value: true });
      return;
    }
    await this.halt(task);
  }

  /** 中止已建任务：只发取消请求，cancelled 终态由宿主 turn.done 推送 */
  private async halt(task: TaskView): Promise<void> {
    this.commit({ type: 'cancel.requested', value: true });
    const result = await this.gateway.cancelTurn(task.taskId, this.now());
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      this.commit({ type: 'cancel.requested', value: false });
    }
  }

  async approvePlan(): Promise<void> {
    const task = activeTask(this.state);
    if (task?.plan === null || task?.plan === undefined) return;
    const result = await this.gateway.approvePlan(task.taskId, task.plan.planId, this.now());
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return;
    }
    this.commit({ type: 'plan.approved', at: this.now() });
    await this.pump();
  }

  async rejectPlan(): Promise<void> {
    const task = activeTask(this.state);
    if (task?.plan === null || task?.plan === undefined) return;
    const result = await this.gateway.rejectPlan(task.taskId, task.plan.planId, this.now());
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return;
    }
    this.commit({ type: 'plan.rejected', at: this.now() });
  }

  async allowOnce(): Promise<void> {
    await this.decide('allowed', 'once');
  }

  async allowTask(): Promise<void> {
    await this.decide('allowed', 'task');
  }

  async deny(): Promise<void> {
    await this.decide('denied', 'once');
  }

  private async decide(decision: 'allowed' | 'denied', scope: ApprovalScope): Promise<void> {
    const task = activeTask(this.state);
    const request = task?.pendingApproval?.request;
    if (task === null || request === undefined) return;
    const result = await this.gateway.decideApproval(
      task.taskId,
      request.approvalRequestId,
      decision,
      scope,
      this.now(),
    );
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return;
    }
    this.commit({ type: 'approval.decided', decision, scope, at: this.now() });
    if (decision === 'allowed') await this.pump();
  }

  revokePreauth(): void {
    this.commit({ type: 'preauth.revoked', at: this.now() });
  }

  /** 关闭错误/轻提示，不改变任务状态 */
  dismissFeedback(): void {
    this.commit({ type: 'error', error: null });
    this.commit({ type: 'toast', message: null });
    this.commit({ type: 'composer.patch', patch: { openMenu: null } });
  }

  setHunkDecision(hunkId: string, decision: 'accepted' | 'rejected'): void {
    this.commit({ type: 'diff.hunk', hunkId, decision });
  }

  async applyDiff(): Promise<GatewayResult<null>> {
    const task = activeTask(this.state);
    if (task === null) return noDiff();
    const ref = diffRefOf(task);
    if (ref === null) return noDiff();
    if (task.diffAppliedAt !== null || task.diffRevertedAt !== null)
      return { ok: true, value: null };
    const result = await this.gateway.applyDiff(
      task.taskId,
      ref.diffId,
      ref.checkpointId,
      this.now(),
    );
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return result;
    }
    this.commit({ type: 'diff.applied', at: this.now() });
    const step = currentStep(task);
    if (step !== null) {
      this.commit({
        type: 'step.completed',
        stepId: step.stepId,
        summary: '变更已应用',
        at: this.now(),
      });
    }
    await this.pump();
    return { ok: true, value: null };
  }

  async revertDiff(): Promise<GatewayResult<null>> {
    const task = activeTask(this.state);
    if (task === null || task.diffAppliedAt === null) return noDiff();
    const ref = diffRefOf(task);
    if (ref === null) return noDiff();
    const result = await this.gateway.revertDiff(
      task.taskId,
      ref.diffId,
      ref.checkpointId,
      this.now(),
    );
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return result;
    }
    this.commit({ type: 'diff.reverted', at: this.now() });
    return { ok: true, value: null };
  }

  /**
   * P1 终端：sessionId 取当前活动任务（本仓会话与任务同 ID）。
   * 无任务时不伪造 terminalId，直接返回可读失败。
   */
  async runTerminal(command: string): Promise<GatewayResult<{ terminalId: string }>> {
    const task = activeTask(this.state);
    if (task === null) {
      return {
        ok: false,
        error: {
          code: 'ASTER-IPC-INVALID-ARGS',
          message: '请先打开任务再运行命令。',
          recoverAction: 'retry',
        },
      };
    }
    const result = await this.gateway.runTerminal(task.taskId, command);
    if (!result.ok) return result;
    // 真实 terminalId 落到界面状态：输出事件按 sessionId 追加，取消按钮用它
    const initial: TerminalState = {
      taskId: task.taskId,
      command,
      // 工作目录由主进程按会话解析，渲染层拿不到也不伪造
      cwd: '',
      running: true,
      cancelledAt: null,
      terminalId: result.value.terminalId,
      lines: [{ seq: 1, stream: 'system', text: `$ ${command}`, at: this.now() }],
    };
    this.terminalStates.set(task.taskId, initial);
    this.commit({ type: 'agent.terminal', taskId: task.taskId, terminal: initial });
    return result;
  }

  cancelTerminal(terminalId: string): Promise<GatewayResult<{ cancelled: boolean }>> {
    return this.gateway.cancelTerminal(terminalId);
  }

  subscribeTerminal(listener: (event: TerminalEvent) => void): () => void {
    return this.gateway.subscribeTerminal(listener);
  }

  setModel(modelId: string): void {
    this.commit({ type: 'composer.patch', patch: { modelId, openMenu: null } });
    this.persistModel(modelId);
    this.commit({ type: 'toast', message: `已切换模型：${modelId}` });
  }

  toggleMenu(menu: WorkbenchState['composer']['openMenu']): void {
    this.commit({
      type: 'composer.patch',
      patch: { openMenu: this.state.composer.openMenu === menu ? null : menu },
    });
  }

  closeMenu(): void {
    this.commit({ type: 'composer.patch', patch: { openMenu: null } });
  }

  async pickWorkspace(): Promise<void> {
    const result = await this.gateway.pickFolder();
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return;
    }
    const path = result.value;
    // 只选路径不算生效：必须真实 workspace.open，拿到 projectId 才能关联会话
    const opened = await this.gateway.openWorkspace(path);
    if (!opened.ok) {
      this.commit({ type: 'error', error: opened.error });
      return;
    }
    const projectId = opened.value;
    const name =
      path
        .split('/')
        .filter((part) => part.length > 0)
        .at(-1) ?? path;
    this.commit({
      type: 'projects.loaded',
      projects: [
        ...this.state.projects.filter((project) => project.projectId !== projectId),
        { projectId, name, path },
      ],
    });
    this.commit({ type: 'project.selected', projectId });
    this.commit({ type: 'composer.patch', patch: { workspacePath: path, openMenu: null } });
    // 用户确认目录信任后才允许 Agent 写入；取消则保持 restricted
    const trust = await this.resolveWorkspaceTrust(projectId, path, name);
    this.commit({
      type: 'toast',
      message: trust === 'trusted' ? `已打开工作区：${name}` : '仅浏览：Agent 不会写入此目录',
    });
  }

  /**
   * 本次会话内的信任决定：
   * - 已确认过的工作区不再弹窗；trusted 在重新 open 后静默恢复；
   * - 首次打开必须由用户显式确认，缺失确认入口时按 restricted；
   * - 信任只作用于宿主进程内 descriptor，不写入任何偏好文件。
   */
  private async resolveWorkspaceTrust(
    projectId: string,
    path: string,
    name: string,
  ): Promise<'trusted' | 'restricted'> {
    const known = this.trustDecisions.get(projectId);
    if (known === 'restricted') return 'restricted';
    if (known === 'trusted') {
      return (await this.applyWorkspaceTrust(projectId)) ? 'trusted' : 'restricted';
    }
    const decision =
      this.askTrust === null ? 'restricted' : await this.askTrust({ projectId, path, name });
    if (decision === 'restricted') {
      this.trustDecisions.set(projectId, 'restricted');
      return 'restricted';
    }
    const applied = await this.applyWorkspaceTrust(projectId);
    this.trustDecisions.set(projectId, applied ? 'trusted' : 'restricted');
    return applied ? 'trusted' : 'restricted';
  }

  private async applyWorkspaceTrust(projectId: string): Promise<boolean> {
    const result = await this.gateway.setWorkspaceTrust(projectId, 'trusted');
    if (!result.ok) {
      this.commit({ type: 'error', error: result.error });
      return false;
    }
    return true;
  }

  setPreferences(preferences: UiPreferences): void {
    this.commit({ type: 'preferences', preferences });
  }

  openPalette(): void {
    this.commit({ type: 'palette', open: true });
  }

  closePalette(): void {
    this.commit({ type: 'palette', open: false });
  }

  async runPaletteAction(action: string): Promise<void> {
    this.commit({ type: 'palette', open: false });
    if (action === 'new-task') {
      await this.newTask();
      return;
    }
    if (action === 'open-settings') {
      this.setPage('settings');
      return;
    }
    if (action === 'cancel-turn') {
      await this.stop();
      return;
    }
    if (action === 'refresh-projects') {
      await this.refreshProjects();
    }
  }

  /**
   * 终端推送 → 任务状态。只更新本次界面发起过的 terminalId 对应的任务，
   * 未知终端（例如重连后宿主遗留的进程）不猜测归属。
   */
  private applyTerminalEvent(event: TerminalEvent): void {
    const previous = this.terminalStates.get(event.sessionId);
    if (previous === undefined) return;
    if (previous.terminalId !== undefined && previous.terminalId !== event.terminalId) return;
    const at = this.now();
    const line: TerminalLine =
      event.type === 'terminal.lines'
        ? {
            seq: event.seq,
            // 截断标记由主进程置位；用 system 流表达，避免被当成普通 stdout
            stream: event.truncated ? 'system' : event.stream,
            text: event.text,
            at,
            ...(event.truncated ? { truncated: true } : {}),
          }
        : {
            seq: event.seq,
            stream: 'system',
            text: exitSummary(event),
            at,
            ...(event.truncated ? { truncated: true } : {}),
          };
    const next: TerminalState = {
      ...previous,
      lines: [...previous.lines, line].slice(-TERMINAL_LINE_LIMIT),
      ...(event.type === 'terminal.exit'
        ? {
            running: false,
            cancelledAt: event.cancelled ? at : previous.cancelledAt,
          }
        : {}),
    };
    this.terminalStates.set(event.sessionId, next);
    this.commit({ type: 'agent.terminal', taskId: event.sessionId, terminal: next });
  }

  private applyEvent(event: AgentUiEvent): void {
    const at = this.now();
    switch (event.type) {
      case 'text':
        this.commit({ type: 'agent.text', taskId: event.taskId, delta: event.delta });
        break;
      case 'text.end':
        this.commit({ type: 'agent.text.end', taskId: event.taskId });
        break;
      case 'retrying':
        this.commit({
          type: 'retry.status',
          taskId: event.taskId,
          attempt: event.attempt,
        });
        break;
      case 'retry.clear':
        // 宿主 turn.done / 失败到达：重试行、流式状态与 busy 一起收口
        this.commit({ type: 'retry.clear', taskId: event.taskId });
        this.commit({ type: 'agent.text.end', taskId: event.taskId });
        this.commit({ type: 'busy', value: false });
        this.commit({ type: 'cancel.requested', value: false });
        break;
      case 'plan': {
        if (this.state.activeTaskId !== event.taskId) break;
        this.commit({ type: 'plan.ready', plan: event.plan });
        // 现行运行时不再支持步骤级审批：无 approval 门的计划到达即自动推进，
        // 不走 agent.approve（主进程对该 ID 没有 waiter）。残留 approval 门属旧协议，
        // 保留手动批准入口以便显式暴露，而不是假装已批准。
        const hasApprovalGate = event.plan.steps.some((step) => step.gate === 'approval');
        if (!hasApprovalGate) {
          this.commit({ type: 'plan.approved', at });
          void this.pump();
        }
        break;
      }
      case 'activity':
        this.commit({ type: 'agent.activity', taskId: event.taskId, line: event.line });
        break;
      case 'terminal':
        this.commit({ type: 'agent.terminal', taskId: event.taskId, terminal: event.terminal });
        break;
      case 'settled':
        this.commit({
          type: 'task.settled',
          status: 'completed',
          summary: event.summary,
          at,
        });
        break;
      case 'diff':
        // 宿主推送的文件统计与真实 ID：有 ID 才允许应用/回滚
        if (this.state.activeTaskId === event.taskId) {
          this.commit({
            type: 'diff.preview',
            files: event.files,
            diffRef:
              event.diffId !== null && event.checkpointId !== null
                ? { diffId: event.diffId, checkpointId: event.checkpointId }
                : null,
          });
        }
        break;
      case 'turn.start':
        this.commit({ type: 'busy', value: true });
        break;
      case 'turn.cancelled':
        this.commit({ type: 'agent.text.end', taskId: event.taskId });
        this.commit({ type: 'retry.clear', taskId: event.taskId });
        this.commit({
          type: 'task.settled',
          status: 'cancelled',
          summary: '已停止',
          at,
        });
        this.commit({ type: 'busy', value: false });
        this.commit({ type: 'cancel.requested', value: false });
        break;
      case 'turn.error':
        this.commit({ type: 'agent.text.end', taskId: event.taskId });
        this.commit({ type: 'retry.clear', taskId: event.taskId });
        this.commit({ type: 'error', error: event.error });
        this.commit({ type: 'busy', value: false });
        this.commit({ type: 'cancel.requested', value: false });
        break;
      default:
        break;
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let guard = 0; guard < 64; guard += 1) {
        const task = activeTask(this.state);
        if (task === null || task.runtimeStatus !== 'executing') break;
        const step = currentStep(task);
        if (step === null) break;
        const result = await this.gateway.runStep(task.taskId, step.stepId, this.now());
        if (!result.ok) {
          this.commit({
            type: 'step.failed',
            stepId: step.stepId,
            error: result.error,
            at: this.now(),
          });
          this.commit({ type: 'error', error: result.error });
          break;
        }
        if (!this.applyOutcome(step.stepId, result.value)) break;
      }
    } finally {
      this.pumping = false;
    }
  }

  /** 返回 true 表示可继续自动推进 */
  private applyOutcome(stepId: string, outcome: StepOutcome): boolean {
    const at = this.now();
    if (outcome.kind === 'done') {
      this.commit({ type: 'step.completed', stepId, summary: outcome.summary, at });
      return true;
    }
    if (outcome.kind === 'approval') {
      this.commit({ type: 'approval.requested', request: outcome.request });
      return false;
    }
    if (outcome.kind === 'diff') {
      this.commit({ type: 'diff.proposed', diff: outcome.diff });
      return false;
    }
    this.commit({ type: 'step.failed', stepId, error: outcome.error, at });
    this.commit({ type: 'error', error: outcome.error });
    return false;
  }

  private commit(action: WorkbenchAction): void {
    const next = reduce(this.state, action);
    // 归约器用同一引用表示“无变化”（如无审批时的每秒 clock）：
    // 此时不通知监听者，避免外壳每秒整树重渲染。
    if (next === this.state) return;
    this.state = next;
    if (action.type === 'toast' || action.type === 'diff.applied') {
      this.scheduleToastClear();
    }
    for (const listener of this.listeners) listener(this.state);
  }

  private scheduleToastClear(): void {
    if (this.state.toast === null) return;
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.commit({ type: 'toast', message: null });
    }, TOAST_MS);
  }

  /** 轻提示（不进任务状态），用于“未启用语音”等明确反馈 */
  notify(message: string): void {
    this.commit({ type: 'toast', message });
  }

  /** 测试/接入方可直接派发契约错误，呈错误态占位 */
  showError(error: UiError): void {
    this.commit({ type: 'error', error });
  }
}

/** 终端退出摘要：只陈述主进程给出的真实事实（退出码/信号/取消/超时/截断） */
function exitSummary(event: TerminalExitEvent): string {
  const parts: string[] = [];
  if (event.cancelled) parts.push('已取消');
  else if (event.timedOut) parts.push('已超时');
  if (event.code !== null) parts.push(`退出码 ${String(event.code)}`);
  else if (event.signal !== null) parts.push(`信号 ${event.signal}`);
  if (event.truncated) parts.push('输出已截断');
  return `进程结束：${parts.length === 0 ? '无退出信息' : parts.join(' · ')}`;
}

function readSavedModel(): string | null {
  try {
    return localStorage.getItem(MODEL_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSavedModel(modelId: string): void {
  try {
    localStorage.setItem(MODEL_STORAGE_KEY, modelId);
  } catch {
    // 隐私模式忽略
  }
}
