/**
 * 市场界面状态模型：只描述界面需要什么，不改写宿主返回。
 *
 * 错误一律保留契约码与宿主可读原因，界面不再自造文案；
 * 许可标记直接取网关下发的 `requiredLicense`（如 `license.pro`）。
 *
 * 作者：Sam（@sam）
 */
import type { z } from 'zod';
import type {
  MarketCommandSchema,
  MarketDetailSchema,
  MarketItemSchema,
  marketInvoke,
} from '@aster/contracts';

export type MarketItem = z.infer<typeof MarketItemSchema>;
export type MarketCommand = z.infer<typeof MarketCommandSchema>;
export type MarketInvokeOutput = z.infer<typeof marketInvoke.response>;
/** 详情抽屉数据：已安装条目来自本地已验签清单，未安装条目只含网关字段 */
export type MarketDetail = z.infer<typeof MarketDetailSchema>;

/**
 * 通道能力探测结果：旧版主进程可能只有 list/install/invoke。
 * 视图据此决定是否渲染详情/卸载/更新/启停按钮（无通道就不出按钮）。
 */
export interface MarketCapabilities {
  readonly detail: boolean;
  readonly uninstall: boolean;
  readonly update: boolean;
  readonly setEnabled: boolean;
}

export interface MarketFailure {
  readonly code: string;
  readonly message: string;
}

export type MarketPhase = 'loading' | 'ready' | 'error';

/** 最近一次调用的结果：与插件、命令绑定，切换后不残留 */
export interface MarketRun {
  readonly packageId: string;
  readonly commandId: string;
  readonly output: MarketInvokeOutput;
}

export interface MarketState {
  readonly phase: MarketPhase;
  readonly channelAvailable: boolean;
  readonly capabilities: MarketCapabilities;
  readonly items: readonly MarketItem[];
  readonly error: MarketFailure | null;
  readonly selectedId: string | null;
  readonly installingId: string | null;
  /** 按 packageId 记录安装失败，重试成功即清除 */
  readonly installErrors: Readonly<Record<string, MarketFailure>>;
  readonly invoking: boolean;
  readonly invokeError: MarketFailure | null;
  readonly run: MarketRun | null;
  /** 详情抽屉：数据只来自 market.detail，不用列表字段拼装 */
  readonly detail: MarketDetail | null;
  readonly detailLoading: boolean;
  readonly detailError: MarketFailure | null;
  /** 卸载/更新/启停进行中；同一时刻只允许一个管理动作 */
  readonly busy: MarketBusy | null;
  /** 二次确认：卸载必须先进入该态，再点确认 */
  readonly confirmUninstallId: string | null;
  readonly actionError: MarketFailure | null;
}

export type MarketBusy = {
  readonly action: 'uninstall' | 'update' | 'toggle';
  readonly packageId: string;
};

export function createInitialMarketState(
  channelAvailable: boolean,
  capabilities: MarketCapabilities,
): MarketState {
  return {
    phase: 'loading',
    channelAvailable,
    capabilities,
    items: [],
    error: null,
    selectedId: null,
    installingId: null,
    installErrors: {},
    invoking: false,
    invokeError: null,
    run: null,
    detail: null,
    detailLoading: false,
    detailError: null,
    busy: null,
    confirmUninstallId: null,
    actionError: null,
  };
}

/** 契约错误码兜底原因：宿主未带 message 时仍给用户一句可读原因 */
const FALLBACK_REASONS: Readonly<Record<string, string>> = {
  'ASTER-MKT-NOT-ENTITLED': '当前组织没有该插件的许可',
  'ASTER-MKT-UNSIGNED-REJECTED': '插件包缺少签名文件',
  'ASTER-MKT-INTEGRITY-MISMATCH': '插件包内容与签名不一致',
  'ASTER-MKT-KEY-UNKNOWN': '签名密钥不在信任环内',
  'ASTER-MKT-INSTALL-FAILED': '插件安装失败',
  'ASTER-MKT-HOST-START-REJECTED': '插件入口或命令不可用',
  'ASTER-MKT-FILE-NOT-GRANTED': '文件不在本次调用的授权范围内',
  'ASTER-MKT-FILE-REJECTED': '文件超出读取限制或不是常规文件',
  'ASTER-MKT-PLUGIN-ERROR': '插件执行失败',
  'ASTER-IPC-DENIED': '当前状态下不允许执行该操作',
  'ASTER-IPC-UNIMPLEMENTED': '宿主未提供该通道',
  'AUTH-2006': '登录凭证已失效，请重新登录',
  'AUTH-2002': '身份网关不可达，请稍后重试',
  'ASTER-TIMEOUT': '操作超时',
  'ASTER-INTERNAL': '宿主处理失败',
};

export function failureOf(error: unknown): MarketFailure {
  const record = error as { code?: unknown; message?: unknown } | null;
  const code = typeof record?.code === 'string' ? record.code : 'ASTER-INTERNAL';
  const rawMessage = typeof record?.message === 'string' ? record.message : '';
  return {
    code,
    message: rawMessage.length > 0 ? rawMessage : (FALLBACK_REASONS[code] ?? '未知错误'),
  };
}

/** 失败只用一个文本通道：契约码 + 一句话原因 */
export function failureText(failure: MarketFailure): string {
  return `${failure.code} · ${failure.message}`;
}

/** `license.pro` → `专业版`、`license.docs` → `需安装 Docs`；公开条目返回 null，不显示标记 */
export function licenseLabel(requiredLicense: string | null | undefined): string | null {
  if (requiredLicense === null || requiredLicense === undefined || requiredLicense === '') {
    return null;
  }
  const key = requiredLicense.startsWith('license.')
    ? requiredLicense.slice('license.'.length)
    : requiredLicense;
  if (key === 'pro') return '专业版';
  if (key === 'docs') return '需安装 Docs';
  return `需安装 ${key}`;
}

export function selectedItem(state: MarketState): MarketItem | null {
  if (state.selectedId === null) return null;
  return state.items.find((item) => item.packageId === state.selectedId) ?? null;
}

/** 安装成功后只更新本地条目，不重新拉列表；命令由下一次 list 回填 */
export function markInstalled(state: MarketState, packageId: string, version: string): MarketState {
  return {
    ...state,
    installingId: null,
    items: state.items.map((item) =>
      item.packageId === packageId ? { ...item, installed: true, installedVersion: version } : item,
    ),
  };
}

/**
 * 版本比较只用于"是否显示更新按钮"：按数字段比较，段数不同按缺失段补 0。
 * 非数字段退化为字符串比较；无法判定时一律返回 false（宁可不显示也不误报）。
 */
export function isNewerVersion(candidate: string, installed: string): boolean {
  const left = candidate.split('.');
  const right = installed.split('.');
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? '0';
    const b = right[index] ?? '0';
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      if (na !== nb) return na > nb;
      continue;
    }
    if (a !== b) return a > b;
  }
  return false;
}

/** 有新版才显示更新按钮：以列表里的市场版本与已安装版本为准 */
export function hasUpdate(item: MarketItem): boolean {
  return (
    item.installed &&
    item.installedVersion !== null &&
    isNewerVersion(item.version, item.installedVersion)
  );
}
