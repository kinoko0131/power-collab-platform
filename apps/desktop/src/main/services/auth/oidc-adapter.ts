/**
 * 钉钉 OIDC 适配器：授权 URL、授权码换取、用户/部门/成员拉取。
 *
 * 关键约束：
 * - 适配器不读取环境变量、不持有密钥；appKey/appSecret 由调用方在发请求前注入。
 * - mock 与 real 共用本文件，差异只在注入的 HttpTransport（spec/30 §2.2）。
 * - 未知字段不猜测解析：必需字段缺失即 `ASTER-DEP-CONTRACT-MISMATCH`。
 *
 * 作者：Sam（@sam）
 */
import { DependencyError } from './dependency-errors.js';
import { classifyHttpFailure, DomainError } from './auth-errors.js';
import type { HttpResponse, HttpTransport, Clock } from './types.js';
import { TransportError } from './types.js';
import type { DirectoryUser, MemberPage, TokenSet } from './types.js';

export interface OidcEndpoints {
  readonly authorizeUrl: string;
  readonly userTokenUrl: string;
  readonly refreshTokenUrl: string;
  readonly userInfoUrl: string;
  readonly corpTokenUrl: string;
  readonly unionIdLookupUrl: string;
  readonly userDetailUrl: string;
  readonly departmentListUrl: string;
  readonly memberListUrl: string;
  readonly clientId: string;
  readonly scope: string;
  readonly redirectPath: string;
}

export interface DingTalkAdapter {
  readonly depId: 'idp.dingtalk';
  readonly endpoints: OidcEndpoints;
  buildAuthorizeUrl(input: AuthorizeUrlInput): string;
  exchangeCode(input: ExchangeCodeInput): Promise<TokenSet>;
  refreshToken(input: RefreshInput): Promise<TokenSet>;
  fetchCurrentUser(userAccessToken: string): Promise<{ unionId: string; nick: string }>;
  fetchCorpToken(appKey: string, appSecret: string): Promise<string>;
  resolveDirectoryUser(corpAccessToken: string, unionId: string): Promise<DirectoryUser>;
  listDepartments(corpAccessToken: string, parentDeptId: number): Promise<readonly RawDepartment[]>;
  listMembers(corpAccessToken: string, deptId: number, cursor: number): Promise<MemberPage>;
}

export interface RawDepartment {
  readonly deptId: number;
  readonly name: string;
  readonly parentId: number;
  readonly order: number;
}

export interface AuthorizeUrlInput {
  readonly state: string;
  readonly codeChallenge: string;
  readonly redirectUri: string;
}

export interface ExchangeCodeInput {
  readonly appKey: string;
  readonly appSecret: string;
  readonly code: string;
  readonly codeVerifier?: string;
}

export interface RefreshInput {
  readonly appKey: string;
  readonly appSecret: string;
  readonly refreshToken: string;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 响应不是对象`);
  }
  return value as Record<string, unknown>;
}

function asString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value === '') {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 缺少 ${key}`);
  }
  return value;
}

function asNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 缺少 ${key}`);
  }
  return value;
}

function transportFailure(error: TransportError): DomainError {
  if (error.kind === 'aborted') return new DomainError('AUTH-2005', error.message);
  return new DomainError('AUTH-2002', error.message);
}

function withAccessToken(url: string, token: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('access_token', token);
  return parsed.toString();
}

const CLOCK_SKEW_LIMIT_MS = 5 * 60 * 1000;

export function createDingTalkAdapter(options: {
  readonly transport: HttpTransport;
  readonly endpoints: OidcEndpoints;
  readonly clock: Clock;
  readonly requestTimeoutMs?: number;
}): DingTalkAdapter {
  const timeoutMs = options.requestTimeoutMs ?? 10_000;

  async function send(
    phase: string,
    request: {
      readonly method: 'GET' | 'POST';
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<HttpResponse> {
    let response: HttpResponse;
    try {
      response = await options.transport.request({
        method: request.method,
        url: request.url,
        headers: request.headers ?? {},
        ...(request.body === undefined ? {} : { body: request.body }),
        timeoutMs,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
    } catch (error) {
      if (error instanceof TransportError) throw transportFailure(error);
      throw error;
    }
    const date = response.headers['date'];
    if (date !== undefined) {
      const serverTime = Date.parse(date);
      if (!Number.isFinite(serverTime)) {
        throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', 'Date 响应头非法');
      }
      if (Math.abs(serverTime - options.clock.now()) > CLOCK_SKEW_LIMIT_MS) {
        throw new DomainError('AUTH-2011');
      }
    }
    if (response.status >= 400) {
      throw classifyHttpFailure({ phase, status: response.status, body: response.body });
    }
    return response;
  }

  function parseTokenSet(response: HttpResponse, label: string): TokenSet {
    const body = asRecord(response.body, label);
    const corpId = body['corpId'];
    return {
      accessToken: asString(body, 'accessToken', label),
      refreshToken: asString(body, 'refreshToken', label),
      expiresInSec: asNumber(body, 'expireIn', label),
      ...(typeof corpId === 'string' && corpId !== '' ? { corpId } : {}),
    };
  }

  function parseTopApi(response: HttpResponse, label: string): unknown {
    const body = asRecord(response.body, label);
    const errcode = body['errcode'];
    if (typeof errcode !== 'number') {
      throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 缺少 errcode`);
    }
    if (errcode !== 0) {
      throw classifyHttpFailure({ phase: 'org', status: 200, body, errcode });
    }
    return body['result'];
  }

  return {
    depId: 'idp.dingtalk',
    endpoints: options.endpoints,

    buildAuthorizeUrl(input: AuthorizeUrlInput): string {
      const url = new URL(options.endpoints.authorizeUrl);
      url.searchParams.set('redirect_uri', input.redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', options.endpoints.clientId);
      url.searchParams.set('scope', options.endpoints.scope);
      url.searchParams.set('state', input.state);
      url.searchParams.set('prompt', 'consent');
      url.searchParams.set('code_challenge', input.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      return url.toString();
    },

    async exchangeCode(input: ExchangeCodeInput): Promise<TokenSet> {
      const body: Record<string, string> = {
        clientId: input.appKey,
        clientSecret: input.appSecret,
        code: input.code,
        grantType: 'authorization_code',
      };
      if (input.codeVerifier !== undefined) body['codeVerifier'] = input.codeVerifier;
      const response = await send('auth', {
        method: 'POST',
        url: options.endpoints.userTokenUrl,
        body,
      });
      return parseTokenSet(response, 'userAccessToken');
    },

    async refreshToken(input: RefreshInput): Promise<TokenSet> {
      const response = await send('auth', {
        method: 'POST',
        url: options.endpoints.refreshTokenUrl,
        body: {
          clientId: input.appKey,
          clientSecret: input.appSecret,
          refreshToken: input.refreshToken,
          grantType: 'refresh_token',
        },
      });
      return parseTokenSet(response, 'refreshToken');
    },

    async fetchCurrentUser(userAccessToken: string): Promise<{ unionId: string; nick: string }> {
      const response = await send('auth', {
        method: 'GET',
        url: options.endpoints.userInfoUrl,
        headers: { 'x-acs-dingtalk-access-token': userAccessToken },
      });
      const body = asRecord(response.body, 'users/me');
      return {
        unionId: asString(body, 'unionId', 'users/me'),
        nick: asString(body, 'nick', 'users/me'),
      };
    },

    async fetchCorpToken(appKey: string, appSecret: string): Promise<string> {
      const response = await send('auth', {
        method: 'POST',
        url: options.endpoints.corpTokenUrl,
        body: { appKey, appSecret },
      });
      return asString(asRecord(response.body, 'corpToken'), 'accessToken', 'corpToken');
    },

    async resolveDirectoryUser(corpAccessToken: string, unionId: string): Promise<DirectoryUser> {
      const lookup = await send('org', {
        method: 'POST',
        url: withAccessToken(options.endpoints.unionIdLookupUrl, corpAccessToken),
        body: { unionid: unionId },
      });
      const userId = asString(
        asRecord(parseTopApi(lookup, 'getbyunionid'), 'getbyunionid'),
        'userid',
        'getbyunionid',
      );
      const detail = await send('org', {
        method: 'POST',
        url: withAccessToken(options.endpoints.userDetailUrl, corpAccessToken),
        body: { userid: userId, language: 'zh_CN' },
      });
      const record = asRecord(parseTopApi(detail, 'user/get'), 'user/get');
      const deptIds = record['dept_id_list'];
      const title = record['title'];
      const status = record['status'];
      return {
        userId: asString(record, 'userid', 'user/get'),
        unionId,
        displayName: asString(record, 'name', 'user/get'),
        title: typeof title === 'string' ? title : '',
        deptIds: Array.isArray(deptIds)
          ? deptIds.filter((id): id is number => typeof id === 'number')
          : [],
        status: status === 'left' || status === 'disabled' ? status : 'active',
      };
    },

    async listDepartments(
      corpAccessToken: string,
      parentDeptId: number,
    ): Promise<readonly RawDepartment[]> {
      const response = await send('org', {
        method: 'POST',
        url: withAccessToken(options.endpoints.departmentListUrl, corpAccessToken),
        body: { dept_id: parentDeptId, language: 'zh_CN' },
      });
      const result = parseTopApi(response, 'department/listsub');
      if (!Array.isArray(result)) {
        throw new DependencyError(
          'ASTER-DEP-CONTRACT-MISMATCH',
          'department/listsub: result 不是数组',
        );
      }
      return result.map((item) => {
        const record = asRecord(item, 'department');
        return {
          deptId: asNumber(record, 'dept_id', 'department'),
          name: asString(record, 'name', 'department'),
          parentId: asNumber(record, 'parent_id', 'department'),
          order: asNumber(record, 'order', 'department'),
        };
      });
    },

    async listMembers(
      corpAccessToken: string,
      deptId: number,
      cursor: number,
    ): Promise<MemberPage> {
      const response = await send('org', {
        method: 'POST',
        url: withAccessToken(options.endpoints.memberListUrl, corpAccessToken),
        body: { dept_id: deptId, cursor, size: 100, language: 'zh_CN' },
      });
      const result = asRecord(parseTopApi(response, 'user/list'), 'user/list');
      const list = result['list'];
      if (!Array.isArray(list)) {
        throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', 'user/list: list 不是数组');
      }
      const hasMore = result['has_more'] === true;
      const nextCursor = result['next_cursor'];
      if (hasMore && typeof nextCursor !== 'number') {
        throw new DomainError('ORG-3001', '增量游标缺失');
      }
      return {
        members: list.map((item) => {
          const record = asRecord(item, 'member');
          const deptIds = record['dept_id_list'];
          const memberStatus = record['status'];
          return {
            userId: asString(record, 'userid', 'member'),
            displayName: asString(record, 'name', 'member'),
            title: typeof record['title'] === 'string' ? record['title'] : '',
            deptIds: Array.isArray(deptIds)
              ? deptIds.filter((id): id is number => typeof id === 'number')
              : [],
            status:
              memberStatus === 'left' || memberStatus === 'disabled' ? memberStatus : 'active',
            modifiedAt: options.clock.now(),
          };
        }),
        hasMore,
        nextCursor: typeof nextCursor === 'number' ? nextCursor : null,
      };
    },
  };
}
