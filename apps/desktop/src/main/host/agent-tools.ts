/**
 * 桌面主进程的工具运行时（spec/54 §2–§4、§7、spec/57 §1）。
 *
 * 职责边界：
 * - 只负责「装配 ToolBus + 注入工作区/快照/审批/日志端口」，不实现回合业务闭环；
 * - 模型可见的写路径只有 fs.propose_patch（只出 diff + checkpoint，不落盘）；
 *   fs.write_file / fs.apply_patch 保留为内部执行器，仅供用户 applyDiff 触发的落盘使用，
 *   不登记 schema、不进 listTools，并在 call() 入口对直接调用显式拒绝；
 * - 审批令牌仅由「用户已通过 applyDiff 审阅」的调用方签发，令牌一次性、绑定参数哈希。
 *
 * 作者：Sam（@sam）
 */
import {
  AgentRuntimeError,
  ApprovalService,
  BROWSER_EXECUTORS,
  EMPTY_METRICS,
  EventJournal,
  ToolBus,
  assertDescriptor,
  applyPatchTool,
  createMemoryEventSink,
  createMarketTools,
  InMemoryTodoStore,
  listDirTool,
  proposePatchTool,
  readFileTool,
  readOptionalBoolean,
  readOptionalString,
  readString,
  sha256Text,
  assertRealPathInside,
  toWorkspaceRelative,
  MAX_WRITE_BYTES,
  DEFAULT_MAX_READ_BYTES,
  type CheckpointPort,
  type CommandRunner,
  type MarketToolPort,
  type TaskPlan,
  type TaskRecord,
  type PreviewToolPort,
  type ToolContext,
  type ToolDescriptor,
  type ToolExecution,
  type ToolExecutor,
  type ToolInvocation,
  type ToolRegistry,
  type ToolResult,
} from '@aster/agent-runtime';
import { saveTextFile, type WorkspaceFsErrorCode, type WorkspaceRoot } from '@aster/workspace-fs';

/** 单回合累计写入上限：超限拒绝后续写入（单文件上限见 DEFAULT_MAX_READ_BYTES） */
const MAX_TURN_WRITE_BYTES = MAX_WRITE_BYTES;

/**
 * workspace-fs 的错误码收敛到运行时错误码：
 * 只读是权限语义；DISK-FULL/INVALID-ARGS/INTERNAL 未登记进运行时集合，统一降为 INTERNAL 并保留原码。
 */
function toWriteRuntimeError(code: WorkspaceFsErrorCode, path: string): AgentRuntimeError {
  switch (code) {
    case 'ASTER-FS-READ-ONLY':
      return new AgentRuntimeError('ASTER-FS-PERMISSION', { path, reason: 'workspace_read_only' });
    case 'ASTER-FS-DISK-FULL':
    case 'ASTER-FS-INVALID-ARGS':
    case 'ASTER-FS-INTERNAL':
      return new AgentRuntimeError('ASTER-INTERNAL', {
        path,
        fsCode: code,
        reason: 'write_failed',
      });
    default:
      return new AgentRuntimeError(code, { path });
  }
}

export const WRITE_FILE_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.write_file',
  domain: 'fs',
  version: '1.0.0',
  description: '在有效 checkpoint 保护下整文件原子写入或新建',
  sideEffects: ['fs.write'],
  risk: 'R1',
  requiresApproval: 'policy',
  requiresCheckpoint: true,
  timeoutMs: 15_000,
  maxOutputBytes: 131_072,
  pathExposure: 'workspace',
  concurrency: 'exclusive',
  idempotent: false,
  dryRunSupported: true,
};

/** 本阶段不开放命令执行与待办修改，端口保持显式失败 */
const unavailableCommands: CommandRunner = async () => {
  throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'command_port_unavailable' });
};

const emptyTodos = new InMemoryTodoStore();

