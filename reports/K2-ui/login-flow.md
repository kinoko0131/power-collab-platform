# 登录页与登录流程（K11）

> 作者：Sam（@sam）｜2026-11-03｜范围：`apps/desktop/src/renderer/**`

## 1. 态定义

界面只有五个可停留态；`ready` 是交接给工作台前的瞬时态，不单独成页。

| 态 | 触发来源 | 界面表现 | 出口 |
| --- | --- | --- | --- |
| `restoring` | 启动时立即渲染；随后读 `auth.startupState`（缺失时才退回 `auth.me`） | 品牌位 + 环状进度 + 「正在恢复登录状态」 | 自动流转，不出现按钮 |
| `unauthenticated` | `startupState=idle/unauthenticated`、`authenticated=false`，或宿主通道未装配 | 品牌位 + 「钉钉扫码登录」+ 一句说明 | `login` |
| `authorizing` | 点击登录后，直到宿主返回 | 「请在浏览器完成钉钉授权」+ 取消 | `cancel`（通道缺失时禁用） |
| `offline` | `startupState=offline`（宿主明确结论） | 「当前离线，稍后重试（无需重新扫码）」 | `retry` |
| `error` | 恢复/登录失败的错误码 | 标题/正文按码渲染 | `retry` 或 `relogin` |
| `ready` | `startupState=ready`，或恢复读到有效会话 | 不渲染，直接挂载工作台 | 交接 |

**不闪登录页**：`boot()` 先挂载登录容器并显示 `restoring`，`startupState()`/`me()` 返回后才决定进入工作台还是显示未登录页。绝不先渲染未登录页再“补”会话。

**离线只认宿主结论**：`offline` 只由 `auth.startupState` 的 `state='offline'` 触发；不再用 `me()` 返回的 `AUTH-2002` 反推（该码在错误态按「无法连接身份服务」渲染，出口 `retry`）。


## 2. 错误码 → 文案与出口

文案键集中在 `auth-model.ts`，组件只渲染；不在渲染层做版本或凭证推断。

| 码 | 含义 | 标题 | 出口 | 备注 |
| --- | --- | --- | --- | --- |
| `AUTH-2003` | 未登录 | 未登录 | 重新登录 | 正常流程通常表现为 `authenticated=false` |
| `AUTH-2004` | 会话过期 | 会话已过期 | 重新登录 | 普通过期 |
| `AUTH-2008` | 凭证已撤销 | 凭证已被撤销 | 重新登录 | 安全事件，提示联系管理员，与 2004 文案区分 |
| `AUTH-2002` | 网关不可达 | 无法连接身份服务 | 重试 | 明确「无需重新扫码」；启动期是否离线由 `startupState` 决定，该码本身不再推断 `offline` |
| `AUTH-2005` | 授权被拒绝 | 授权被拒绝 | 重新登录 | 用户拒绝或流程未完成；**用户自己取消时也以该码收尾**，按本地取消标记回未登录，不渲染此文案 |
| `AUTH-2013` | 回调配置不可用 | 登录暂不可用 | 重试 | 仅开发态；不展示回调地址/端口/堆栈 |
| 其他 | 未登记 | 登录失败 | 重试 | 保守回退，不猜测原因 |

## 3. 通道与事件契约

### 3.1 已接入通道

| 用途 | 通道 | 说明 |
| --- | --- | --- |
| 读取会话 | `aster.v1.auth.me` | 返回 `authenticated / mode / session`；`session` 不含任何令牌 |
| 发起登录 | `aster.v1.auth.login` | 阻塞最长 180s，等待用户在系统浏览器完成钉钉授权 |
| 取消登录 | `aster.v1.auth.login.cancel` | `{traceId}` → `{ok:true}`，超时 5s、幂等；挂在 `auth.login.cancel()` 上（非顶层方法） |
| 启动恢复结论 | `aster.v1.auth.startupState` | `{traceId}` → `{state}`，只读、不触发网络；五态 `idle / restoring / ready / unauthenticated / offline` |
| 退出 | `aster.v1.auth.logout` | 本轮登录页未使用，保留给后续账户菜单 |

