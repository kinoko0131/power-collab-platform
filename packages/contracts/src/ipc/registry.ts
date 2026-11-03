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
import {
  fsReadDir,
  fsReadFile,
  fsSave,
  fsUnwatch,
  fsWatch,
  modelChat,
  settingsGet,
  settingsSave,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
} from './host.js';
import { updateCheck, updateDownload, updateInstall, updateStatus } from './update.js';

/**
 * 通道登记顺序：M0 基座（app/agent）→ M1 workspace/file → M3 settings/model。
 * 数组内只允许标识符，注释必须放在数组外：`gate:ipc-ledger` 按顶层逗号切分，
 * 行内注释会被当作无法解析的通道定义。
 */
export const IPC_CHANNELS = [
  appGetVersion,
  appHealth,
  agentPing,
  workspaceOpen,
  workspaceCreate,
  workspaceListRecent,
  workspaceRemoveRecent,
  workspaceSetTrust,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsWatch,
  fsUnwatch,
  settingsGet,
  settingsSave,
  modelChat,
  // K8 客户端更新：顺序与 handlers 的 Map 一致
  updateCheck,
  updateStatus,
  updateDownload,
  updateInstall,
] as const;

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
