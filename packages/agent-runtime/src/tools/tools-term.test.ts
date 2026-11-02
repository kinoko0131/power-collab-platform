/**
 * 首批工具用例（二）：命令白名单、TODO、提问与注册表。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CheckpointStore } from '../checkpoint/store.js';
import { AgentRuntimeError } from '../errors.js';
import type { ToolInvocation } from '../types.js';
import { askUserTool } from './ask-user.js';
import type { CommandOutput, ToolContext } from './context.js';
import { readFileTool } from './read-file.js';
import { createFirstBatchRegistry, FIRST_BATCH_TOOL_NAMES } from './registry.js';
import { assertCommandAllowed, runCommandTool } from './run-command.js';
import { InMemoryTodoStore } from './todo-store.js';
import { todoWriteTool } from './todo-write.js';

let workspace: string;
let checkpointRoot: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'aster-term-ws-'));
  checkpointRoot = await mkdtemp(join(tmpdir(), 'aster-term-ckpt-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(checkpointRoot, { recursive: true, force: true });
});

function invocation(overrides: Partial<ToolInvocation> = {}): ToolInvocation {
  return {
    callId: 'call_1',
    taskId: 'task_1',
    stepId: 'step_01',
    tool: 'term.run',
    args: {},
    argsHash: 'hash',
    deadlineMs: 30_000,
    traceId: 'trace',
    ...overrides,
  };
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    taskId: 'task_1',
    stepId: 'step_01',
    workspaceRoot: workspace,
    checkpoints: new CheckpointStore({
      workspaceRoot: workspace,
      checkpointRoot,
      now: () => 1000,
    }),
    commands: async (): Promise<CommandOutput> => ({
      exitCode: 0,
      signal: null,
      stdout: 'ok',
      stderr: '',
      timedOut: false,
      durationMs: 5,
      truncated: false,
    }),
    todos: new InMemoryTodoStore(),
    askUser: undefined,
    now: () => 1000,
    ...overrides,
  };
}

function runtimeErrorOf(fn: () => unknown): AgentRuntimeError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AgentRuntimeError) {
      return error;
    }
    throw error;
  }
  throw new Error('预期抛出 AgentRuntimeError');
}

describe('term.run', () => {
  it('白名单外命令与 shell 元字符一律拦截', () => {
    expect(() => assertCommandAllowed('pnpm test')).not.toThrow();
    expect(() => assertCommandAllowed('rm -rf /')).toThrow(/安全策略拦截/);
    expect(() => assertCommandAllowed('pnpm test && rm -rf /')).toThrow(/安全策略拦截/);
    expect(() => assertCommandAllowed('pnpm test | sh')).toThrow(/安全策略拦截/);
    expect(() => assertCommandAllowed(' pnpm test')).toThrow(/安全策略拦截/);
  });

  it('执行白名单命令并透传输出；超时与环境变量违规报错', async () => {
    const runner = context({
      commands: async (input) => ({
        exitCode: 0,
        signal: null,
        stdout: input.command,
        stderr: '',
        timedOut: false,
        durationMs: 3,
        truncated: false,
      }),
    });
    const result = (await runCommandTool.execute(runner, { command: 'pnpm test' }, invocation()))
      .result as Record<string, unknown>;
    expect(result['stdout']).toBe('pnpm test');
    expect(result['exitCode']).toBe(0);

    await expect(
      runCommandTool.execute(
        context(),
        { command: 'pnpm test', env: { SECRET_KEY: 'x' } },
        invocation(),
      ),
    ).rejects.toThrow(/环境变量不在白名单/);
    await expect(
      runCommandTool.execute(context(), { command: 'pnpm test', env: 'bad' }, invocation()),
    ).rejects.toThrow(/环境变量不在白名单/);
    const timedOut = context({
      commands: async () => ({
        exitCode: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
        timedOut: true,
        durationMs: 1,
        truncated: false,
      }),
    });
    await expect(
      runCommandTool.execute(timedOut, { command: 'pnpm test' }, invocation()),
    ).rejects.toThrow(/命令执行超时/);
    const spawnFailed = context({
      commands: async () => {
        throw new Error('spawn failed');
      },
    });
    await expect(
      runCommandTool.execute(spawnFailed, { command: 'pnpm test' }, invocation()),
    ).rejects.toThrow(/命令启动失败/);
    await expect(
      runCommandTool.execute(context(), { command: 'pnpm test', cwd: '../x' }, invocation()),
    ).rejects.toThrow(/路径越出工作区/);
  });
});

describe('todo.write / ask_user', () => {
  it('TODO 版本冲突与上限', async () => {
    const ctx = context();
    const first = (
      await todoWriteTool.execute(
        ctx,
        { todos: [{ content: 'a', status: 'pending' }] },
        invocation(),
      )
    ).result as { revision: number };
    expect(first.revision).toBe(1);
    await expect(
      todoWriteTool.execute(
        ctx,
        { todos: [{ content: 'b', status: 'pending' }], expectedRevision: 0 },
        invocation(),
      ),
    ).rejects.toThrow(/版本冲突/);
    await expect(todoWriteTool.execute(ctx, { todos: 'bad' }, invocation())).rejects.toThrow(
      AgentRuntimeError,
    );
    await expect(
      todoWriteTool.execute(
        ctx,
        {
          todos: Array.from({ length: 21 }, (_, index) => ({
            content: `t${index}`,
            status: 'pending',
          })),
        },
        invocation(),
      ),
    ).rejects.toThrow(/超过上限/);
  });

  it('无窗口/超时/成功三种应答', async () => {
    await expect(
      askUserTool.execute(context(), { question: '继续？' }, invocation()),
    ).rejects.toThrow(/没有可应答的窗口/);
    await expect(
      askUserTool.execute(
        context({ askUser: async () => ({ answer: '', timedOut: true }) }),
        { question: '继续？' },
        invocation(),
      ),
    ).rejects.toThrow(/提问已过期/);
    const ok = (
      await askUserTool.execute(
        context({ askUser: async () => ({ answer: 'yes', timedOut: false }) }),
        { question: '继续？', options: ['yes', 'no'] },
        invocation(),
      )
    ).result as { answer: string };
    expect(ok.answer).toBe('yes');
  });
});

describe('首批注册表', () => {
  it('恰好注册 8 个工具且风险等级符合 spec/13', () => {
    const registry = createFirstBatchRegistry();
    expect(registry.list()).toHaveLength(8);
    const byName = new Map(
      registry.descriptors().map((descriptor) => [descriptor.name, descriptor]),
    );
    expect([...byName.keys()].sort()).toEqual([...FIRST_BATCH_TOOL_NAMES].sort());
    expect(byName.get('fs.read_file')?.risk).toBe('R0');
    expect(byName.get('fs.apply_patch')?.risk).toBe('R1');
    expect(byName.get('fs.apply_patch')?.requiresCheckpoint).toBe(true);
    expect(byName.get('term.run')?.risk).toBe('R2');
    expect(byName.get('term.run')?.requiresApproval).toBe('policy');
    expect(byName.get('ask_user')?.risk).toBe('R0');
  });

  it('重复工具与首批之外的描述符注册失败', () => {
    const duplicate = [readFileTool, readFileTool];
    expect(runtimeErrorOf(() => createFirstBatchRegistry(duplicate)).details['reason']).toBe(
      'duplicate_tool',
    );
    expect(runtimeErrorOf(() => createFirstBatchRegistry([readFileTool])).details['reason']).toBe(
      'first_batch_incomplete',
    );
  });
});
