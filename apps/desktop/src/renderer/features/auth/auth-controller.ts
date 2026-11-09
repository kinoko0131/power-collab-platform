/**
 * 登录控制器：恢复 → 未登录 → 授权等待 → 离线/错误。
 *
 * 所有结论都来自桥返回的 IpcResult 与错误码；控制器不读 localStorage、
 * 不根据版本或时间推断会话是否有效。
 *
 * 启动恢复优先读 `auth.startupState`（宿主只读结论），缺失时才退回 `me()`；
 * 不使用 `me()` 的 AUTH-2002 反推离线——离线只由宿主明确报告。
 *
 * 取消期间用 generation 作废迟到的登录结果，并用本地取消标记区分
 * 「用户自己取消」（host 以 AUTH-2005 收尾）与「授权被拒绝」。
 *
 * 作者：Sam（@sam）
 */
import type { AuthMeResult, IpcResult } from '@aster/contracts';
import type { AuthBridge, AuthStartupState } from './auth-bridge.js';
import { deriveAuthView, type AuthState, type AuthView } from './auth-model.js';

export interface AuthControllerOptions {
  readonly bridge: AuthBridge | null;
  readonly onChange: (view: AuthView) => void;
  readonly onReady: (session: AuthMeResult['session']) => void;
}

export class AuthController {
  private state: AuthState = {
    phase: 'restoring',
    code: null,
    cancelAvailable: false,
    degraded: false,
  };
  /** 每次新动作递增；迟到的旧结果直接丢弃 */
  private generation = 0;
  private handedOff = false;
  /** 用户点了「取消」后置位；仅用于把 AUTH-2005 归因为「自己取消」 */
  private cancelRequested = false;

  constructor(private readonly options: AuthControllerOptions) {}

  getState(): AuthState {
    return this.state;
  }

  /** 启动恢复：先渲染 restoring，startupState/me 返回后才允许出现登录页 */
  async start(): Promise<void> {
    if (this.handedOff) return;
    const bridge = this.options.bridge;
    const generation = ++this.generation;
    this.setState({ phase: 'restoring', degraded: bridge === null });

    if (bridge === null) {
      // 通道未装配：降级为未登录页，不伪造恢复成功
      this.setState({ phase: 'unauthenticated', degraded: true });
      return;
    }

    try {
      if (typeof bridge.startupState === 'function') {
        const snapshot = await bridge.startupState();
        if (generation !== this.generation) return;
        if (snapshot.ok) {
          this.applyStartupState(snapshot.value.state);
          return;
        }
        // 通道调用失败：退回 me() 兜底；不据此推断离线
      }

      const me = await bridge.me();
      if (generation !== this.generation) return;
      if (!me.ok) {
        this.afterRestoreFailure(me.error.code);
        return;
      }
      if (me.value.authenticated) this.handoff(me.value.session);
      else this.setState({ phase: 'unauthenticated' });
    } catch {
      if (generation !== this.generation) return;
      this.setState({ phase: 'unauthenticated', degraded: true });
    }
  }

  /** 发起钉钉登录；等待期显示「请在浏览器完成授权」 */
  async login(): Promise<void> {
    if (this.handedOff || this.state.phase === 'authorizing') return;
    const bridge = this.options.bridge;
    const generation = ++this.generation;
    // 新一轮发起：清除上一次取消留下的标记
    this.cancelRequested = false;
    this.setState({
      phase: 'authorizing',
      cancelAvailable: loginCancelOf(bridge) !== null,
      degraded: bridge === null,
    });

    if (bridge === null) {
      this.setState({ phase: 'error', code: 'ASTER-IPC-UNIMPLEMENTED', degraded: true });
      return;
    }

    try {
      const result = await bridge.login();
      if (this.cancelRequested && !result.ok && result.error.code === 'AUTH-2005') {
        // 用户自己取消时宿主以 AUTH-2005 收尾：按取消处理，不渲染「授权被拒绝」
        this.setState({ phase: 'unauthenticated' });
        return;
      }
      if (generation !== this.generation) return;
      if (result.ok) this.handoff(result.value.session);
      else this.setState({ phase: 'error', code: result.error.code });
    } catch {
      if (this.cancelRequested) {
        this.setState({ phase: 'unauthenticated' });
        return;
      }
      if (generation !== this.generation) return;
      this.setState({ phase: 'error', code: 'ASTER-INTERNAL' });
    }
  }

  /** 取消等待中的登录；通道缺失时返回 false，由视图保持按钮禁用 */
  async cancel(): Promise<boolean> {
    const cancel = loginCancelOf(this.options.bridge);
    if (cancel === null) return false;
    this.cancelRequested = true;
    const generation = ++this.generation;
    try {
      const result = await cancel();
      if (generation !== this.generation) return true;
      if (!result.ok) {
        this.setState({ phase: 'error', code: result.error.code });
        return false;
      }
      this.setState({ phase: 'unauthenticated' });
      return true;
    } catch {
      if (generation !== this.generation) return true;
      // 取消调用失败也回到未登录：登录结果已被 generation 作废
      this.setState({ phase: 'unauthenticated' });
      return true;
    }
  }

  /** 错误/离线出口：重新走一次恢复流程 */
  async retry(): Promise<void> {
    await this.start();
  }

  /** 错误出口：重新发起登录 */
  async relogin(): Promise<void> {
    await this.login();
  }

  /** `auth.startupState` 五态映射；offline 与 unauthenticated 严格区分 */
  private applyStartupState(state: AuthStartupState): void {
    switch (state) {
      case 'ready':
        // 宿主结论：会话已就绪，直接交接工作台（该态不带 session）
        this.handoff(null);
        return;
      case 'offline':
        // 凭证保留、网关暂不可达：只给「重试」，不提示重新扫码
        this.setState({ phase: 'offline' });
        return;
      case 'restoring':
        this.setState({ phase: 'restoring' });
        return;
      case 'idle':
      case 'unauthenticated':
        this.setState({ phase: 'unauthenticated' });
        return;
    }
  }

  /** `me()` 兜底失败：只有「通道未实现」降级为未登录，其余按码进入错误态 */
  private afterRestoreFailure(code: string): void {
    this.setState({
      phase: code === 'ASTER-IPC-UNIMPLEMENTED' ? 'unauthenticated' : 'error',
      code,
      degraded: code === 'ASTER-IPC-UNIMPLEMENTED',
    });
  }

  private handoff(session: AuthMeResult['session']): void {
    if (this.handedOff) return;
    this.handedOff = true;
    this.setState({ phase: 'ready' });
    this.options.onReady(session);
  }

  private setState(next: {
    phase: AuthState['phase'];
    code?: string | null;
    cancelAvailable?: boolean;
    degraded?: boolean;
  }): void {
    this.state = {
      phase: next.phase,
      code: next.code ?? null,
      cancelAvailable: next.cancelAvailable ?? false,
      degraded: next.degraded ?? false,
    };
    this.options.onChange(deriveAuthView(this.state));
  }
}

type CancelLogin = () => Promise<IpcResult<{ ok: true }>>;

/** 取 `auth.login.cancel`；桥缺失或宿主未提供时返回 null */
function loginCancelOf(bridge: AuthBridge | null): CancelLogin | null {
  if (bridge === null) return null;
  const cancel = bridge.login.cancel;
  return typeof cancel === 'function' ? cancel.bind(bridge.login) : null;
}