/** fs.write_file：补 apply_patch 不能新建文件的缺口，落盘仍是同目录临时文件 + rename */
function createWriteFileTool(workspace: WorkspaceRoot): ToolExecutor<ToolContext> {
  let usedBytes = 0;
  const tool: ToolExecutor<ToolContext> = {
    descriptor: WRITE_FILE_DESCRIPTOR,
    async execute(context, args, invocation): Promise<ToolExecution> {
      const { absPath, relPath } = toWorkspaceRelative(
        context.workspaceRoot,
        readString(args, 'path'),
      );
      // 写路径必须做 realpath 校验，符号链接不能成为逃逸通道
      await assertRealPathInside(context.workspaceRoot, absPath);
      const rawContent = args['content'];
      if (typeof rawContent !== 'string') {
        throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'write_content_invalid' });
      }
      const bytes = Buffer.byteLength(rawContent, 'utf8');
      if (bytes > DEFAULT_MAX_READ_BYTES) {
        throw new AgentRuntimeError('ASTER-FS-TOO-LARGE', { path: relPath, bytes });
      }
      if (usedBytes + bytes > MAX_TURN_WRITE_BYTES) {
        throw new AgentRuntimeError('ASTER-FS-TOO-LARGE', {
          path: relPath,
          reason: 'turn_write_limit',
        });
      }
      const checkpointId = readOptionalString(args, 'checkpointId');
      if (checkpointId === undefined) {
        throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', { reason: 'checkpoint_required' });
      }
      const baselineSha256 = readOptionalString(args, 'expectedSha256') ?? null;
      // 工具自身再验一次 checkpoint 覆盖与基线，不依赖总线闸门
      const covered = await context.checkpoints.verify(checkpointId, context.taskId, [
        { path: relPath, baselineSha256 },
      ]);
      if (!covered) {
        throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', {
          reason: 'checkpoint_not_covering',
          checkpointId,
        });
      }
      // 默认 dry-run：只有显式 dryRun=false 才落盘（apply 路径显式传 false）
      if (readOptionalBoolean(args, 'dryRun') !== false && invocation.dryRun !== false) {
        return {
          result: {
            path: relPath,
            applied: false,
            preview: true,
            bytes,
            sha256: sha256Text(rawContent),
          },
        };
      }
      const saved = await saveTextFile({
        root: workspace,
        relativePath: relPath,
        content: rawContent,
        ...(baselineSha256 === null ? {} : { expectedSha256: baselineSha256 }),
      });
      if (!saved.ok) {
        throw toWriteRuntimeError(saved.error.code, relPath);
      }
      usedBytes += bytes;
      return {
        result: {
          path: relPath,
          applied: true,
          sha256: saved.value.sha256,
          bytes: saved.value.sizeBytes,
          created: saved.value.created,
        },
      };
    },
  };
  assertDescriptor(tool.descriptor);
  return tool;
}

/** 视图计划 → 运行时计划：工具闸门只认运行时计划（含 step/targets/risk） */
export interface ToolPlanView {
  readonly planId: string;
  readonly goal: string;
  readonly steps: readonly {
    readonly stepId: string;
    readonly title: string;
    readonly summary: string;
    readonly target: string;
    readonly risk: 'R0' | 'R1' | 'R2' | 'R3';
    readonly acceptance: string;
    readonly gate: 'none' | 'approval' | 'diff';
  }[];
}

export function toRuntimePlan(taskId: string, plan: ToolPlanView): TaskPlan {
  return {
    planId: plan.planId,
    taskId,
    version: 1,
    goal: plan.goal,
    // 本阶段无计划审批 UI：send 生成计划即视为已批准（spec/54 §6.1）
    approved: true,
    steps: plan.steps.map((step) => ({
      stepId: step.stepId,
      intent: step.title,
      // 页面地址步骤对应的运行时工具是 browser.navigate；其余只读步骤仍是 fs.read_file
      tools:
        step.gate === 'diff'
          ? ['fs.propose_patch']
          : step.target.startsWith('http://') || step.target.startsWith('https://')
            ? ['browser.navigate']
            : ['fs.read_file'],
      targets: step.target === '' ? [] : [step.target],
      risk: step.risk,
      acceptance: step.acceptance,
    })),
  };
}

