/**
 * preload 暴露面契约：window.aster 只有这些显式方法，禁止泛化 invoke。
 * 类型由通道 schema 推导，避免手写重复类型（spec/11 §3.4）。
 *
 * 作者：Sam（@sam）
 */
import type { IpcResult } from '../result.js';
import type { AgentPingResult } from './agent-ping-schema.js';
import type { AppHealth, AppVersion } from './app.js';

export interface AgentPingInput {
  readonly taskId?: string;
}

export interface PreloadApi {
  readonly app: {
    getVersion(): Promise<IpcResult<AppVersion>>;
    health(): Promise<IpcResult<AppHealth>>;
  };
  readonly agent: {
    ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>>;
  };
}
