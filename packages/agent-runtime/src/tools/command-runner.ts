/**
 * 默认命令执行器（spec/13 term.run）。
 * 不经过 shell（shell:false），从根上消除管道/重定向/命令替换注入；
 * 白名单在 run-command 工具内完成，这里只负责安全启动与输出截断。
 *
 * 作者：Sam（@sam）
 */
import { spawn } from 'node:child_process';
import type { CommandInput, CommandOutput, CommandRunner } from './context.js';

const OUTPUT_LIMIT_BYTES = 1_048_576;

/** 极简分词：支持成对引号，拒绝未闭合引号 */
export function tokenizeCommand(command: string): readonly string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (const char of command) {
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (quote !== null) {
    throw new Error('unterminated_quote');
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export const defaultCommandRunner: CommandRunner = async (
  input: CommandInput,
): Promise<CommandOutput> => {
  const tokens = tokenizeCommand(input.command);
  const [file, ...args] = tokens;
  if (file === undefined) {
    throw new Error('empty_command');
  }
  const startedAt = Date.now();
  return await new Promise<CommandOutput>((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: input.cwd,
      env: { ...process.env, ...input.env },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    const append = (target: 'out' | 'err', chunk: Buffer): void => {
      if (stdout.length + stderr.length + chunk.byteLength > OUTPUT_LIMIT_BYTES) {
        truncated = true;
        child.kill('SIGKILL');
        return;
      }
      if (target === 'out') {
        stdout += chunk.toString('utf8');
      } else {
        stderr += chunk.toString('utf8');
      }
    };
    child.stdout.on('data', (chunk: Buffer) => append('out', chunk));
    child.stderr.on('data', (chunk: Buffer) => append('err', chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, input.timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        signal,
        stdout,
        stderr,
        timedOut,
        truncated,
        durationMs: Date.now() - startedAt,
      });
    });
  });
};
