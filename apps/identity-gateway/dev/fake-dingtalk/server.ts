/**
 * 可复现的假钉钉（仅用于本地/测试）。
 *
 * 目的：在没有 AppKey/AppSecret 的情况下，用真实端点形态完成服务端授权码换令牌、
 * 通讯录同步的全链路验证。真凭证到位后只需把三个 baseUrl 指回钉钉官方域名，
 * 网关业务代码零改动。
 *
 * 启动：`FAKE_DINGTALK_PORT=4319 pnpm --filter @powercollab/identity-gateway fake-dingtalk`
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface FixtureDepartment {
  dept_id: number;
  name: string;
  parent_id: number;
}
interface FixtureUser {
  userid: string;
  unionid: string;
  name: string;
  title: string;
  dept_id_list: number[];
  active: boolean;
}
interface Fixture {
  corpId: string;
  appKey: string;
  appSecret: string;
  departments: FixtureDepartment[];
  users: FixtureUser[];
}

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/org.json', import.meta.url)), 'utf8'),
) as Fixture;

const issuedCodes = new Map<string, string>(); // code -> userid
const userTokens = new Map<string, string>(); // access token -> userid
let currentUserId = process.env['FAKE_DINGTALK_USER'] ?? 'u-1001';

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(payload);
}
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function userById(userId: string): FixtureUser {
  const user = fixture.users.find((item) => item.userid === userId);
  if (user === undefined) throw new Error(`fixture 中不存在用户 ${userId}`);
  return user;
}

/** 供测试在进程内拉起同一份假钉钉实现 */
export function createFakeDingtalkServer(): Server {
  return createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      json(res, 500, { errcode: -1, errmsg: String(error) });
    });
  });
}

export function setFakeDingtalkUser(userId: string): void {
  if (fixture.users.every((item) => item.userid !== userId)) {
    throw new Error(`fixture 中不存在用户 ${userId}`);
  }
  currentUserId = userId;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/__fake/health') {
    json(res, 200, { ok: true, user: currentUserId });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/__fake/user') {
    const body = await readJson(req);
    const next = body['userId'];
    if (typeof next !== 'string' || fixture.users.every((item) => item.userid !== next)) {
      json(res, 400, { ok: false, message: '未知用户' });
      return;
    }
    currentUserId = next;
    json(res, 200, { ok: true, user: currentUserId });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/oauth2/auth') {
    const redirectUri = url.searchParams.get('redirect_uri');
    const state = url.searchParams.get('state');
    if (redirectUri === null || state === null) {
      json(res, 400, { error: 'invalid_request' });
      return;
    }
    const code = `fc_${randomUUID()}`;
    issuedCodes.set(code, currentUserId);
    const target = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
    res.writeHead(302, { location: target });
    res.end();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1.0/oauth2/userAccessToken') {
    const body = await readJson(req);
    const code = body['code'];
    const userId = typeof code === 'string' ? issuedCodes.get(code) : undefined;
    if (typeof code !== 'string' || userId === undefined) {
      json(res, 400, { code: 'invalid_grant', message: '授权码无效或已使用' });
      return;
    }
    issuedCodes.delete(code);
    const accessToken = `uat_${randomUUID()}`;
    userTokens.set(accessToken, userId);
    json(res, 200, {
      accessToken,
      refreshToken: `frt_${randomUUID()}`,
      expireIn: 7200,
      corpId: fixture.corpId,
    });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/v1.0/contact/users/me') {
    const token = req.headers['x-acs-dingtalk-access-token'];
    const userId = typeof token === 'string' ? userTokens.get(token) : undefined;
    if (userId === undefined) {
      json(res, 401, { code: 'Unauthorized', message: 'invalid access token' });
      return;
    }
    const user = userById(userId);
    json(res, 200, {
      nick: user.name,
      unionId: user.unionid,
      openId: `open-${user.userid}`,
      avatarUrl: '',
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1.0/oauth2/accessToken') {
    await readJson(req);
    json(res, 200, { accessToken: `corp_${randomUUID()}`, expireIn: 7200 });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/topapi/v2/department/listsub') {
    const body = await readJson(req);
    const parentId = body['dept_id'];
    const children = fixture.departments.filter((dept) => dept.parent_id === parentId);
    json(res, 200, { errcode: 0, errmsg: 'ok', result: children });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/topapi/v2/user/list') {
    const body = await readJson(req);
    const deptId = body['dept_id'];
    const list = fixture.users.filter((user) => user.dept_id_list.includes(deptId as number));
    json(res, 200, { errcode: 0, errmsg: 'ok', result: { has_more: false, next_cursor: 0, list } });
    return;
  }
  json(res, 404, { errcode: 404, errmsg: `unknown path: ${url.pathname}` });
}

const port = Number(process.env['FAKE_DINGTALK_PORT'] ?? '4319');
const host = process.env['FAKE_DINGTALK_HOST'] ?? '127.0.0.1';
const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = createFakeDingtalkServer();
  server.listen(port, host, () => {
    process.stdout.write(
      `fake-dingtalk 已启动：http://${host}:${port}（默认用户 ${currentUserId}）\n`,
    );
  });
}
