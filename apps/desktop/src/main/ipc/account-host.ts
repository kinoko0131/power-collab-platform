/**
 * 账户只读数据：向后台 `/api/v1/me` 发起 Bearer 读取，不做任何写操作。
 *
 * 桌面端只持身份网关 access token；后台 `/api/v1/me` 已支持该 Bearer 形态，
 * 返回的身份/组织/许可与 Web 后台同源，避免桌面端自己拼装。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, SessionSchema } from '@aster/contracts';
import type { Session } from '../services/auth/types.js';

/**
 * 后台契约端点前缀：admin-server 只对 `${API_PREFIX}/` 下的路径分发路由，
 * 其余一律 404「未知路径」，故 `/me` 必须带前缀请求（与 host/market-audit.ts 同口径）。
 */
const ADMIN_API_PREFIX = '/api/v1';

export interface AccountHostOptions {
  /** 后台地址；未配置时账户页如实报错 */
  readonly adminBaseUrl: string | undefined;
  /** 取当前登录会话（含 access token 与部门路径） */
  readonly currentSession: () => Session | null;
}

export type AccountGetHost = (
  request: { readonly traceId: string },
  signal: AbortSignal,
) => Promise<import('@aster/contracts').AccountView>;

/** 组合调用方 signal 与超时，任一触发即中止 */
function timedSignal(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

export function createAccountHost(options: AccountHostOptions): AccountGetHost {
  return async (request, signal) => {
    const base = options.adminBaseUrl?.trim();
    if (base === undefined || base === '') {
      throw createAppError('ASTER-ACCOUNT-UNCONFIGURED', request.traceId);
    }
    const session = options.currentSession();
    if (session === null) {
      throw createAppError('AUTH-2006', request.traceId);
    }

    let response: Response;
    try {
      // 先剥尾斜杠再拼前缀：配置写成 `https://admin/` 时也必须得到 /api/v1/me，不能出现 //api
      response = await fetch(`${base.replace(/\/+$/u, '')}${ADMIN_API_PREFIX}/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
        signal: timedSignal(signal, 8_000),
      });
    } catch (error) {
      // 超时/网络不可达要给出可重试诊断，而不是笼统的“应用内部错误”；
      // 仅 fetch 网络层失败（undici 抛 TypeError）映射为 AUTH-2002，其余（含主动取消）保持内部错误。
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw createAppError('ASTER-TIMEOUT', request.traceId, { channel: 'aster.v1.account.get' });
      }
      if (error instanceof TypeError) {
        throw createAppError('AUTH-2002', request.traceId, { channel: 'aster.v1.account.get' });
      }
      throw createAppError('ASTER-INTERNAL', request.traceId, { channel: 'aster.v1.account.get' });
    }

    if (response.status === 401) throw createAppError('AUTH-2006', request.traceId);
    // 5xx 是上游故障（可重试），与“未配置地址”彻底区分；4xx 仍视为契约/内部异常
    if (response.status >= 500) {
      throw createAppError('ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE', request.traceId, {
        channel: 'aster.v1.account.get',
        status: response.status,
      });
    }
    if (!response.ok) {
      throw createAppError('ASTER-INTERNAL', request.traceId, {
        channel: 'aster.v1.account.get',
        status: response.status,
      });
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw createAppError('ASTER-INTERNAL', request.traceId, {
        channel: 'aster.v1.account.get',
        reason: 'invalid_json',
      });
    }
    const parsed = SessionSchema.safeParse(body);
    if (!parsed.success) {
      throw createAppError('ASTER-INTERNAL', request.traceId, {
        channel: 'aster.v1.account.get',
        reason: 'invalid_shape',
      });
    }
    const data = parsed.data;
    return {
      userId: data.user.userId,
      name: data.user.name,
      title: data.user.title,
      orgId: data.org.orgId,
      orgName: data.org.name,
      orgStatus: data.org.status,
      deptId: data.user.primaryDeptId,
      deptName: data.user.primaryDeptName,
      // 部门路径来自身份会话；后台 /me 只保证主部门名
      deptPath: session.deptPath || data.user.primaryDeptName,
      roles: [...data.user.roles],
      licenses: data.licenses.map((item) => ({
        resourceType: item.resourceType,
        resourceId: item.resourceId,
        label: item.label,
        effect: item.effect,
        reason: item.reason,
      })),
      loginAt: data.loginAt,
    };
  };
}