export interface CreateToolRuntimeOptions {
  readonly workspace: WorkspaceRoot;
  readonly checkpoints: CheckpointPort;
  readonly taskId: string;
  readonly sessionId: string;
  readonly now: () => number;
  /** P7 二期：注入后额外注册 browser.navigate/screenshot/console，走同一条 ToolBus 审计 */
  readonly preview?: PreviewToolPort;
  /** 市场端口；缺省时不注册 market.* 工具（无能力的工具不出现） */
  readonly market?: MarketToolPort;
}

export interface ToolCallInput {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly plan: ToolPlanView;
  readonly stepId: string;
  readonly traceId: string;
  /** true = 调用方已完成用户确认（applyDiff 审阅），由本运行时签发一次性令牌 */
  readonly approved?: boolean;
  readonly signal?: AbortSignal;
}

export interface TaskToolRuntime {
  readonly bus: ToolBus<ToolContext>;
  /** 本回合装配的工具描述符（模型可见清单的唯一来源，spec/57 §2） */
  listTools(): readonly ToolDescriptor[];
  /** 单次调用：返回结构化 ToolResult，越界/冲突不抛异常到回合层 */
  call(input: ToolCallInput): Promise<ToolResult>;
  /** apply 专用：整文件写入（审批 + checkpoint + 原子替换） */
  writeFile(input: {
    readonly path: string;
    readonly content: string;
    readonly baselineSha256: string | null;
    readonly checkpointId: string;
    readonly plan: ToolPlanView;
    readonly stepId: string;
    readonly traceId: string;
    readonly signal?: AbortSignal;
  }): Promise<ToolResult>;
}

let callSeq = 0;

function nextCallId(): string {
  callSeq = (callSeq + 1) % 1_000_000;
  return `call_${Date.now().toString(36)}_${callSeq.toString(36)}`;
}

/** 模型侧禁止直接调用的写盘工具：只能由用户 apply 的内部路径使用（spec/57 §4） */
const MODEL_FORBIDDEN_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'fs.write_file',
  'fs.apply_patch',
]);

/** 直接写盘的结构化拒绝：不执行、不签发令牌、不产生任何磁盘改动 */
function modelWriteDenied(callId: string, tool: string): ToolResult {
  return {
    callId,
    status: 'denied',
    settledBy: 'synthesized',
    error: {
      code: 'ASTER-FS-PERMISSION',
      message: '模型侧不允许直接写盘，只能提出补丁并由用户确认应用',
      retryable: false,
      details: { reason: 'model_write_forbidden', tool },
    },
    metrics: { ...EMPTY_METRICS },
  };
}

/**
 * 构造任务级工具运行时：一个 apply 批次一个 ToolBus，执行完即丢弃，不跨请求共享状态。
 */
