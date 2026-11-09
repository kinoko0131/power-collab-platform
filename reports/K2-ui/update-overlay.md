# K8 ·「更新就绪」常驻浮层

作者：Sam（@sam）

## 1. 定位

更新浮层是更新能力的**产品出口**，不是更新判定中心：

- 是否可更新、是否强制、灰度、`minimumVersion`、安装模式全部由宿主 `UpdateStatus` 决定；
- 渲染层只做「宿主状态 → 六态视图」的机械映射，**没有任何 `version < x.y.z` 比较**；
- 浮层常驻但非模态：无遮罩、不抢焦点、不阻断编辑器输入。

## 2. 六态定义

| 界面态 | 宿主状态来源 | 视觉 | 主操作 | 可关闭 |
| --- | --- | --- | --- | --- |
| checking | `state=checking` | 环状下箭头，弧线缓慢旋转 | 无 | 是 |
| downloading | `state=downloading` + `progress` | 环状进度 + `42% · 27.0 MB / 64.0 MB` | 取消（缺通道时显式禁用） | 是 |
| ready | `state=downloaded` / `restart-required`，`required=false` | 环状下箭头，满环 | 「更新」→ `install({confirmQuit:true})` | 是 |
| installing | `state=installing` | 环状进度 + 「正在安装，请勿退出」 | 「安装中」禁用 | **否** |
| failed | `state=failed`，`required=false` | 警示色图标 + 宿主 `lastError.message` | 「重试」 | 是 |
| forced | `required=true`（available / downloaded / failed） | 警示色、无 `×`、说明必须升级 | 「更新」/「重试」 | **否** |

补充映射：

- `available` 且非强制 → **不弹常驻浮层**（只有「可更新」，不打扰用户）；
- `idle` / `up-to-date` / `managed` → 静默；
- `failed` 且强制 → 并入 forced，无关闭入口。

实现：`apps/desktop/src/renderer/features/updates/update-model.ts`。

## 3. 三条行为规则

1. **W-RUN 期间不弹**
   - `boot.ts` 订阅工作台状态，`toWorkState(activeTask(state)) === 'W-RUN'` 时调用
     `overlay.setRunning(true)`；
   - 浮层隐藏，侧栏底部出现「有更新待处理」静默标记；任务结束后自动恢复。

2. **`×` 只记版本**
   - 关闭只写 `localStorage['aster.update.skippedVersion'] = version`；
   - 不写任何“全局关闭更新”标记；设置页「检查更新」始终可点；
   - 手动检查会临时忽略 skip，让该版本重新出现；再次关闭仍只更新 skippedVersion。

3. **已下载未更新则下次启动重现**
   - 宿主 `UpdateStatus` 持久化 `downloaded` / `restart-required`；
   - 渲染层启动后第一次 `status` 即进入 ready，不重新下载、不静默丢弃。

实现：`update-controller.ts` / `update-overlay.ts`。

## 4. IPC 与事件契约

已复用 `window.aster.v1.update` 四个既有通道：

| 动作 | 通道 |
| --- | --- |
| 启动/轮询 | `update.status`（1s，页面隐藏时跳过） |
| 手动检查 | `update.check({ manual: true })` |
| 下载 | `update.download` |
| 重启安装 | `update.install({ confirmQuit: true })` |

缺口（已登记到 `reports/K2-ui/contract-requests.md` §5）：

- `update.onEvent`：契约已有 `UpdateEventBridge`，但 preload 尚未转发五个事件；
  本轮用 `status` 轮询兜底，不影响六态正确性。
- `update.cancel`：契约没有取消通道，界面「取消」显式禁用并写明原因，不伪造成功。
- 渲染层不直连任何 URL；更新源由主进程签名清单决定。

## 5. 与菜单入口的关系

- 「检查更新」入口放在**设置页 → 软件更新**卡片；只要 preload 暴露 update 通道就始终可见，
  不受 skippedVersion 影响。
- W-RUN 期间入口仍可点，但结果只落到静默标记，不弹浮层。
- 没有“静默安装”入口：安装只能由用户点击 `install` 触发。

## 6. 无障碍

- 卡片 `role="region"` + `aria-label="软件更新"`，非模态、无焦点陷阱；
- 状态变化用 `aria-live="polite"`，只在状态迁移时播报，进度百分比不打扰读屏；
- 所有按钮有可读文本；关闭按钮有 `aria-label`；
- `prefers-reduced-motion` 下关闭入场与旋转动画。

## 7. Logo 槽位

- 约定路径：`apps/desktop/resources/brand/logo.svg`（从 `dist/renderer` 起算
  `../../resources/brand/logo.svg`）；
- 文件存在 → 显示图片；缺失 → 回退文字标「电力协作平台」；
- 路径只在 `brand-slot.ts` 一处常量中维护，组件不散落资源地址；
- 当前用于 W-RUN 静默标记的品牌位，不改变浮层截图形态。

## 8. 视觉

- 白底 + `--pc-brand` 蓝色点缀，按钮使用品牌蓝；**未引入参考截图的品牌绿**；
- 环状图标 + 进度环、克制的 hover/active 与 180ms 入场；
- 延续现有 token：圆角、阴影、字号、动效时长。

## 9. 验证

- `npm run g1`：1109 例通过（基线 1082 + 新增 27）；
- `npm run typecheck` / `npm run lint` / `npm run format`：通过；
- 视觉预览（真实构建产物，Chrome 无头截图）：
  - `reports/K2-ui/screenshots/update-six-states.png`
  - `reports/K2-ui/screenshots/update-ready.png`
  - `reports/K2-ui/screenshots/update-forced.png`
- 预览入口：`?screen=update`（六态板）、`?screen=update&state=ready|forced|...`（单态）。
  预览使用固定夹具，页面内已标注“不代表真实更新状态”，生产启动路径不会进入。
