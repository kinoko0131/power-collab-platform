/**
 * 设置页视图模型（渲染进程只消费该结构，UI 层不接触密钥）。
 *
 * 约束：
 * - 密钥字段只出现 `maskedApiKey`，不出现原文；
 * - 降级存储（加密文件）必须显示提示；
 * - 错误态必须给出可重试动作，而不是只显示文案。
 *
 * 作者：Sam（@sam）
 */
import { maskSecret } from './mask.js';
import type { PolicyLock } from './policy-engine.js';
import type { ModelSettingsRecord, SecretStorageMode } from './types.js';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export interface ErrorGuidance {
  title: string;
  detail: string;
  /** 用户可执行动作；`null` 表示只能修改配置 */
  retryAction: 'retry' | 'retry_later' | 'edit_settings' | 'relogin' | null;
}

export interface SettingsViewModel {
  endpointId: string;
  label: string;
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowLimit: number;
  maxOutputTokens: number;
  enabled: boolean;
  maskedApiKey: string | null;
  hasApiKey: boolean;
  secretStorageMode: SecretStorageMode;
  storageNotice: string;
  saveState: SaveState;
  error: ErrorGuidance | null;
  /** F-SET-01 锁标识：true 时控件必须置灰、不提供本地覆盖入口（spec/45 §4.2） */
  locked: boolean;
  /** 锁定来源说明（"由组织策略锁定…"）；null 表示未锁定 */
  lockedBy: string | null;
  /** 策略文档已过期但锁仍生效：提示"待后台续期"，不得渲染成"未锁定" */
  policyStale: boolean;
}

export function buildSettingsViewModel(input: {
  record: ModelSettingsRecord;
  apiKey?: string;
  saveState?: SaveState;
  errorCode?: string | null;
  storageNotice?: string;
  /** 该端点对应的企业策略锁（`EnterprisePolicyEngine.lockFor` 的结果） */
  policyLock?: PolicyLock | null;
}): SettingsViewModel {
  const hasApiKey = input.record.keyRef !== undefined;
  const lock = input.policyLock ?? null;
  return {
    endpointId: input.record.endpointId,
    label: input.record.label,
    provider: input.record.provider,
    baseUrl: input.record.baseUrl,
    model: input.record.model,
    contextWindowLimit: input.record.contextWindowLimit,
    maxOutputTokens: input.record.maxOutputTokens,
    enabled: input.record.enabled,
    maskedApiKey: input.apiKey !== undefined ? maskSecret(input.apiKey) : hasApiKey ? '••••' : null,
    hasApiKey,
    secretStorageMode: input.record.secretStorageMode,
    storageNotice:
      input.record.secretStorageMode === 'encrypted-file'
        ? (input.storageNotice ?? '系统钥匙串不可用，密钥已降级为本地加密文件存储。')
        : '',
    saveState: input.saveState ?? 'idle',
    error:
      input.errorCode === undefined || input.errorCode === null
        ? null
        : explainError(input.errorCode),
    locked: lock !== null,
    lockedBy: lock === null ? null : `由组织策略锁定：${lock.label}`,
    policyStale: lock?.stale ?? false,
  };
}

