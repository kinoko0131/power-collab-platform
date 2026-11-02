/**
 * todo.write（R0）：任务级 TODO 清单，版本号乐观并发。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import { readOptionalNumber } from '../fs/paths.js';
import type { ToolDescriptor, ToolExecution, ToolExecutor } from '../tool-bus/descriptor.js';
import type { TodoItem, TodoStatus, ToolContext } from './context.js';

const VALID_STATUS: readonly TodoStatus[] = ['pending', 'in_progress', 'completed'];

export const TODO_WRITE_DESCRIPTOR: ToolDescriptor = {
  name: 'todo.write',
  domain: 'todo',
  version: '1.0.0',
  description: '更新当前任务 TODO 清单',
  sideEffects: ['none'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 5_000,
  maxOutputBytes: 32_768,
  pathExposure: 'none',
  concurrency: 'per_task',
  idempotent: false,
  dryRunSupported: false,
};

export function parseTodos(value: unknown): readonly TodoItem[] {
  if (!Array.isArray(value)) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'todos_not_array' });
  }
  return value.map((raw, index) => {
    if (raw === null || typeof raw !== 'object') {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'todo_invalid', index });
    }
    const record = raw as Record<string, unknown>;
    const content = record['content'];
    const status = record['status'];
    if (typeof content !== 'string' || !VALID_STATUS.includes(status as TodoStatus)) {
      throw new AgentRuntimeError('ASTER-TODO-LIMIT', { reason: 'todo_invalid', index });
    }
    return { content, status: status as TodoStatus };
  });
}

export const todoWriteTool: ToolExecutor<ToolContext> = {
  descriptor: TODO_WRITE_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    const items = parseTodos(args['todos']);
    const current = context.todos.read(context.taskId);
    const expectedRevision = Math.floor(
      readOptionalNumber(args, 'expectedRevision') ?? current.revision,
    );
    const next = context.todos.write(context.taskId, items, expectedRevision, context.now());
    return { result: { taskId: context.taskId, revision: next.revision, todos: next.items } };
  },
};

export function todoWriteExecutor(): ToolExecutor<ToolContext> {
  return todoWriteTool;
}
