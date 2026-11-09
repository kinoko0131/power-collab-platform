/**
 * 登录界面状态模型：只把主进程返回的会话与错误码映射为可渲染文案和动作。
 *
 * 纪律：不在渲染层判断「是否需要重新扫码」，也不推断凭证是否保留；
 * 五态与出口全部由主进程状态/错误码决定（见 reports/K2-ui/login-flow.md）。
 * 离线态只来自 `auth.startupState` 的 offline，不再用 AUTH-2002 反推。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../workbench/i18n.js';

/** 登录页五态：restoring 只在启动恢复期出现，ready 是交接给工作台前的瞬时态 */
export type AuthPhase =
  | 'restoring'
  | 'ready'
  | 'unauthenticated'
  | 'authorizing'
  | 'offline'
  | 'error';

/** 用户可触发的出口；动作只描述界面行为，不携带任何判定逻辑 */
export type AuthActionKind = 'login' | 'relogin' | 'retry' | 'cancel';

export interface AuthAction {
  readonly label: string;
  readonly kind: AuthActionKind;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  /** 补充说明以 tooltip 形式出现，不占正文行 */
  readonly tooltip: string | null;
}

export interface AuthView {
  readonly phase: AuthPhase;
  readonly title: string;
  readonly body: string;
  readonly hint: string | null;
  readonly primary: AuthAction | null;
  readonly secondary: AuthAction | null;
  readonly tone: 'brand' | 'warning' | 'danger';
  /** 仅恢复与授权等待期为 true：显示环状进度，不出现按钮抖动 */
  readonly busy: boolean;
}

export interface AuthState {
  readonly phase: AuthPhase;
  /** 主进程错误码；无错误时为 null */
  readonly code: string | null;
  /** 宿主是否提供取消通道（决定「取消」可用性，不由界面臆测） */
  readonly cancelAvailable: boolean;
  /** 通道缺失时降级展示；不伪造「已登录/离线」等状态 */
  readonly degraded: boolean;
}

/** 按码渲染：只有登记过的码才进入专属文案，其余统一回退 */
interface ErrorCopy {
  readonly title: string;
  readonly body: string;
}

const ERROR_COPY: Record<string, ErrorCopy> = {
  // 未登录：通常由 me() 的 authenticated=false 表达，此文案用于登录调用直接返回该码时
  'AUTH-2003': { title: 'auth.error.AUTH-2003.title', body: 'auth.error.AUTH-2003.body' },
  'AUTH-2004': { title: 'auth.error.AUTH-2004.title', body: 'auth.error.AUTH-2004.body' },
  // 安全事件：措辞必须与普通过期区分，提示联系管理员
  'AUTH-2008': { title: 'auth.error.AUTH-2008.title', body: 'auth.error.AUTH-2008.body' },
  // 网关不可达：只提示稍后重试，不要求重新扫码
  'AUTH-2002': { title: 'auth.error.AUTH-2002.title', body: 'auth.error.AUTH-2002.body' },
  'AUTH-2005': { title: 'auth.error.AUTH-2005.title', body: 'auth.error.AUTH-2005.body' },
  // 仅开发态出现：文案不暴露回调地址、端口等内部细节
  'AUTH-2013': { title: 'auth.error.AUTH-2013.title', body: 'auth.error.AUTH-2013.body' },
};

const GENERIC_ERROR: ErrorCopy = {
  title: 'auth.error.generic.title',
  body: 'auth.error.generic.body',
};

/** 错误态出口：可重试的网络/配置类走 retry；身份类错误必须重新登录 */
export function actionForError(code: string | null): AuthActionKind {
  if (
    code === 'AUTH-2003' ||
    code === 'AUTH-2004' ||
    code === 'AUTH-2005' ||
    code === 'AUTH-2008'
  ) {
    return 'relogin';
  }
  return 'retry';
}

export function errorCopyOf(code: string | null): ErrorCopy {
  if (code === null) return GENERIC_ERROR;
  return ERROR_COPY[code] ?? GENERIC_ERROR;
}

function primary(
  kind: AuthActionKind,
  label: string,
  options: { disabled?: boolean; reason?: string | null; tooltip?: string | null } = {},
): AuthAction {
  return {
    kind,
    label,
    disabled: options.disabled ?? false,
    disabledReason: options.reason ?? null,
    tooltip: options.tooltip ?? null,
  };
}

/**
 * 状态 → 视图。所有文案键集中在此，视图组件只做 DOM 渲染，
 * 便于测试逐条断言「码 → 文案」而不触碰实现细节。
 */
export function deriveAuthView(state: AuthState): AuthView {
  const degradedHint = state.degraded ? t('auth.degraded.hint') : null;

  switch (state.phase) {
    case 'restoring':
      return {
        phase: 'restoring',
        title: t('auth.restoring.title'),
        body: t('auth.restoring.body'),
        hint: degradedHint,
        primary: null,
        secondary: null,
        tone: 'brand',
        busy: true,
      };

    case 'ready':
      // 过渡态：不渲染任何内容，由启动流程直接切换到工作台
      return {
        phase: 'ready',
        title: '',
        body: '',
        hint: null,
        primary: null,
        secondary: null,
        tone: 'brand',
        busy: false,
      };

    case 'unauthenticated':
      return {
        phase: 'unauthenticated',
        title: t('auth.unauth.title'),
        body: t('auth.unauth.body'),
        // L-03：登录方式说明改为按钮 tooltip，正文只留降级提示
        hint: degradedHint,
        primary: primary('login', t('auth.login'), { tooltip: t('auth.login.hint') }),
        secondary: null,
        tone: 'brand',
        busy: false,
      };

    case 'authorizing':
      return {
        phase: 'authorizing',
        title: t('auth.authorizing.title'),
        body: t('auth.authorizing.body'),
        // L-06：等待期提示挂在「取消」按钮上
        hint: degradedHint,
        primary: null,
        secondary: primary('cancel', t('auth.cancel'), {
          disabled: !state.cancelAvailable,
          reason: state.cancelAvailable ? null : t('auth.cancel.unavailable'),
          tooltip: state.cancelAvailable ? t('auth.authorizing.hint') : null,
        }),
        tone: 'brand',
        busy: true,
      };

    case 'offline':
      return {
        phase: 'offline',
        title: t('auth.offline.title'),
        body: t('auth.offline.body'),
        hint: degradedHint,
        primary: primary('retry', t('auth.retry')),
        secondary: null,
        tone: 'warning',
        busy: false,
      };

    case 'error': {
      const copy = errorCopyOf(state.code);
      const kind = actionForError(state.code);
      return {
        phase: 'error',
        title: t(copy.title),
        body: t(copy.body),
        hint: degradedHint,
        primary: primary(kind, kind === 'relogin' ? t('auth.relogin') : t('auth.retry')),
        secondary: null,
        tone: 'danger',
        busy: false,
      };
    }
  }
}
