/**
 * 认证桥探测：只读 `window.aster.v1.auth`，不直连任何 URL、不读取本地凭证。
 *
 * 契约已就绪（40 通道版本）：
 * - `auth.login.cancel` 以 `.cancel()` 挂在 `auth.login` 上，不是顶层方法；
 * - `auth.startupState()` 只返回 `{ state }`，纯内存读取、不触发网络。
 *
 * 两条通道在旧版主进程上可能缺失，因此全部声明为可选：
 * 存在即用，缺失时界面走既有降级路径（取消禁用、按 me 恢复）。
 *
 * 作者：Sam（@sam）
 */
import type { AuthLoginResult, AuthMeResult, IpcResult } from '@aster/contracts';

/** 启动恢复结论；与 `AuthStartupStateSchema` 一一对应 */
export type AuthStartupState = 'idle' | 'restoring' | 'ready' | 'unauthenticated' | 'offline';

/** `auth.login` 是可调用方法，取消能力挂在其上（宿主未提供时缺失） */
export interface AuthLoginMethod {
  (): Promise<IpcResult<AuthLoginResult>>;
  cancel?(): Promise<IpcResult<{ ok: true }>>;
}

export interface AuthBridge {
  login: AuthLoginMethod;
  logout(): Promise<IpcResult<{ ok: true }>>;
  me(): Promise<IpcResult<AuthMeResult>>;
  /** 只读恢复结论；缺失时退回 me() */
  startupState?(): Promise<IpcResult<{ state: AuthStartupState }>>;
}

export function readAuthBridge(): AuthBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: { auth?: AuthBridge } } }).aster;
  return api?.v1?.auth ?? null;
}