`window.aster.v1.auth` 只做方法探测，不直连任何 URL；浏览器打开动作完全由主进程负责。

> 集成工作树说明：当前 `LocalAgent` 工作树 HEAD 仍是 38 通道版本，40 通道契约提交（`7c198d2`）尚在 `chore/auth-contracts-device-code` 分支。渲染层已按最终形状接入，契约合入后无需再改渲染层；在合入前运行会走 §3.3 的降级路径。

### 3.2 取消语义

1. 点击「取消」→ 立即置本地取消标记 `cancelRequested`、递增 `generation`，再调用 `auth.login.cancel()`。
2. 主进程保证取消后不再轮询 token、不建会话，并清理 refresh 密文与待吊销标记；渲染层**不做任何清理**。
3. 取消成功 → 回 `unauthenticated`，可立即再次发起登录。
4. `auth.login` 被取消时以 `AUTH-2005` 收尾；渲染层按本地取消标记把它归因为「用户自己取消」，**不渲染「授权被拒绝」**。若用户取消后已重新发起，新一次 `login()` 会清除该标记，旧结果由 `generation` 丢弃。
5. 取消后迟到的成功结果一律丢弃，绝不二次交接工作台。

### 3.3 缺失通道与降级

| 缺失项 | 降级行为 | 影响 |
| --- | --- | --- |
| `auth.startupState`（旧版主进程） | 退回 `auth.me()` 恢复；`AUTH-2002` 按错误态渲染，不再近似 `offline` | 无法区分“离线但凭证保留”与“未登录”，会少显示离线态，但不会误导重扫 |
| `auth.login.cancel` | 「取消」禁用，`title` 写明“宿主尚未提供取消通道” | 用户不能中断等待；渲染层仍用 generation 丢弃迟到结果 |
| `auth.login.state` | 不展示设备码/等待阶段 | 只显示“请在浏览器完成授权”，信息量较少 |
| `AUTH-2013` 通道声明 | 界面可按码渲染 | 已登记并补进 `IDENTITY_ERRORS`（40 通道版本） |

通道缺失时**不伪造状态**：桥完全不存在 → 未登录态并在页脚提示“登录服务尚未接通”；`me()` 返回未实现码 → 同样降级，不显示“已登录/离线”。

详细申请形状见 [`contract-requests.md` §6](./contract-requests.md)。

## 4. 启动与预览路由

| 路由 | 行为 |
| --- | --- |
| 默认 | 登录门禁 → `restoring` → 工作台或登录页 |
| `?demo=1` | 跳过登录门禁，直接进入演示工作台（界面有“预览数据”标识） |
| `?screen=auth&state=restoring\|unauthenticated\|authorizing\|offline\|error` | 固定夹具预览，左上角标注“视觉预览 · 固定夹具” |
| `?screen=auth&code=AUTH-2008` | 指定错误码夹具；`cancel=0` 可模拟取消通道缺失 |
| `?screen=loading` | 固定展示 `restoring`，兼容旧截图路由 |

预览路由不接真实认证桥，不写入任何本地状态。

## 5. 视觉与无障碍

- 白底为主，仅顶部一层极浅蓝色径向晕染；蓝色只出现在主按钮与进度环，不使用大面积色块。
- 品牌位：`createBrandSlot()` 读取约定路径 `apps/desktop/resources/brand/logo.svg`；文件缺失时自动回退文字标「电力协作平台」，不写死路径、不产生报错。
- 入场只做一次 180ms 位移淡入；进度环 1.6s 匀速旋转；`prefers-reduced-motion` 与 `[data-pc-motion='reduced']` 下全部静止。
- 非模态：无全屏遮罩、不抢焦点、不阻断其他窗口输入。
- 所有出口都是原生 `<button type="button">`，可 Tab 聚焦、可用回车/空格触发；禁用态带 `title` 原因。
- 错误与离线文案进入 `role="alert"` + `aria-live="assertive"` 的播报区；标题使用 `aria-live="polite"`。
- 面板通过 `aria-busy` 表达恢复/授权等待，避免读屏把“加载中”读成可操作。

