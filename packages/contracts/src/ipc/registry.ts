/**
 * 通道白名单。渲染进程可达的通道集合等于本文件内容，
 * 任何新增通道必须在此登记，否则主进程不会注册、preload 也不会暴露。
 *
 * 作者：Sam（@sam）
 */
import { z, type ZodTypeAny } from 'zod';
import { AppErrorSchema } from '../errors.js';
import type { IpcResult } from '../result.js';
import { agentPing } from './agent.js';
import { appGetVersion, appHealth } from './app.js';
import type { AnyIpcChannel } from './channel.js';

export const IPC_CHANNELS = [appGetVersion, appHealth, agentPing] as const;

export type RegisteredChannel = (typeof IPC_CHANNELS)[number];

export const IPC_CHANNEL_NAMES: readonly string[] = IPC_CHANNELS.map((channel) => channel.name);

const channelByName = new Map<string, AnyIpcChannel>(
  IPC_CHANNELS.map((channel) => [channel.name, channel]),
);

export function findIpcChannel(name: string): AnyIpcChannel | undefined {
  return channelByName.get(name);
}

/**
 * 调用结果信封的运行时校验 schema。
 * 使用通道自身的 response schema 校验 value，避免把非法返回透传给渲染进程。
 */
export function createIpcResultSchema(channel: AnyIpcChannel): ZodTypeAny {
  return z.union([
    z.object({
      ok: z.literal(true),
      value: channel.response,
      traceId: z.string().min(1),
    }),
    z.object({
      ok: z.literal(false),
      error: AppErrorSchema,
    }),
  ]);
}

export function parseIpcResult<C extends AnyIpcChannel>(
  channel: C,
  raw: unknown,
): IpcResult<z.infer<C['response']>> {
  const parsed = createIpcResultSchema(channel).parse(raw);
  // 上面已用通道 response schema 校验，此处的类型收窄是安全的结构映射
  return parsed as IpcResult<z.infer<C['response']>>;
}