const GUIDANCE: Record<string, ErrorGuidance> = {
  'SETTINGS-BASE-URL-INSECURE': {
    title: '端点地址不安全',
    detail: '请使用 HTTPS；仅本机回环地址（127.0.0.1/localhost）允许 HTTP。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-BASE-URL-CREDENTIAL': {
    title: '端点地址含凭证',
    detail: '请移除 URL 中的用户名/密码，API Key 只通过密钥字段配置。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-ENDPOINT-ID-INVALID': {
    title: '端点标识不合法',
    detail: '端点标识必须是 3-64 位小写字母、数字或 . _ -，不能是 URL。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-API-KEY-INVALID': {
    title: 'API Key 格式不正确',
    detail: '请检查是否包含空格或不可见字符。',
    retryAction: 'edit_settings',
  },
  'SETTINGS-KEYCHAIN-FAILED': {
    title: '无法写入系统钥匙串',
    detail: '已保留原有配置；可重试，或改为加密文件存储后重试保存。',
    retryAction: 'retry',
  },
  'SETTINGS-SECRET-CORRUPTED': {
    title: '本地密钥文件损坏',
    detail: '请重新输入 API Key 保存以恢复。',
    retryAction: 'edit_settings',
  },
  /**
   * 企业策略类错误：`retryAction` 一律为 null。
   * 给用户"重试/改设置"等于暗示本地能改掉锁定项，与判据一的语义相反；
   * 文案只说明来源与出路（找管理员），不提供任何本地动作。
   */
  'SETTINGS-POLICY-LOCKED': {
    title: '由企业策略管理',
    detail: '该项已由组织策略锁定，本地不可修改；如需调整请联系管理员。',
    retryAction: null,
  },
  'SETTINGS-POLICY-CUSTOM-DISABLED': {
    title: '组织策略不允许新增端点',
    detail: '当前组织只允许使用下发的模型端点；如需新增请向管理员申请。',
    retryAction: null,
  },
  'SETTINGS-POLICY-HOST-NOT-ALLOWED': {
    title: '端点地址不在组织白名单内',
    detail: '请填写组织允许的模型端点地址；白名单由管理员下发。',
    retryAction: null,
  },
  'SETTINGS-POLICY-UNCOMPARABLE': {
    title: '组织策略无法判定该项',
    detail: '策略取值与本地配置无法比较严格性，已按拒绝处理；请联系管理员核对策略。',
    retryAction: null,
  },
  'SETTINGS-POLICY-UNSATISFIABLE': {
    title: '组织策略与本地配置冲突',
    detail: '按策略收紧后无法得到自洽的端点配置，已保留原配置；请联系管理员调整上限。',
    retryAction: null,
  },
  'SETTINGS-POLICY-INVALID': {
    title: '组织策略文档不合法',
    detail: '策略整份被拒绝，原策略继续生效；请联系管理员重新下发。',
    retryAction: 'retry_later',
  },
  'SETTINGS-POLICY-SIGNATURE-INVALID': {
    title: '组织策略签名校验失败',
    detail: '策略未生效，原策略继续生效；请勿从非受信来源导入策略。',
    retryAction: 'retry_later',
  },
  'SETTINGS-POLICY-UNSIGNED': {
    title: '组织策略未签名',
    detail: '该策略文档没有签名且装配方未声明可信任来源，已拒绝生效。',
    retryAction: null,
  },
  'SETTINGS-POLICY-UNVERIFIED': {
    title: '无法校验组织策略签名',
    detail: '客户端未配置策略签名校验器，策略不生效；请联系管理员确认内网信任根。',
    retryAction: null,
  },
  'SETTINGS-POLICY-VERSION-REGRESSION': {
    title: '组织策略版本回退',
    detail: '下发的策略签发时间早于当前生效版本，已拒绝降级；原策略继续生效。',
    retryAction: 'retry_later',
  },
  'ASTER-MODEL-AUTH': {
    title: '模型鉴权失败',
    detail: 'API Key 可能已失效或无权限，请在设置页更新后重试。',
    retryAction: 'edit_settings',
  },
  'ASTER-MODEL-RATE-LIMIT': {
    title: '请求过于频繁',
    detail: '已按上游提示等待后自动重试；也可稍后手动重试。',
    retryAction: 'retry_later',
  },
  'ASTER-MODEL-TIMEOUT': {
    title: '模型响应超时',
    detail: '请检查网络或私有端点负载，可重试。',
    retryAction: 'retry',
  },
  'ASTER-MODEL-CONTEXT': {
    title: '上下文超出限制',
    detail: '请缩短对话或下调 context 上限配置。',
    retryAction: 'edit_settings',
  },
};

const FALLBACK: ErrorGuidance = {
  title: '操作失败',
  detail: '请查看诊断信息后重试。',
  retryAction: 'retry',
};

export function explainError(code: string): ErrorGuidance {
  return GUIDANCE[code] ?? FALLBACK;
}
