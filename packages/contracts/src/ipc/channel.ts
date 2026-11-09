/**
 * IPC 通道定义模板：每个通道必须同时声明 8 项，缺一项即类型错误。
 * 这里是整个仓库唯一的通道契约源（spec/11 §3.2）。
 *
 * 作者：Sam（@sam）
 */
import { z, type ZodTypeAny } from 'zod';
import type { ErrorCode } from '../errors.js';

/** 通道名固定为 aster.v1.<namespace>.<method>[.<sub>]，禁止动态拼接；第三段仅用于可调用对象上的子操作 */
export const IPC_CHANNEL_NAME_PATTERN =
  /^aster\.v1\.[a-z][a-z0-9]*\.[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)?$/;

export const TRACE_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const TraceIdSchema = z.string().regex(TRACE_ID_PATTERN, 'traceId 必须是 26 位 ULID');

export const IPC_PERMISSIONS = [
  'app.read',
  'agent.read',
  // M1 工作区与文件系统：读写分离，渲染进程永远拿不到绝对路径句柄
  'workspace.read',
  'workspace.write',
  'fs.read',
  'fs.write',
  // M3 设置与模型网关
  'settings.read',
  'settings.write',
  'model.invoke',
  // K3 身份登录：读会话与发起/退出登录分离
  'auth.read',
  'auth.write',
  'model.read',
  // K1 产品面通道（K2 消费）：项目、会话、Agent 回合与审批
  'project.read',
  'session.read',
  'session.write',
  'agent.write',
  'agent.approve',
  // P1 终端：读取事件与执行命令分离，执行需显式权限
  'terminal.read',
  'terminal.execute',
  // K8 客户端更新：检查只读，下载/安装需写权限
  'update.read',
  'update.write',
  // M1 市场：列表只读；安装与调用写入本地状态，权限分离
  'market.read',
  'market.write',
  'market.invoke',
  // 自动化：定义读写与运行分离；运行会消耗模型，归入写权限
  'automation.read',
  'automation.write',
  // P7 二期内置预览：截图/控制台只读，导航与打开产物属于写动作
  'preview.read',
  'preview.write',
] as const;
export type IpcPermission = (typeof IPC_PERMISSIONS)[number];

export interface IpcChannelDefinition<
  Req extends ZodTypeAny = ZodTypeAny,
  Res extends ZodTypeAny = ZodTypeAny,
> {
  /** aster.v1.<namespace>.<method> */
  readonly name: string;
  readonly version: 1;
  readonly request: Req;
  readonly response: Res;
  readonly errorCodes: readonly ErrorCode[];
  readonly timeoutMs: number;
  readonly permission: IpcPermission;
  readonly idempotent: boolean;
}

export type AnyIpcChannel = IpcChannelDefinition;

/**
 * 定义通道并做静态不变量检查。
 * 名称或超时非法属于程序缺陷（不是业务失败），因此直接抛异常以尽早暴露。
 */
export function defineIpcChannel<
  Name extends string,
  Req extends ZodTypeAny,
  Res extends ZodTypeAny,
>(definition: {
  name: Name;
  version: 1;
  request: Req;
  response: Res;
  errorCodes: readonly ErrorCode[];
  timeoutMs: number;
  permission: IpcPermission;
  idempotent: boolean;
}): IpcChannelDefinition<Req, Res> & { readonly name: Name } {
  if (!IPC_CHANNEL_NAME_PATTERN.test(definition.name)) {
    throw new Error(`IPC 通道名不符合 aster.v1.<namespace>.<method>：${definition.name}`);
  }
  if (!Number.isInteger(definition.timeoutMs) || definition.timeoutMs <= 0) {
    throw new Error(`IPC 通道必须声明正整数 timeoutMs：${definition.name}`);
  }
  if (definition.errorCodes.length === 0) {
    throw new Error(`IPC 通道必须声明至少一个错误码：${definition.name}`);
  }
  return Object.freeze(definition);
}
