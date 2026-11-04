/**
 * 工具执行上下文（spec/13 §1.1）：工具只拿得到受控端口，不直接持有全局状态。
 * 端口由主进程注入，测试用临时目录/假实现替换。
 *
 * 作者：Sam（@sam）
 */
import type { CheckpointPort } from '../checkpoint/types.js';
import type { MarketToolPort } from './market.js';

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoItem {
  readonly content: string;
  readonly status: TodoStatus;
}

export interface TodoState {
  readonly revision: number;
  readonly items: readonly TodoItem[];
}

export interface TodoStore {
  read(taskId: string): TodoState;
  write(
    taskId: string,
    items: readonly TodoItem[],
    expectedRevision: number,
    now: number,
  ): TodoState;
}

export interface CommandInput {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly env: Readonly<Record<string, string>>;
}

export interface CommandOutput {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly truncated: boolean;
}

export type CommandRunner = (input: CommandInput) => Promise<CommandOutput>;

export interface AskRequest {
  readonly question: string;
  readonly options: readonly string[];
  readonly timeoutMs: number;
}

export interface AskResponse {
  readonly answer: string;
  readonly timedOut: boolean;
}

export type AskPort = (request: AskRequest) => Promise<AskResponse>;

export interface ToolContext {
  readonly taskId: string;
  readonly stepId: string;
  readonly workspaceRoot: string;
  readonly checkpoints: CheckpointPort;
  readonly commands: CommandRunner;
  readonly todos: TodoStore;
  readonly askUser: AskPort | undefined;
  /** 市场端口；未装配时 market.* 工具显式失败，不伪造结果 */
  readonly market?: MarketToolPort;
  readonly now: () => number;
}
