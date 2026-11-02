/**
 * term.run（R2）：命令白名单 + 元字符禁用 + 环境变量白名单 + 审批（由 Tool Bus 校验令牌）。
 * 白名单是「允许列表」而非黑名单，未知命令一律拒绝。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import {
  assertDirectory,
  assertRealPathInside,
  readOptionalNumber,
  readOptionalString,
  readString,
  toWorkspaceRelative,
} from '../fs/paths.js';
import type {
  ToolArguments,
  ToolDescriptor,
  ToolExecution,
  ToolExecutor,
} from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';

const ALLOWED_PATTERNS: readonly RegExp[] = [
  /^pnpm (test|lint|typecheck|build|format)( [^\n]*)?$/,
  /^pnpm exec (vitest|eslint|tsc|prettier)( [^\n]*)?$/,
  /^git (status|diff|log|show|branch)( [^\n]*)?$/,
  /^(ls|rg)( [^\n]*)?$/,
  /^node --version$/,
  /^pnpm --version$/,
];

// shell 元字符会让「白名单命令」变成任意命令，必须整体拒绝
const META_CHARACTERS = /[;&|<>`$()\n\r]/;

const ENV_ALLOWLIST = new Set([
  'CI',
  'NODE_ENV',
  'LANG',
  'LC_ALL',
  'TZ',
  'NO_COLOR',
  'FORCE_COLOR',
]);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;

export const RUN_COMMAND_DESCRIPTOR: ToolDescriptor = {
  name: 'term.run',
  domain: 'term',
  version: '1.0.0',
  description: '执行白名单内的只读/测试命令',
  sideEffects: ['process'],
  risk: 'R2',
  requiresApproval: 'policy',
  requiresCheckpoint: false,
  timeoutMs: 120_000,
  maxOutputBytes: 1_048_576,
  pathExposure: 'workspace',
  concurrency: 'per_file',
  idempotent: false,
  dryRunSupported: false,
};

export function assertCommandAllowed(command: string): void {
  if (command.trim() !== command || command.length === 0) {
    throw new AgentRuntimeError('ASTER-TERM-BLOCKED', { reason: 'whitespace' });
  }
  if (META_CHARACTERS.test(command)) {
    throw new AgentRuntimeError('ASTER-TERM-BLOCKED', { reason: 'shell_metacharacter' });
  }
  if (!ALLOWED_PATTERNS.some((pattern) => pattern.test(command))) {
    throw new AgentRuntimeError('ASTER-TERM-BLOCKED', { reason: 'not_allowlisted' });
  }
}

function parseEnv(args: ToolArguments): Record<string, string> {
  const raw = args['env'];
  if (raw === undefined) {
    return {};
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgentRuntimeError('ASTER-TERM-ENV-NOT-ALLOWED', { reason: 'env_not_object' });
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!ENV_ALLOWLIST.has(key) || typeof value !== 'string') {
      throw new AgentRuntimeError('ASTER-TERM-ENV-NOT-ALLOWED', { key });
    }
    result[key] = value;
  }
  return result;
}

export const runCommandTool: ToolExecutor<ToolContext> = {
  descriptor: RUN_COMMAND_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    const command = readString(args, 'command');
    assertCommandAllowed(command);
    const cwd = readOptionalString(args, 'cwd') ?? '.';
    const { absPath, relPath } = toWorkspaceRelative(context.workspaceRoot, cwd);
    await assertDirectory(absPath);
    await assertRealPathInside(context.workspaceRoot, absPath);
    const timeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(1_000, Math.floor(readOptionalNumber(args, 'timeoutMs') ?? DEFAULT_TIMEOUT_MS)),
    );
    // 参数校验必须在 try 之外，避免把「环境变量违规」误包装成启动失败
    const env = parseEnv(args);
    let output;
    try {
      output = await context.commands({ command, cwd: absPath, timeoutMs, env });
    } catch (error) {
      throw new AgentRuntimeError('ASTER-TERM-SPAWN-FAILED', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (output.timedOut) {
      throw new AgentRuntimeError('ASTER-TERM-TIMEOUT', { command, timeoutMs });
    }
    return {
      result: {
        command,
        cwd: relPath,
        exitCode: output.exitCode,
        stdout: output.stdout,
        stderr: output.stderr,
        durationMs: output.durationMs,
        truncated: output.truncated,
      },
    };
  },
};

export function runCommandExecutor(): ToolExecutor<ToolContext> {
  return runCommandTool;
}
