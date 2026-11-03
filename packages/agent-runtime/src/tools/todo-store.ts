/**
 * 任务级 TODO 存储（spec/13 todo.write）：版本号防并发覆盖，单任务最多 20 条。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import type { TodoItem, TodoState, TodoStatus, TodoStore } from './context.js';

export const MAX_TODOS = 20;
const VALID_STATUS: readonly TodoStatus[] = ['pending', 'in_progress', 'completed'];

export class InMemoryTodoStore implements TodoStore {
  private readonly states = new Map<string, TodoState>();

  read(taskId: string): TodoState {
    return this.states.get(taskId) ?? { revision: 0, items: [] };
  }

  write(
    taskId: string,
    items: readonly TodoItem[],
    expectedRevision: number,
    now: number,
  ): TodoState {
    const current = this.read(taskId);
    if (current.revision !== expectedRevision) {
      throw new AgentRuntimeError('ASTER-TODO-VERSION-CONFLICT', {
        taskId,
        expected: expectedRevision,
        actual: current.revision,
      });
    }
    if (items.length > MAX_TODOS) {
      throw new AgentRuntimeError('ASTER-TODO-LIMIT', { count: items.length, limit: MAX_TODOS });
    }
    items.forEach((item, index) => {
      if (item.content.trim().length === 0) {
        throw new AgentRuntimeError('ASTER-TODO-LIMIT', { reason: 'empty_content', index });
      }
      if (!VALID_STATUS.includes(item.status)) {
        throw new AgentRuntimeError('ASTER-TODO-LIMIT', { reason: 'invalid_status', index });
      }
    });
    const next: TodoState = { revision: current.revision + 1, items: [...items] };
    this.states.set(taskId, next);
    void now;
    return next;
  }
}
