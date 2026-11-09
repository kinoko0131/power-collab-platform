/**
 * 浏览器侧页面：只用于设备码核对与授权结果展示。
 *
 * 页面绝不输出 device_code、OAuth state、令牌或上游原始报文；
 * 只展示 user_code 与状态文案。
 *
 * 作者：Sam（@sam）
 */
const STYLE = `
  :root{color-scheme:light}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7fb;
       font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;color:#1f2530}
  main{width:min(92vw,420px);background:#fff;border-radius:14px;padding:28px 26px;
       box-shadow:0 10px 30px rgba(20,40,80,.08)}
  h1{font-size:19px;margin:0 0 6px}
  p{margin:8px 0;color:#4a5568}
  .code{font:600 26px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em;
        text-align:center;padding:14px;margin:16px 0;border:1px solid #dbe3ef;border-radius:10px;background:#f9fbff}
  .row{display:flex;gap:10px;margin-top:16px}
  button{flex:1;padding:11px 14px;border-radius:10px;border:1px solid #cfd8e6;background:#fff;
         font-size:15px;cursor:pointer}
  button.primary{background:#1d66d1;border-color:#1d66d1;color:#fff}
  .hint{font-size:13px;color:#6b7787;margin-top:14px}
  .error{color:#b42318}
`;
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main></body></html>`;
}

export function renderVerifyForm(message?: string): string {
  return page(
    '设备登录核对',
    `<h1>设备登录核对</h1>
     <p>请输入设备上显示的核对码（形如 ABCD-1234）。</p>
     ${message === undefined ? '' : `<p class="error">${escapeHtml(message)}</p>`}
     <form method="get" action="/auth/device/verify">
       <input name="user_code" autocomplete="off" spellcheck="false" placeholder="ABCD-1234"
              style="width:100%;padding:12px;border:1px solid #cfd8e6;border-radius:10px;font-size:16px">
       <div class="row"><button class="primary" type="submit">继续</button></div>
     </form>`,
  );
}

export function renderConfirmPage(userCode: string): string {
  return page(
    '确认设备登录',
    `<h1>确认设备登录</h1>
     <p>请核对设备上显示的代码是否一致：</p>
     <div class="code">${escapeHtml(userCode)}</div>
     <p>确认后将跳转到钉钉完成身份验证；授权码换令牌全部在服务端完成。</p>
     <form method="post" action="/auth/device/verify/confirm">
       <input type="hidden" name="user_code" value="${escapeHtml(userCode)}">
       <div class="row"><button class="primary" type="submit">使用钉钉确认</button></div>
     </form>
     <form method="post" action="/auth/device/verify/deny">
       <input type="hidden" name="user_code" value="${escapeHtml(userCode)}">
       <div class="row"><button type="submit">不是我，拒绝登录</button></div>
     </form>
     <p class="hint">该代码 5 分钟内有效，仅可使用一次。</p>`,
  );
}

/**
 * 「跳转中」中间页：确认 POST 的同源 200 响应，绝不携带跨源 Location。
 *
 * 为什么存在：页面 CSP 为 form-action 'self'，Chromium 会检查表单提交的整个重定向链，
 * 确认 POST 若直接 302 到钉钉授权端点（跨源）会被 net::ERR_ABORTED 拦停（E1 取证缺陷）。
 * 这里把跨源跳转从「表单提交链」移到「文档自身导航」：meta refresh 与普通链接导航
 * 都不属于表单提交链（CSP 的 navigate-to 未标准化、浏览器不据此拦截表单链之外的导航），
 * 因此 form-action 'self' 原样保留，不放宽任何策略。目标路径为同源相对路径，
 * 授权 URL（含一次性 oauth state）由服务端在 /proceed 端点内重新构造，绝不出现在本页。
 */
export function renderProceedPage(userCode: string): string {
  const proceedHref = `/auth/device/verify/proceed?user_code=${encodeURIComponent(userCode)}`;
  return page(
    '正在跳转钉钉',
    `<meta http-equiv="refresh" content="0;url=${proceedHref}">
     <h1>正在跳转钉钉…</h1>
     <p>授权跳转由本页发起，目标地址来自服务端同源的确认延续端点。</p>
     <div class="row"><a class="primary" href="${proceedHref}"
        style="flex:1;text-align:center;padding:11px 14px;border-radius:10px;background:#1d66d1;color:#fff;text-decoration:none">继续前往钉钉授权</a></div>`,
  );
}

export function renderStatusPage(title: string, message: string): string {
  return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

export function renderCallbackSuccess(): string {
  return page(
    '登录已确认',
    `<h1>登录已确认</h1><p>可以回到应用继续操作，本页面不会显示任何令牌。</p>`,
  );
}
