/**
 * 工具描述符（spec/13 §1.2、§10）。
 * 描述符是调度与安全策略的唯一输入：并发模式、审批策略、超时、输出上限都从这里读。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import type {
  ExecutionMode,
  ToolConcurrency,
  ToolRisk,
  ToolArtifact,
  ToolInvocation,
} from '../types.js';

/** 工具名形如 `fs.read_file`、`ask_user`（spec/13 允许单段名，如 ask_user） */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

export type SideEffect = 'none' | 'fs.read' | 'fs.write' | 'process' | 'network' | 'external';

export interface ToolDescriptor {
  readonly name: string;
  readonly domain:
    | 'fs'
    | 'search'
    | 'term'
    | 'todo'
    | 'web'
    | 'ui'
    | 'git'
    | 'test'
    | 'mcp'
    | 'market';
  readonly version: string;
  readonly description: string;
  readonly sideEffects: readonly SideEffect[];
  readonly risk: ToolRisk;
  readonly requiresApproval: 'never' | 'policy' | 'always';
  /** 写操作必须先有 checkpoint（propose→checkpoint→apply 不可绕过） */
  readonly requiresCheckpoint: boolean;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly pathExposure: 'none' | 'workspace' | 'explicit';
  readonly concurrency: ToolConcurrency;
  readonly idempotent: boolean;
  readonly dryRunSupported: boolean;
}

export interface ToolExecution {
  readonly result: unknown;
  readonly artifacts?: readonly ToolArtifact[];
  readonly diffRef?: string;
}

export type ToolArguments = Readonly<Record<string, unknown>>;

export interface ToolExecutor<TContext> {
  readonly descriptor: ToolDescriptor;
  execute(
    context: TContext,
    args: ToolArguments,
    invocation: ToolInvocation,
  ): Promise<ToolExecution>;
}

export interface ToolRegistry<TContext> {
  get(name: string): ToolExecutor<TContext> | undefined;
  list(): readonly ToolExecutor<TContext>[];
}

const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 3_600_000;

/** 描述符自检：不合规的工具不允许注册（宁可启动失败，也不带病运行） */
export function assertDescriptor(descriptor: ToolDescriptor): void {
  if (!TOOL_NAME_PATTERN.test(descriptor.name)) {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'tool_name_invalid',
      tool: descriptor.name,
    });
  }
  if (descriptor.timeoutMs < MIN_TIMEOUT_MS || descriptor.timeoutMs > MAX_TIMEOUT_MS) {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'tool_timeout_out_of_range',
      tool: descriptor.name,
      timeoutMs: descriptor.timeoutMs,
    });
  }
  if (descriptor.maxOutputBytes <= 0) {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'tool_output_limit_invalid',
      tool: descriptor.name,
    });
  }
  if (descriptor.requiresCheckpoint && !descriptor.sideEffects.includes('fs.write')) {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'checkpoint_without_write',
      tool: descriptor.name,
    });
  }
  if (descriptor.requiresApproval !== 'never' && descriptor.risk === 'R0') {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'approval_without_risk',
      tool: descriptor.name,
    });
  }
}

export function executionMode(descriptor: ToolDescriptor): ExecutionMode {
  switch (descriptor.concurrency) {
    case 'exclusive':
      return 'exclusive';
    case 'parallel':
      return 'parallel';
    case 'per_file':
    case 'per_session':
    case 'per_task':
      return 'sequential';
  }
}
