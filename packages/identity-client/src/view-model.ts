/**
 * 登录页与离线状态的视图模型（spec/27 §7.3、PBC-ACC-01/ACC-04）。
 *
 * 该模块只做“状态 → 文案 + 行动”的纯函数映射，不触碰渲染层，便于表驱动验收：
 * 16 个错误码（AUTH-2001..2012、ORG-3001..3004）必须一一覆盖且各只有 1 个主行动。
 *
 * 作者：Sam（@sam）
 */
import { AUTH_CODES, ORG_CODES } from './errors.js';
import type { SessionState } from './types.js';

export type LoginPhase =
  | 'idle'
  | 'qr_loading'
  | 'waiting_scan'
  | 'scanned'
  | 'confirming'
  | 'exchanging'
  | 'authenticated'
  | 'error';

export type ViewActionId =
  | 'retry'
  | 'refresh_qr'
  | 'use_browser'
  | 'relogin'
  | 'reconnect'
  | 'open_settings'
  | 'contact_admin'
  | 'calibrate_clock'
  | 'wait'
  | 'copy_diagnostics'
  | 'none';

export interface ViewAction {
  id: ViewActionId;
  label: string;
  primary: boolean;
}

export interface ErrorExplanation {
  code: string;
  title: string;
  description: string;
  retryable: boolean;
  actions: ViewAction[];
}

export interface LoginViewInput {
  phase: LoginPhase;
  qr?: { imageDataUri: string; expiresInSec: number; refreshed: boolean };
  profile?: { displayName: string; orgId: string; deptIds: string[] };
  errorCode?: string;
  /** 连续 3 次失败后追加诊断入口（PBC-ACC-01） */
  failureCount?: number;
}

export interface LoginViewModel {
  phase: LoginPhase;
  title: string;
  description: string;
  statusText: string | null;
  qr: { imageDataUri: string; expiresInSec: number; refreshed: boolean } | null;
  actions: ViewAction[];
  error: ErrorExplanation | null;
}

const ACTION_LABELS: Record<ViewActionId, string> = {
  retry: '重试',
  refresh_qr: '刷新二维码',
  use_browser: '使用系统浏览器登录',
  relogin: '重新登录',
  reconnect: '重新连接',
  open_settings: '打开代理设置',
  contact_admin: '联系管理员',
  calibrate_clock: '校准系统时间',
  wait: '稍后自动重试',
  copy_diagnostics: '复制诊断信息',
  none: '',
};

function action(id: ViewActionId, primary: boolean): ViewAction {
  return { id, label: ACTION_LABELS[id], primary };
}

/** 错误码 → 恢复动作的一一映射（16 条，PBC-ACC-04 表驱动断言用） */
export const AUTH_RECOVERY: Readonly<
  Record<string, { title: string; description: string; retryable: boolean; action: ViewActionId }>
> = {
  [AUTH_CODES.PARAMS_INVALID]: {
    title: '登录请求异常',
    description: '登录参数不完整，已为你重建登录流程。',
    retryable: true,
    action: 'retry',
  },
  [AUTH_CODES.UPSTREAM_UNAVAILABLE]: {
    title: '暂时无法连接钉钉',
    description: '身份服务不可达，请稍后重试；多次失败请联系管理员。',
    retryable: true,
    action: 'retry',
  },
  [AUTH_CODES.VALIDATION_FAILED]: {
    title: '登录校验未通过',
    description: '二维码或回调校验失败，请重新扫码。',
    retryable: true,
    action: 'refresh_qr',
  },
  [AUTH_CODES.CODE_CONSUMED]: {
    title: '登录凭证已失效',
    description: '授权码已被使用或过期，请重新扫码。',
    retryable: true,
    action: 'refresh_qr',
  },
  [AUTH_CODES.ACCESS_DENIED]: {
    title: '已取消登录',
    description: '你在钉钉端取消了本次登录，可随时重新发起。',
    retryable: true,
    action: 'retry',
  },
  [AUTH_CODES.ORG_NOT_ALLOWED]: {
    title: '当前账号不可用',
    description: '组织未开通本产品，或账号已离职/禁用，请联系管理员。',
    retryable: false,
    action: 'contact_admin',
  },
  [AUTH_CODES.REFRESH_CONFLICT]: {
    title: '正在恢复会话',
    description: '刷新请求已合并到进行中的请求，请稍候。',
    retryable: true,
    action: 'wait',
  },
  [AUTH_CODES.SESSION_REVOKED]: {
    title: '账号已在别处失效',
    description: '会话已被撤销（可能在别处登录或设备被移除），请重新登录。',
    retryable: true,
    action: 'relogin',
  },
  [AUTH_CODES.RATE_LIMITED]: {
    title: '尝试过于频繁',
    description: '请稍后再试，倒计时结束后可自动重试。',
    retryable: true,
    action: 'wait',
  },
  [AUTH_CODES.DEVICE_LOCKED]: {
    title: '设备已临时锁定',
    description: '本设备登录失败次数过多，请等待锁定结束后再试。',
    retryable: false,
    action: 'wait',
  },
  [AUTH_CODES.CLOCK_SKEW]: {
    title: '设备时间不准确',
    description: '系统时间与服务器偏差过大，请校准时间后重试。',
    retryable: true,
    action: 'calibrate_clock',
  },
  [AUTH_CODES.GATEWAY_MAINTENANCE]: {
    title: '身份服务维护中',
    description: '身份网关正在维护，请稍后重试。',
    retryable: true,
    action: 'retry',
  },
  [ORG_CODES.SYNC_FAILED]: {
    title: '组织信息同步失败',
    description: '通讯录拉取失败，当前使用上次快照，可重试同步。',
    retryable: true,
    action: 'retry',
  },
  [ORG_CODES.CURSOR_INVALID]: {
    title: '同步游标失效',
    description: '增量游标已失效，将自动转为全量同步。',
    retryable: true,
    action: 'retry',
  },
  [ORG_CODES.ORG_DATA_INVALID]: {
    title: '组织数据异常',
    description: '部门层级或人员数据异常，请联系管理员。',
    retryable: false,
    action: 'contact_admin',
  },
  [ORG_CODES.DIRECTORY_FORBIDDEN]: {
    title: '同步权限不足',
    description: '应用缺少通讯录读取权限，请联系管理员开通。',
    retryable: false,
    action: 'contact_admin',
  },
};

