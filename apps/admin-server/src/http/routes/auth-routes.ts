/**
 * 登录入口（解决「前端切 HTTP 后 127.0.0.1:8787 登录前 404」）。
 *
 * 选择的方案：**本机开发登录页 + dev session 端点**，由 `ADMIN_DEV_LOGIN` 门控（默认开）。
 * - `GET /` 返回一张人物选择页，点谁就以谁的身份签发会话；
 * - `GET /api/v1/auth/dingtalk/start` 是前端 LoginPage 拼出来的 SSO 入口，
 *   开发模式下 302 到选择页；未开启开发登录时返回 503 并明确说明「未配置钉钉 OIDC」——
 *   **绝不伪造一次假的钉钉登录**（那会让 fail-closed 变成 fail-open）。
 * 作者：Sam（@sam）
 */
import { revokeSession } from '../../db/session-repository.js';
import { listMembers, rolesOf } from '../../db/repository.js';
import { HttpProblem } from '../errors.js';
import { sendHtml, sendRedirect } from '../response.js';
import {
  SESSION_COOKIE,
  buildClearedCookie,
  buildSessionCookie,
  issueSession,
  parseCookies,
} from '../session.js';
import type { Handler, RequestContext, RouteDef } from '../types.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loginPageHtml(ctx: RequestContext): string {
  const redirect = ctx.url.searchParams.get('redirect') ?? '#/workbench';
  const rows = listMembers(ctx.db)
    .map((member) => {
      const roles = rolesOf(ctx.db, member.userId).join(' / ') || '无角色';
      const href = `/api/v1/auth/dev/session?as=${encodeURIComponent(member.userId)}&redirect=${encodeURIComponent(redirect)}`;
      return `<li><a href="${href}"><em>${escapeHtml(roles)}</em><strong>${escapeHtml(member.name)}</strong> <span>${escapeHtml(member.title)}</span></a></li>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>管理后台 · 本机开发登录</title>
<style>
 body{font-family:-apple-system,"PingFang SC",sans-serif;margin:0;padding:40px;background:#f6f7f9;color:#1f2328}
 h1{font-size:20px;margin:0 0 6px} p{color:#57606a;font-size:13px;margin:0 0 18px}
 ul{list-style:none;padding:0;margin:0;max-width:560px}
 li{background:#fff;border:1px solid #d8dee4;border-radius:8px;margin-bottom:8px}
 a{display:block;padding:12px 14px;text-decoration:none;color:#1f2328}
 a:hover{background:#f0f6ff} span{color:#57606a;margin-left:8px}
 em{float:right;font-style:normal;color:#0969da;font-size:12px}
 code{background:#eef1f4;padding:1px 5px;border-radius:4px}
</style></head>
<body><h1>管理后台 · 本机开发登录</h1>
<p>开发用身份选择页（<code>ADMIN_DEV_LOGIN=1</code>）。真实部署请接钉钉 OIDC，并把该开关置 0。</p>
<ul>${rows}</ul></body></html>`;
}

/** 根路径：开发模式出人物选择页；关闭开发登录后只告知服务已启动，不给任何取巧入口 */
export const rootPageHandler: Handler = (ctx) => {
  const html = ctx.config.devLogin
    ? loginPageHtml(ctx)
    : '<!doctype html><html lang="zh-CN"><body><h1>管理后台服务已启动</h1><p>本机开发登录已关闭，请通过钉钉 OIDC 登录。</p></body></html>';
  sendHtml(ctx.res, 200, html, ctx.traceId);
  return { status: 200, body: null, written: true };
};

const dingtalkStart: Handler = (ctx) => {
  if (!ctx.config.devLogin) {
    throw new HttpProblem(
      'SERVICE_BUSY',
      '尚未配置钉钉 OIDC（ADMIN_DEV_LOGIN=0）；请在部署环境配置钉钉应用凭证后重试',
    );
  }
  const redirect = ctx.url.searchParams.get('redirect') ?? '#/workbench';
  // 指向 /dev-login 而非 /：前端经 vite 代理访问时 / 是控制台首页，/dev-login 才会代理回本服务
  sendRedirect(ctx.res, `/dev-login?redirect=${encodeURIComponent(redirect)}`, ctx.traceId);
  return { status: 302, body: null, written: true };
};

const devSession: Handler = (ctx) => {
  if (!ctx.config.devLogin) {
    throw new HttpProblem('SERVICE_BUSY', '本机开发登录已关闭（ADMIN_DEV_LOGIN=0）');
  }
  const userId = ctx.url.searchParams.get('as') ?? '';
  const issued = issueSession(ctx.db, ctx.config, userId, new Date());
  if (!issued) throw new HttpProblem('NOT_FOUND', `用户不存在或已停用：${userId}`);
  const rawRedirect = ctx.url.searchParams.get('redirect') ?? '';
  // 请求来自控制台同源（vite 代理）时用相对跳转，避免 consoleOrigin 与实际访问主机不一致导致跳错端口；
  // 直连本服务登录页时仍需绝对地址，才能回到控制台。
  const sameAsConsole = ctx.req.headers.host === new URL(ctx.config.consoleOrigin).host;
  const base = sameAsConsole ? '' : ctx.config.consoleOrigin;
  const target = rawRedirect.startsWith('#') ? `${base}/${rawRedirect}` : `${base}/`;
  sendRedirect(ctx.res, target, ctx.traceId, {
    'Set-Cookie': buildSessionCookie(issued.sid, ctx.config.sessionTtlSeconds),
  });
  return { status: 302, body: null, written: true };
};

const logout: Handler = (ctx) => {
  const sid = parseCookies(ctx.req.headers.cookie)[SESSION_COOKIE];
  if (sid) revokeSession(ctx.db, sid, new Date().toISOString());
  return { status: 200, body: { ok: true }, headers: { 'Set-Cookie': buildClearedCookie() } };
};

export const authRoutes: RouteDef[] = [
  { id: null, method: 'GET', path: '/auth/dingtalk/start', auth: false, handler: dingtalkStart },
  { id: null, method: 'GET', path: '/auth/dev/session', auth: false, handler: devSession },
  { id: null, method: 'POST', path: '/auth/logout', auth: false, handler: logout },
];
