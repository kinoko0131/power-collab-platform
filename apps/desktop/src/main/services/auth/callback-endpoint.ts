/**
 * 钉钉扫码登录的回调端点配置（固定端口 / 完整回调地址覆盖）。
 *
 * 背景：随机端口无法在钉钉开放平台登记，真实登录必须使用固定端口。
 * 优先级：`ASTER_IDP_DINGTALK_REDIRECT_URI`（完整地址）> 固定 host + 固定端口 + redirectPath。
 * 全部校验在装配期完成（fail-closed），不允许登录时才失败；端口占用时绝不静默换端口。
 *
 * 作者：Sam（@sam）
 */
import { DomainError } from './auth-errors.js';

export const DEFAULT_CALLBACK_PORT = 53682;
export const DEFAULT_CALLBACK_HOST = '127.0.0.1';

export const CALLBACK_PORT_ENV = 'ASTER_IDP_DINGTALK_CALLBACK_PORT';
export const CALLBACK_HOST_ENV = 'ASTER_IDP_DINGTALK_CALLBACK_HOST';
export const CALLBACK_REDIRECT_URI_ENV = 'ASTER_IDP_DINGTALK_REDIRECT_URI';

export interface CallbackEndpointConfig {
  readonly host: string;
  readonly port: number;
  /** 完整回调地址覆盖；未配置时为 undefined，由 host+port+redirectPath 派生 */
  readonly redirectUri: string | undefined;
  /** 实际对外使用的 redirect_uri（覆盖优先） */
  readonly effectiveRedirectUri: string;
  /** 取值来源，仅用于启动日志区分两种模式 */
  readonly source: 'override' | 'fixed-port';
}

/** 回调端点配置非法：启动期抛 AUTH-2013，detail 保留原始取值便于排障 */
function invalid(detail: string): never {
  throw new DomainError('AUTH-2013', detail);
}

function readPort(raw: string | undefined): number {
  const value = raw?.trim() ?? '';
  if (value === '') return DEFAULT_CALLBACK_PORT;
  // 只接受十进制整数，拒绝 "53682abc"、0、负数与超界值
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    invalid(`回调端口必须是 1–65535 的整数：${value}`);
  }
  return Number(value);
}

function readHost(raw: string | undefined): string {
  const value = raw?.trim() ?? '';
  if (value === '') return DEFAULT_CALLBACK_HOST;
  // host 只允许主机名/IP 字面量：不得带 scheme、路径、查询串或空白
  if (value.includes('://') || /[\s/?#]/u.test(value)) {
    invalid(`回调 host 非法（应为主机名或 IP）：${value}`);
  }
  return value;
}

function readRedirectUri(raw: string | undefined, redirectPath: string): string | undefined {
  const value = raw?.trim() ?? '';
  if (value === '') return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    invalid(`redirect_uri 必须是绝对地址：${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    invalid(`redirect_uri 只允许 http(s)：${value}`);
  }
  if (parsed.pathname !== redirectPath) {
    invalid(`redirect_uri 必须带 ${redirectPath} 路径：${value}`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    invalid(`redirect_uri 不得包含账号信息：${value}`);
  }
  // 原样使用配置值，不做归一化，避免与钉钉平台登记值出现大小写/编码差异
  return value;
}

export function resolveCallbackEndpoint(
  redirectPath: string,
  env: Readonly<Record<string, string | undefined>>,
): CallbackEndpointConfig {
  const host = readHost(env[CALLBACK_HOST_ENV]);
  const port = readPort(env[CALLBACK_PORT_ENV]);
  const override = readRedirectUri(env[CALLBACK_REDIRECT_URI_ENV], redirectPath);
  // 未配置完整地址时才用固定 host+端口；配置后以它为准，不再拼回环地址
  const effectiveRedirectUri = override ?? `http://${host}:${port}${redirectPath}`;
  return {
    host,
    port,
    redirectUri: override,
    effectiveRedirectUri,
    source: override === undefined ? 'fixed-port' : 'override',
  };
}
