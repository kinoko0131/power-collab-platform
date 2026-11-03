/**
 * HTTP 层共享类型。放在独立文件，避免路由模块与守卫模块互相 import 造成循环。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CurrentUser, LicenseItem, OrgSummary } from '@aster/contracts';
import type { ServerConfig } from '../config.js';

/** 服务端会话上下文：身份、组织、有效许可，全部来自数据库，不信任请求头 */
export interface RequestSession {
  readonly sid: string;
  readonly user: CurrentUser;
  readonly org: OrgSummary;
  readonly licenses: LicenseItem[];
  readonly loginAt: string;
}

export interface RequestContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly db: DatabaseSync;
  readonly config: ServerConfig;
  readonly traceId: string;
  readonly url: URL;
  readonly params: Readonly<Record<string, string>>;
  readonly session: RequestSession | null;
  readonly body: unknown;
}

export interface HandlerResult {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** true 表示处理器已自行写出响应（HTML/302），服务端不再补 JSON */
  readonly written?: boolean;
}

export type HttpMethod = 'GET' | 'POST';
export type Handler = (ctx: RequestContext) => HandlerResult;

/**
 * 路由声明。`id` 必须与 ADMIN_ENDPOINTS 的 id 一致（启动时校验，不一致直接起不来），
 * 这样「路径与方法逐字一致」不靠人工 review，而靠进程启动即失败来保证。
 */
export interface RouteDef {
  /** 契约端点填 ADMIN_ENDPOINTS 的 id；登录/登出等非契约端点填 null */
  readonly id: string | null;
  readonly method: HttpMethod;
  readonly path: string;
  readonly auth: boolean;
  readonly handler: Handler;
}