export function createTaskToolRuntime(options: CreateToolRuntimeOptions): TaskToolRuntime {
  const approvals = new ApprovalService({
    secret: `aster-desktop-${options.sessionId}-${options.taskId}`,
    now: options.now,
  });
  const tools: readonly ToolExecutor<ToolContext>[] = [
    readFileTool,
    listDirTool,
    // 模型唯一写路径：只出 diff + checkpoint，不落盘
    proposePatchTool,
    // 内部执行器：仅由用户 applyDiff 触发的 writeFile 使用；模型不可见且 call() 拒绝
    createWriteFileTool(options.workspace),
    applyPatchTool,
    // 未注入预览端口时不注册浏览器工具：没有真实实现就不出能力
    ...(options.preview === undefined ? [] : BROWSER_EXECUTORS),
    ...(options.market === undefined ? [] : createMarketTools()),
  ];
  const registry: ToolRegistry<ToolContext> = {
    get: (name) => tools.find((tool) => tool.descriptor.name === name),
    list: () => tools,
  };

  const bus = new ToolBus<ToolContext>({
    registry,
    journal: new EventJournal(createMemoryEventSink(), options.now),
    approvals,
    verifyCheckpoint: (checkpointId, taskId) =>
      options.checkpoints.verify(checkpointId, taskId, []),
    contextFor: (call: ToolInvocation): ToolContext => ({
      taskId: call.taskId,
      stepId: call.stepId,
      workspaceRoot: options.workspace.realRootPath,
      checkpoints: options.checkpoints,
      commands: unavailableCommands,
      todos: emptyTodos,
      askUser: undefined,
      ...(options.preview === undefined ? {} : { preview: options.preview }),
      ...(options.market === undefined ? {} : { market: options.market }),
      now: options.now,
    }),
    now: options.now,
  });

  function runtimeTask(plan: ToolPlanView): TaskRecord {
    const at = options.now();
    return {
      taskId: options.taskId,
      sessionId: options.sessionId,
      mode: 'ide',
      state: 'executing',
      planId: plan.planId,
      approvedPlanId: plan.planId,
      currentStepId: null,
      createdAt: at,
      updatedAt: at,
    };
  }

  async function invoke(input: ToolCallInput, callId: string): Promise<ToolResult> {
    // 参数哈希绑定审批令牌，避免「批准 A 却执行 B」
    const argsHash = sha256Text(JSON.stringify(input.args));
    // 令牌风险必须与工具描述符一致：R2 的市场工具不能被 R1 令牌降级执行
    const descriptor = tools.find((tool) => tool.descriptor.name === input.tool)?.descriptor;
    const token =
      input.approved === true
        ? approvals.issue(
            {
              taskId: options.taskId,
              callId,
              tool: input.tool,
              argsHash,
              risk: descriptor?.risk ?? 'R1',
            },
            'once',
          ).token
        : undefined;
    const invocation: ToolInvocation = {
      callId,
      taskId: options.taskId,
      sessionId: options.sessionId,
      stepId: input.stepId,
      tool: input.tool,
      args: input.args,
      argsHash,
      traceId: input.traceId,
      deadlineMs: options.now() + 15_000,
      ...(token === undefined ? {} : { approvalToken: token }),
      batchId: `batch_${callId}`,
      indexInBatch: 0,
    };
    const outcome = await bus.invokeBatch({
      batchId: `batch_${callId}`,
      task: runtimeTask(input.plan),
      plan: toRuntimePlan(options.taskId, input.plan),
      calls: [invocation],
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    return outcome.results[0] as ToolResult;
  }

  async function call(input: ToolCallInput): Promise<ToolResult> {
    const callId = nextCallId();
    // 模型侧没有直接写盘通道：即使不经工具清单直接构造调用，也在主进程入口拒绝
    if (MODEL_FORBIDDEN_WRITE_TOOLS.has(input.tool)) {
      return modelWriteDenied(callId, input.tool);
    }
    return invoke(input, callId);
  }

  return {
    bus,
    // 模型可见清单的唯一来源：写盘执行器在这里就被剔除，schema 闸门再兜一层
    listTools: () =>
      tools
        .filter((tool) => !MODEL_FORBIDDEN_WRITE_TOOLS.has(tool.descriptor.name))
        .map((tool) => tool.descriptor),
    call,
    async writeFile(input) {
      // 用户点击「应用」的内部落盘路径：跳过模型侧闸门，仍受审批令牌与 checkpoint 约束
      return invoke(
        {
          tool: 'fs.write_file',
          args: {
            path: input.path,
            content: input.content,
            checkpointId: input.checkpointId,
            dryRun: false,
            ...(input.baselineSha256 === null ? {} : { expectedSha256: input.baselineSha256 }),
          },
          plan: input.plan,
          stepId: input.stepId,
          traceId: input.traceId,
          approved: true,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        },
        nextCallId(),
      );
    },
  };
}
