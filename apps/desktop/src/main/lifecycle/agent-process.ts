/**
 * AgentProcessHandle 的 Electron utilityProcess 实现（M0-T04）。
 * 只做句柄适配，不承载任何监督策略；策略全部在 agent-supervisor.ts。
 * workerPath 必须由调用方给出绝对路径，避免 cwd 变化导致拉起错误入口。
 *
 * 作者：Sam（@sam）
 */
import { utilityProcess } from 'electron';
import type { AgentProcessHandle } from './agent-supervisor.js';

export interface UtilityAgentProcessOptions {
  /** 必须是绝对路径 */
  readonly workerPath: string;
  readonly moduleName?: string;
}

export function createUtilityAgentProcess(options: UtilityAgentProcessOptions): AgentProcessHandle {
  const child = utilityProcess.fork(options.workerPath, [], {
    serviceName: options.moduleName ?? 'aster-agent',
    stdio: 'inherit',
  });

  return {
    // fork 后 pid 可能短暂为 undefined；用 -1 表示未知，避免伪造进程号
    pid: child.pid ?? -1,
    postMessage(message: unknown): void {
      child.postMessage(message);
    },
    onMessage(callback: (message: unknown) => void): void {
      child.on('message', (message: unknown) => {
        callback(message);
      });
    },
    onExit(callback: (code: number | null) => void): void {
      child.on('exit', (code: number) => {
        callback(code);
      });
    },
    kill(): void {
      child.kill();
    },
  };
}