## 6. 代码落点

| 文件 | 职责 |
| --- | --- |
| `features/auth/auth-model.ts` | 五态与错误码 → 文案/动作的纯函数 |
| `features/auth/auth-bridge.ts` | 只读 `window.aster.v1.auth`；接入 `auth.startupState` 与挂在 `auth.login` 上的 `.cancel()`（均可选，缺失走降级） |
| `features/auth/auth-controller.ts` | `startupState` 五态映射、恢复、登录、取消、重试；generation 丢弃迟到结果 + 本地取消标记区分 AUTH-2005 |
| `features/auth/auth-view.ts` | DOM、进度环、按钮、`aria-live`、品牌位 |
| `features/auth/auth-preview.ts` | `?screen=auth` 固定夹具 |
| `features/auth/styles/auth.css` | 白底、按钮、进度环、预览标注 |
| `features/workbench/boot.ts` | 启动门禁；`?demo=1` 显式绕过；预览路由 |

## 7. 测试

- `auth-model.test.ts`：五态映射、取消禁用、离线“无需重新扫码”且无「重新登录」出口、六类错误码文案、2008 与 2004 区分、2013 不暴露细节、未知码回退。
- `auth-controller.test.ts`：`startupState` 五态逐一映射、`ready` 直接交接、`offline` 只有 `retry`；`startupState` 缺失/失败退回 `me()`；`me` 的 `AUTH-2002` 进入错误态（不再近似离线）；未实现码与桥缺失降级；登录成功/失败；取消 → 回未登录 → 可再次发起；取消后迟到成功被丢弃；取消后迟到 `AUTH-2005` 不渲染「授权被拒绝」；取消后重新发起时旧结果不打断新一轮；取消通道缺失返回 false。
- `auth-view.test.ts`：按钮可触达与点击转发、品牌回退文字、取消禁用原因、离线警示色、`role=alert` 播报、恢复态无按钮。

验证命令：`npm run g1`、`npm run typecheck`、`npm run lint`、改动文件 `prettier --check`。

## 8. 与菜单入口的关系

登录页是启动门禁，不放在任何菜单里；“退出登录 / 切换账号”属于后续账户菜单，本轮未接入，避免在未确认产品入口前新增菜单项。更新浮层的「检查更新」仍在设置页，与登录流程互不影响。

## 9. 截图

均为真实构建产物（`apps/desktop/dist/renderer`）+ 本机 Chrome，`?screen=auth` 固定夹具，左上角标注“视觉预览 · 固定夹具”。

- `reports/K2-ui/screenshots/login-restoring.png`：恢复中（环状进度，无按钮）
- `reports/K2-ui/screenshots/login-unauthenticated.png`：未登录（Logo 缺失 → 文字标回退）
- `reports/K2-ui/screenshots/login-authorizing.png`：授权等待 + 取消（`auth.login.cancel` 已接入，按钮启用）
- `reports/K2-ui/screenshots/login-authorizing-degraded.png`：旧版主进程夹具（`cancel=0&degraded=1`），取消禁用并说明未接通，不崩溃
- `reports/K2-ui/screenshots/login-offline.png`：离线但凭证保留（`startupState=offline`，只有「重试」，无「重新登录」）
- `reports/K2-ui/screenshots/login-error-revoked.png`：`AUTH-2008` 凭证撤销
- `reports/K2-ui/screenshots/login-error-callback.png`：`AUTH-2013` 回调配置不可用（不暴露内部细节）

## 10. 边界

- 只改 `apps/desktop/src/renderer/**` 与 `reports/K2-ui/**`；未改 `main/**`、`preload/**`、`packages/contracts/**`。
- 未签 `tests.lock.json`、未打包、未开 PR。
- 未写任何版本比较、本地凭证推断或 URL 直连。
