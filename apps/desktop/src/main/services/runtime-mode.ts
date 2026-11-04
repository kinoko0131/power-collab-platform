/**
 * 运行形态单点判定。
 *
 * Electron 用 `electron dist/main/index.js`（`pnpm dev:desktop`）直启时，
 * `app.isPackaged` 也会被置为 true，但 `process.defaultApp` 同时为 true；
 * 只看 `app.isPackaged` 会把开发态误判成生产（模型档位/身份/更新三处口径分裂）。
 * 打包产物 `process.defaultApp` 恒为 false，因此“两者同时成立”是唯一判定口径。
 *
 * 作者：Sam（@sam）
 */
export interface PackagedAppLike {
  readonly isPackaged?: boolean;
}

/** 是否真正以打包产物运行；身份、更新、模型档位三处必须共用本函数结果 */
export function isPackagedRun(appLike: PackagedAppLike, defaultApp: boolean | undefined): boolean {
  return appLike.isPackaged === true && defaultApp !== true;
}
