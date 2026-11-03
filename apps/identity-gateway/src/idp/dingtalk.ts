/**
 * 钉钉开放平台适配器（真实端点形态）。
 *
 * 仿真与真实的差异只体现在 baseUrl 与凭证来源：
 * mock 模式把三个 baseUrl 指向仓库内假钉钉，业务代码没有任何 mock 分支。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import type { DingtalkConfig } from '../config.js';
import { AUTH_UPSTREAM, GatewayError } from '../errors.js';

export interface DingtalkDepartment {
  readonly deptId: number;
  readonly name: string;
  readonly parentId: number;
}

export interface DingtalkMember {
  readonly userId: string;
  readonly unionId: string;
  readonly name: string;
  readonly title: string;
  readonly deptIds: readonly number[];
  readonly active: boolean;
}

export interface DingtalkProvider {
  createAuthorizeUrl(input: { state: string; redirectUri: string }): string;
  exchangeUserCode(code: string): Promise<{ userAccessToken: string; corpId: string }>;
  fetchMe(userAccessToken: string): Promise<{ unionId: string; nick: string }>;
  fetchCorpToken(): Promise<string>;
  listDepartments(corpToken: string, parentDeptId: number): Promise<readonly DingtalkDepartment[]>;
  listMembers(corpToken: string, deptId: number): Promise<readonly DingtalkMember[]>;
}

const userTokenSchema = z.object({
  accessToken: z.string().min(1),
  corpId: z.string().optional(),
});

const meSchema = z.object({
  unionId: z.string().min(1),
  nick: z.string().min(1),
});

const corpTokenSchema = z.object({ accessToken: z.string().min(1) });

const departmentListSchema = z.object({
  errcode: z.number(),
  errmsg: z.string().optional(),
  result: z
    .array(z.object({ dept_id: z.number(), name: z.string(), parent_id: z.number() }))
    .optional(),
});

const memberListSchema = z.object({
  errcode: z.number(),
  errmsg: z.string().optional(),
  result: z
    .object({
      has_more: z.boolean().optional(),
      next_cursor: z.number().optional(),
      list: z.array(
        z.object({
          userid: z.string().min(1),
          unionid: z.string().optional(),
          name: z.string(),
          title: z.string().optional(),
          dept_id_list: z.array(z.number()).optional(),
          active: z.boolean().optional(),
        }),
      ),
    })
    .optional(),
});

async function postJson(url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const response = await request(url, { method: 'POST', body: JSON.stringify(body) }, timeoutMs);
  return response;
}

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new GatewayError(AUTH_UPSTREAM, `钉钉接口不可达：${(error as Error).message}`, 502, true);
  }
  if (!response.ok) {
    throw new GatewayError(AUTH_UPSTREAM, `钉钉接口返回 ${response.status}`, 502, true, {
      status: response.status,
    });
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new GatewayError(AUTH_UPSTREAM, '钉钉接口返回非 JSON', 502, true);
  }
}

export function createDingtalkProvider(
  config: DingtalkConfig,
  timeoutMs: number,
): DingtalkProvider {
  const authUrl = (path: string): string => `${config.authBaseUrl.replace(/\/$/, '')}${path}`;
  const apiUrl = (path: string): string => `${config.apiBaseUrl.replace(/\/$/, '')}${path}`;
  const corpUrl = (path: string): string => `${config.corpBaseUrl.replace(/\/$/, '')}${path}`;

  return {
    createAuthorizeUrl: ({ state, redirectUri }) => {
      const query = new URLSearchParams({
        redirect_uri: redirectUri,
        response_type: 'code',
        client_id: config.appKey,
        scope: 'openid',
        state,
        prompt: 'consent',
      });
      return `${authUrl('/oauth2/auth')}?${query.toString()}`;
    },

    exchangeUserCode: async (code) => {
      const raw = await postJson(
        apiUrl('/v1.0/oauth2/userAccessToken'),
        {
          clientId: config.appKey,
          clientSecret: config.appSecret,
          code,
          grantType: 'authorization_code',
        },
        timeoutMs,
      );
      const parsed = userTokenSchema.safeParse(raw);
      if (!parsed.success) {
        throw new GatewayError(AUTH_UPSTREAM, '钉钉授权码换取令牌响应结构非法', 502, true);
      }
      return {
        userAccessToken: parsed.data.accessToken,
        corpId: parsed.data.corpId ?? 'ding-unknown-corp',
      };
    },

    fetchMe: async (userAccessToken) => {
      const raw = await request(
        apiUrl('/v1.0/contact/users/me'),
        { headers: { 'x-acs-dingtalk-access-token': userAccessToken } },
        timeoutMs,
      );
      const parsed = meSchema.safeParse(raw);
      if (!parsed.success) {
        throw new GatewayError(AUTH_UPSTREAM, '钉钉用户信息响应结构非法', 502, true);
      }
      return { unionId: parsed.data.unionId, nick: parsed.data.nick };
    },

    fetchCorpToken: async () => {
      const raw = await postJson(
        apiUrl('/v1.0/oauth2/accessToken'),
        { appKey: config.appKey, appSecret: config.appSecret },
        timeoutMs,
      );
      const parsed = corpTokenSchema.safeParse(raw);
      if (!parsed.success) {
        throw new GatewayError(AUTH_UPSTREAM, '钉钉企业令牌响应结构非法', 502, true);
      }
      return parsed.data.accessToken;
    },

    listDepartments: async (corpToken, parentDeptId) => {
      const raw = await postJson(
        corpUrl(`/topapi/v2/department/listsub?access_token=${encodeURIComponent(corpToken)}`),
        { dept_id: parentDeptId },
        timeoutMs,
      );
      const parsed = departmentListSchema.safeParse(raw);
      if (!parsed.success || parsed.data.errcode !== 0) {
        throw new GatewayError(AUTH_UPSTREAM, '钉钉部门列表响应非法或返回错误', 502, true, {
          errcode: parsed.success ? parsed.data.errcode : -1,
        });
      }
      return (parsed.data.result ?? []).map((item) => ({
        deptId: item.dept_id,
        name: item.name,
        parentId: item.parent_id,
      }));
    },

    listMembers: async (corpToken, deptId) => {
      const collected: DingtalkMember[] = [];
      let cursor = 0;
      for (let page = 0; page < 20; page += 1) {
        const raw = await postJson(
          corpUrl(`/topapi/v2/user/list?access_token=${encodeURIComponent(corpToken)}`),
          { dept_id: deptId, cursor, size: 100 },
          timeoutMs,
        );
        const parsed = memberListSchema.safeParse(raw);
        if (!parsed.success || parsed.data.errcode !== 0 || parsed.data.result === undefined) {
          throw new GatewayError(AUTH_UPSTREAM, '钉钉成员列表响应非法或返回错误', 502, true, {
            errcode: parsed.success ? parsed.data.errcode : -1,
          });
        }
        for (const item of parsed.data.result.list) {
          if (item.unionid === undefined || item.unionid === '') continue;
          collected.push({
            userId: item.userid,
            unionId: item.unionid,
            name: item.name,
            title: item.title ?? '',
            deptIds: item.dept_id_list ?? [deptId],
            active: item.active !== false,
          });
        }
        if (parsed.data.result.has_more !== true) break;
        cursor = parsed.data.result.next_cursor ?? cursor + 1;
      }
      return collected;
    },
  };
}
