/**
 * 终端执行服务（P1）：真实 spawn、实时输出、取消、超时、截断。
 *
 * 安全边界（fail-closed）：
 * - 工作目录只能由会话自己的 projectId 解析，渲染层给不出路径；
 * - 未打开 / restricted / readOnly 的工作区一律拒绝（ASTER-WORKSPACE-UNTRUSTED）；
 * - 命令走白名单，且不接受包含路径的命令名；
 * - 不经过 shell（spawn + args），避免二次解析与注入；
 * - 环境变量只保留运行必需项，不继承用户密钥；
 * - 输出按字节上限截断并打标记，超时/取消按进程组终止。
 *
 * 作者：Sam（@sam）
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createAppError, createTraceId } from '@aster/contracts';
import type { TerminalEvent, TerminalLineEvent } from '@aster/contracts';

/** 允许直接执行的命令；不包含 sh/bash 等可再次解释字符串的入口 */
export const TERMINAL_ALLOWED_COMMANDS: readonly string[] = [
  'node',
  'npm',
  'pnpm',
  'git',
  'sleep',
  'echo',
  'cat',
  'ls',
  'pwd',
];

/** 默认输出上限：256 KiB，超过后截断并终止 */
export const TERMINAL_MAX_OUTPUT_BYTES = 256 * 1024;
/** 默认执行超时：120 秒 */
export const TERMINAL_DEFAULT_TIMEOUT_MS = 120_000;

export interface TerminalWorkspaceInfo {
  readonly rootPath: string;
  readonly readOnly: boolean;
  readonly trustState: string;
}

export interface TerminalServiceDeps {
  /** 会话 → 项目 ID；由主进程会话存储解析 */
  resolveProjectId(sessionId: string): Promise<string | null>;
  /** 项目 ID → 本次进程已打开的工作区 */
  workspaceForProject(projectId: string): TerminalWorkspaceInfo | null;
  /** 推送输出事件；订阅方由事件中心负责 */
  emit(event: TerminalEvent): void;
  /** 测试/诊断用：进程启动后回调 PID，不进入契约 */
  onSpawn?: (pid: number, terminalId: string) => void;
  readonly maxOutputBytes?: number;
  readonly defaultTimeoutMs?: number;
}

interface RunningTerminal {
  readonly terminalId: string;
  readonly sessionId: string;
  readonly child: ChildProcess;
  seq: number;
  bytes: number;
  truncated: boolean;
  cancelled: boolean;
  timedOut: boolean;
  finished: boolean;
  buffer: { stdout: string; stderr: string };
  timeout: ReturnType<typeof setTimeout> | null;
  killFallback: ReturnType<typeof setTimeout> | null;
}

export interface TerminalRunInput {
  readonly traceId: string;
  readonly sessionId: string;
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  readonly timeoutMs?: number | undefined;
}

export class TerminalService {
  readonly #deps: TerminalServiceDeps;
  readonly #maxOutputBytes: number;
  readonly #defaultTimeoutMs: number;
  readonly #running = new Map<string, RunningTerminal>();
  #disposed = false;

  constructor(deps: TerminalServiceDeps) {
    this.#deps = deps;
    this.#maxOutputBytes = deps.maxOutputBytes ?? TERMINAL_MAX_OUTPUT_BYTES;
    this.#defaultTimeoutMs = deps.defaultTimeoutMs ?? TERMINAL_DEFAULT_TIMEOUT_MS;
  }