export function explainAuthError(code: string, failureCount = 0): ErrorExplanation {
  const entry = AUTH_RECOVERY[code];
  if (entry === undefined) {
    return {
      code,
      title: '登录失败',
      description: '发生了未识别的错误，请重试或复制诊断信息。',
      retryable: true,
      actions: [
        action('retry', true),
        action('copy_diagnostics', false),
        action('open_settings', false),
      ],
    };
  }
  const actions = [action(entry.action, true)];
  if (!entry.retryable) actions.push(action('open_settings', false));
  if (failureCount >= 3) actions.push(action('copy_diagnostics', false));
  return {
    code,
    title: entry.title,
    description: entry.description,
    retryable: entry.retryable,
    actions,
  };
}

const PHASE_COPY: Record<LoginPhase, { title: string; description: string }> = {
  idle: { title: '使用钉钉登录', description: '点击开始，使用钉钉扫描二维码登录。' },
  qr_loading: { title: '正在生成二维码', description: '请稍候，二维码生成后会自动展示。' },
  waiting_scan: { title: '等待扫码', description: '请使用钉钉扫描二维码。' },
  scanned: { title: '已扫描', description: '请在钉钉中确认登录。' },
  confirming: { title: '正在确认', description: '正在等待钉钉返回确认结果。' },
  exchanging: { title: '正在登录', description: '正在换取访问令牌，请稍候。' },
  authenticated: { title: '登录成功', description: '正在加载工作台。' },
  error: { title: '登录失败', description: '请按提示处理后再试。' },
};

export function buildLoginViewModel(input: LoginViewInput): LoginViewModel {
  const copy = PHASE_COPY[input.phase];
  const error =
    input.phase === 'error'
      ? explainAuthError(input.errorCode ?? 'UNKNOWN', input.failureCount ?? 0)
      : null;
  const qr = input.qr ?? null;
  const statusText =
    qr !== null ? `二维码有效期 ${qr.expiresInSec}s${qr.refreshed ? '（已自动刷新）' : ''}` : null;

  let actions: ViewAction[];
  switch (input.phase) {
    case 'idle':
      actions = [action('retry', true), action('use_browser', false)];
      break;
    case 'qr_loading':
      actions = [];
      break;
    case 'waiting_scan':
    case 'scanned':
    case 'confirming':
      actions = [action('refresh_qr', false), action('use_browser', false)];
      break;
    case 'exchanging':
    case 'authenticated':
      actions = [];
      break;
    case 'error':
      actions = error?.actions ?? [];
      break;
  }

  return {
    phase: input.phase,
    title: copy.title,
    description: error?.description ?? copy.description,
    statusText,
    qr,
    actions,
    error,
  };
}

export interface SessionBanner {
  state: SessionState;
  text: string;
  actions: ViewAction[];
  /** OFFLINE_LOCKED 时整页只读遮罩（spec/27 §7.3） */
  readOnlyOverlay: boolean;
}

export function describeSession(state: SessionState, graceRemainingMs: number): SessionBanner {
  switch (state) {
    case 'ONLINE':
      return { state, text: '已连接企业身份服务', actions: [], readOnlyOverlay: false };
    case 'OFFLINE_GRACE': {
      const hours = Math.ceil(graceRemainingMs / 3_600_000);
      return {
        state,
        text: `离线模式（剩余 ${hours} 小时），仅本地能力可用`,
        actions: [action('reconnect', true), action('copy_diagnostics', false)],
        readOnlyOverlay: false,
      };
    }
    case 'OFFLINE_LOCKED':
      return {
        state,
        text: '离线宽限期已结束，需要连接内网以继续（当前为只读）',
        actions: [action('reconnect', true), action('open_settings', false)],
        readOnlyOverlay: true,
      };
    case 'SIGNED_OUT':
      return {
        state,
        text: '已退出登录，工作区保持只读',
        actions: [action('relogin', true)],
        readOnlyOverlay: true,
      };
  }
}
