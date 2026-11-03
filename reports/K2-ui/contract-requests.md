# K2 → 其他所有权方：契约/补丁请求

> 作者：Sam（@sam）｜申请日期 2026-11-03｜来源任务 K2-UI

本次品牌 logo 接入（`--pn-brand-*` token、标记资源、使用规范）只落在：

- `packages/ui-kit/src/tokens/**`（token 与说明）
- `apps/desktop/src/renderer/**`（登录页、首屏、空状态、加载态）
- `apps/desktop/build/**`（应用图标，`git add -f` 因为 `.gitignore` 有 `build/`）
- `docs/spec/21` 的 B-01–B-04 段（用户明确要求补 logo 使用规范）
- `reports/K2-ui/**`

**未触碰**：`apps/admin-console/**`、`apps/desktop/src/main/**`、`preload/**`、`packages/contracts/**`、根配置、`tests.lock.json`。

## 1. 管理后台（apps/admin-console）

### 1.1 现状

`apps/admin-console/src/main.tsx` 已 `import '@powercollab/ui-kit/tokens/theme-light.css'`，因此 **token 会自动继承**，不需要管理后台再复制一份色值；本次不需要为色值单独提交补丁。

### 1.2 需要的改动（若管理后台希望展示品牌标记）

最小补丁（两处）：

**a. 复制标记资源**（源文件 `apps/desktop/src/renderer/features/workbench/assets/logo.ts` 为 data URI，管理后台可直接复用同一份 base64）：

```ts
// apps/admin-console/src/assets/logo.ts（新建）
// 品牌标记（透明 PNG，裁切未改色）。作者：Sam（@sam）
export const LOGO_MARK =
  'data:image/png;base64,<与 desktop/renderer/assets/logo.ts 相同的 base64>';
```

**b. 顶栏左侧加入 28px 标记**（示例落在 `apps/admin-console/src/components/AppHeader.tsx`，实际文件名以现有实现为准）：

```diff
+ import { LOGO_MARK } from '../assets/logo.js';
+
  export function AppHeader() {
    return (
      <header className="admin-header">
+       <img
+         alt="电力协作平台标记"
+         className="admin-header__mark"
+         height={28}
+         src={LOGO_MARK}
+         width={28}
+       />
        <span className="admin-header__title">电力协作平台 · 管理后台</span>
      </header>
    );
  }
```

**c. 样式**（追加到 `apps/admin-console/src/styles/foundation.css` 或组件样式，不要改写 ui-kit token）：

```css
/* 标记：等比缩放，四周净空 ≥0.25×高度（28px → 7px） */
.admin-header__mark {
  display: block;
  flex: none;
  width: 28px;
  height: 28px;
  margin-right: 12px;
  object-fit: contain;
}
```

### 1.3 管理后台可用的新 token

```css
--pn-brand-deep: #05427e; /* 10.06:1，可用于文字 */
--pn-brand-primary: #1569b1; /* 5.70:1，可用于文字 */
--pn-brand-light: #47a0d9; /* 2.88:1，仅图形 */
--pn-brand-leaf: #68a73d; /* 2.92:1，仅图形 */
--pn-brand-surface: #eaf3fb; /* 图标底板 */
--pn-brand-line: #05427e33;
--pn-brand-gradient-start: #2e89c9;
--pn-brand-gradient-end: #05427e;
```

硬约束：`--pn-brand-light` / `--pn-brand-leaf` 不得用于文字或按钮文字；主按钮仍用 `--pn-color-brand`（#2A5C96，6.84:1）。

## 2. 契约层（packages/contracts）

无新增 IPC。logo 是渲染层静态资源（data URI 内嵌，`apps/desktop/scripts/build.mjs` 只复制 html/css，不复制二进制），不涉及通道。

## 3. 主进程 / 预加载

无改动。应用图标只是构建资源（`apps/desktop/build/icon.png`、`icon.icns`、`icons/icon-{16,32,64}.png`），未运行 electron-builder。