  /** 启动命令；返回 terminalId，输出随后通过 emit 推送 */
  async run(input: TerminalRunInput): Promise<{ terminalId: string }> {
    if (this.#disposed) throw createAppError('ASTER-INTERNAL', input.traceId);
    const projectId = await this.#deps.resolveProjectId(input.sessionId);
    if (projectId === null) throw createAppError('ASTER-SESSION-NOT-FOUND', input.traceId);
    const workspace = this.#deps.workspaceForProject(projectId);
    // 未知工作区、只读、未信任一律拒绝：终端写入能力等同 Agent 写权限
    if (workspace === null || workspace.readOnly || workspace.trustState !== 'trusted') {
      throw createAppError('ASTER-WORKSPACE-UNTRUSTED', input.traceId);
    }
    const command = input.command.trim();
    if (!isAllowedCommand(command)) throw createAppError('ASTER-TERM-BLOCKED', input.traceId);

    const terminalId = `term_${createTraceId()}`;
    const timeoutMs = input.timeoutMs ?? this.#defaultTimeoutMs;
    let child: ChildProcess;
    try {
      child = spawn(command, [...(input.args ?? [])], {
        cwd: workspace.rootPath,
        // POSIX 下 detached 建立独立进程组，取消时按 -pid 整组终止
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildEnv(),
      });
    } catch (error) {
      throw createAppError('ASTER-TERM-SPAWN-FAILED', input.traceId, {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    if (child.stdout === null || child.stderr === null) {
      throw createAppError('ASTER-TERM-SPAWN-FAILED', input.traceId, {
        message: '子进程未提供输出流',
      });
    }

    const state: RunningTerminal = {
      terminalId,
      sessionId: input.sessionId,
      child,
      seq: 0,
      bytes: 0,
      truncated: false,
      cancelled: false,
      timedOut: false,
      finished: false,
      buffer: { stdout: '', stderr: '' },
      timeout: null,
      killFallback: null,
    };
    this.#running.set(terminalId, state);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.#consume(state, 'stdout', chunk));
    child.stderr.on('data', (chunk: string) => this.#consume(state, 'stderr', chunk));
    child.on('error', () => {
      // spawn 失败（如 ENOENT）在 error 事件里出现：按异常退出收尾
      this.#finish(state, null, null);
    });
    child.on('exit', (code, signal) => this.#finish(state, code, signal));

    state.timeout = setTimeout(() => {
      state.timedOut = true;
      this.#killGroup(state);
    }, timeoutMs);
    state.timeout.unref?.();

    if (child.pid !== undefined) this.#deps.onSpawn?.(child.pid, terminalId);
    return { terminalId };
  }

  /** 取消运行中的终端；未知/已结束的 ID 返回 false，保证幂等 */
  cancel(terminalId: string): { cancelled: boolean } {
    const state = this.#running.get(terminalId);
    if (state === undefined || state.finished) return { cancelled: false };
    state.cancelled = true;
    this.#killGroup(state);
    return { cancelled: true };
  }

  /** 应用退出时回收所有子进程组，避免残留 */
  dispose(): void {
    this.#disposed = true;
    for (const state of this.#running.values()) this.#killGroup(state);
    this.#running.clear();
  }

  #consume(state: RunningTerminal, stream: 'stdout' | 'stderr', chunk: string): void {
    if (state.finished || state.truncated) return;
    const buffer = `${state.buffer[stream]}${chunk}`;
    const parts = buffer.split('\n');
    state.buffer[stream] = parts.pop() ?? '';
    for (const raw of parts) this.#emitLine(state, stream, raw);
    if (state.truncated) return;
    // 无换行的长行也要受限：按剩余额度截断
    const pending = state.buffer[stream];
    if (pending.length > 0 && Buffer.byteLength(pending, 'utf8') > this.#remainingBytes(state)) {
      const keep = pending.slice(0, Math.max(0, this.#remainingBytes(state)));
      state.buffer[stream] = '';
      this.#emitLine(state, stream, keep);
      this.#truncate(state);
    }
  }

  #emitLine(state: RunningTerminal, stream: 'stdout' | 'stderr', text: string): void {
    if (state.finished || state.truncated) return;
    const normalized = text.endsWith('\r') ? text.slice(0, -1) : text;
    const bytes = Buffer.byteLength(normalized, 'utf8') + 1;
    if (state.bytes + bytes > this.#maxOutputBytes) {
      this.#truncate(state);
      return;
    }
    state.bytes += bytes;
    state.seq += 1;
    const event: TerminalLineEvent = {
      type: 'terminal.lines',
      terminalId: state.terminalId,
      sessionId: state.sessionId,
      seq: state.seq,
      stream,
      text: normalized,
      truncated: false,
    };
    this.#deps.emit(event);
  }

  #truncate(state: RunningTerminal): void {
    if (state.truncated || state.finished) return;
    state.truncated = true;
    state.seq += 1;
    this.#deps.emit({
      type: 'terminal.lines',
      terminalId: state.terminalId,
      sessionId: state.sessionId,
      seq: state.seq,
      stream: 'stdout',
      text: `[输出已截断：超过 ${this.#maxOutputBytes} 字节上限]`,
      truncated: true,
    });
    this.#killGroup(state);
  }

  #remainingBytes(state: RunningTerminal): number {
    return Math.max(0, this.#maxOutputBytes - state.bytes);
  }

  #finish(state: RunningTerminal, code: number | null, signal: NodeJS.Signals | null): void {
    if (state.finished) return;
    state.finished = true;
    if (state.timeout !== null) clearTimeout(state.timeout);
    if (state.killFallback !== null) clearTimeout(state.killFallback);
    for (const stream of ['stdout', 'stderr'] as const) {
      const pending = state.buffer[stream];
      if (pending.length > 0) {
        state.buffer[stream] = '';
        this.#emitLine(state, stream, pending);
      }
    }
    state.seq += 1;
    this.#deps.emit({
      type: 'terminal.exit',
      terminalId: state.terminalId,
      sessionId: state.sessionId,
      seq: state.seq,
      code,
      signal,
      cancelled: state.cancelled,
      timedOut: state.timedOut,
      truncated: state.truncated,
    });
    this.#running.delete(state.terminalId);
  }

  /** 先 SIGTERM 整组，1 秒后仍未退出则 SIGKILL，避免留下僵尸 */
  #killGroup(state: RunningTerminal): void {
    const pid = state.child.pid;
    if (pid === undefined) return;
    if (process.platform === 'win32') {
      state.child.kill('SIGTERM');
      return;
    }
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // 进程已退出：忽略
    }
    if (state.killFallback === null) {
      state.killFallback = setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // 已退出
        }
      }, 1_000);
      state.killFallback.unref?.();
    }
  }
}

/** 命令白名单：只接受裸命令名，带路径的写法一律拒绝 */
function isAllowedCommand(command: string): boolean {
  if (command.length === 0 || command.includes('/') || command.includes('\\')) return false;
  return TERMINAL_ALLOWED_COMMANDS.includes(command);
}

/** 只保留运行必需的环境变量，不继承凭据类变量 */
function buildEnv(): NodeJS.ProcessEnv {
  const source = process.env;
  const allowed = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM', 'USER'] as const;
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  env['ASTER_TERMINAL'] = '1';
  return env;
}
