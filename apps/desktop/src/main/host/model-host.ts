/**
 * 模型网关端口（K1 定义，M3 合入后由 #6 接线）。
 *
 * 事实校正：M3 的 `@aster/model-provider` 已随 PR #6 合入 origin/main（a1b7ca2），
 * 但本分支基线 15d8f20 早于该合并，故本轮仍只能保留端口。
 * K1 不允许用 `ASTER-IPC-UNIMPLEMENTED` 伪装“未接通”，因此：
 * - 端口缺失时 `model.chat` / `model.list` 统一返回 `ASTER-MODEL-UNAVAILABLE`；
 * - 端口注入后原样委托，K1 不保留任何第二套模型逻辑。
 *
 * TODO(#6)：分支 rebase 到含 a1b7ca2 的 main 后，在 `createHostAdapters` 注入真实 ModelPort，
 * 并把 `model.list` 指向网关的端点注册表（默认项由设置决定）。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, type ModelChatResult, type ModelListResult } from '@aster/contracts';
import type { z } from 'zod';
import type { modelChat } from '@aster/contracts';

export type ModelChatRequest = z.infer<typeof modelChat.request>;

export interface ModelListRequest {
  readonly traceId: string;
}

export interface ModelPort {
  chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult>;
  list(traceId: string, signal: AbortSignal): Promise<ModelListResult>;
}

export interface ModelHost {
  chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult>;
  list(request: ModelListRequest, signal: AbortSignal): Promise<ModelListResult>;
}

export function createModelHost(port?: ModelPort): ModelHost {
  return {
    async chat(request: ModelChatRequest, signal: AbortSignal): Promise<ModelChatResult> {
      if (port === undefined) {
        throw createAppError('ASTER-MODEL-UNAVAILABLE', request.traceId, {
          channel: 'aster.v1.model.chat',
        });
      }
      return port.chat(request, signal);
    },
    async list(request: ModelListRequest, signal: AbortSignal): Promise<ModelListResult> {
      if (port === undefined) {
        throw createAppError('ASTER-MODEL-UNAVAILABLE', request.traceId, {
          channel: 'aster.v1.model.list',
        });
      }
      return port.list(request.traceId, signal);
    },
  };
}
