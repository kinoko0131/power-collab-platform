/**
 * 真实 updater 桥探测与调用封装。
 *
 * 只使用 preload 已暴露的 `window.aster.v1.update` 四个通道：
 * check / status / download / install。
 * 更新推送事件（update.available/progress/...）尚未经 preload 转发，
 * 因此本轮用 `status` 轮询驱动界面，不直连任何 URL。
 *
 * 作者：Sam（@sam）
 */
import type { IpcResult, UpdateStatus } from '@aster/contracts';

export interface UpdateInstallResultLike {
  readonly status: UpdateStatus;
}

export interface UpdateBridge {
  status(): Promise<IpcResult<UpdateStatus>>;
  check?(input?: { readonly manual?: boolean }): Promise<IpcResult<UpdateStatus>>;
  download?(): Promise<IpcResult<{ readonly status: UpdateStatus }>>;
  install?(input?: { readonly confirmQuit?: boolean }): Promise<IpcResult<UpdateInstallResultLike>>;
  /** 契约尚未提供取消通道；宿主若补齐，这里按同名可选方法接入 */
  cancel?(): Promise<IpcResult<UpdateStatus>>;
}

interface AsterGlobal {
  readonly aster?: {
    readonly v1?: {
      readonly update?: UpdateBridge;
    };
  };
}

/** 探测 preload 暴露的真实 updater；缺失时返回 null，界面保持静默 */
export function readUpdateBridge(): UpdateBridge | null {
  const root = globalThis as unknown as AsterGlobal;
  return root.aster?.v1?.update ?? null;
}
