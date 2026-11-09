/**
 * 错误码唯一登记处（spec/11 §4）。
 * 新增错误码必须同时给出中文原因、可重试性、恢复动作与是否上报，
 * 防止出现“未知错误”这类无法执行的唯一文案。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

export const RECOVER_ACTIONS = [
  'retry',
  'retry_step',
  'switch_model',
  'open_settings',
  'reconfigure_key',
  'reduce_scope',
  'manual_takeover',
  'rollback',
  'copy_diagnostics',
  'contact_admin',
] as const;

export const RecoverActionSchema = z.enum(RECOVER_ACTIONS);
export type RecoverAction = (typeof RECOVER_ACTIONS)[number];

/**
 * 错误码闭集按域分组登记，禁止把不同模块的码堆成一份平铺清单。
 * 分组与所有者：
 * - CORE/IPC/AGENT：M0 契约基线
 * - TASK/TOOL/SEARCH/TERM/CKPT：M2 契约申请（CR-01，37 项）
 * - WORKSPACE/FS：M1 契约申请
 * - MODEL：M3 model-provider 归一化错误表（逐个对齐实现常量名）+ M2 的 TOKEN-DRIFT
 *   + spec/30 §2.4 的 5 个 `ASTER-DEP-*` 依赖统一码
 * - SETTINGS：M3 settings 归一化裁决（见分组注释）
 * - AUTH/ORG：K3 钉钉登录与组织同步（`AUTH-2001…2012` / `ORG-3001…3004`，16 项）
 */
const CORE_ERROR_CODES = [
  'ASTER-INTERNAL',
  'ASTER-TIMEOUT',
  'ASTER-CANCELLED',
  /** spec/12 §6.3：事件未通过契约校验时由主进程丢弃并记此码 */
  'ASTER-INTERNAL-EVENT-SCHEMA',
] as const;

const IPC_ERROR_CODES = [
  'ASTER-IPC-INVALID-ARGS',
  'ASTER-IPC-UNKNOWN-CHANNEL',
  'ASTER-IPC-DENIED',
  'ASTER-IPC-UNIMPLEMENTED',
  /** 桌面端未配置 ASTER_ADMIN_BASE_URL，账户只读数据不可用 */
  'ASTER-ACCOUNT-UNCONFIGURED',
  /** 后台 `/me` 返回 5xx：上游服务暂不可用，与“未配置”必须是两个可区分的码 */
  'ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE',
] as const;

const AGENT_ERROR_CODES = ['ASTER-AGENT-UNAVAILABLE', 'ASTER-AGENT-SEQ-INVALID'] as const;

/** K1 会话通道：真实存储由 K3 服务层注入，未装配时必须返回可区分的不可用码 */
const SESSION_ERROR_CODES = ['ASTER-SESSION-NOT-FOUND', 'ASTER-SESSION-UNAVAILABLE'] as const;

/** 任务状态机、配额、计划、取消与待办（M2） */
const TASK_ERROR_CODES = [
  'ASTER-TASK-STATE-INVALID',
  'ASTER-TASK-QUOTA-EXCEEDED',
  'ASTER-PLAN-INVALID',
  'ASTER-PLAN-STEP-NOT-FOUND',
  'ASTER-USER-CANCELLED',
  'ASTER-TODO-LIMIT',
  'ASTER-TODO-VERSION-CONFLICT',
] as const;

/** 工具执行、审批与追问（M2） */
const TOOL_ERROR_CODES = [
  'ASTER-NOT-EXECUTED',
  'ASTER-POLICY-DENIED',
  'ASTER-APPROVAL-REQUIRED',
  'ASTER-APPROVAL-INVALID',
  'ASTER-APPROVAL-EXPIRED',
  'ASTER-APPROVAL-REPLAY',
  'ASTER-ASK-EXPIRED',
  // v1 安全审查：描述符声明层自洽门禁（AGENTS §7 红线 3 / §8 自检清单）
  'ASTER-TOOL-DESC-APPROVAL-INCOHERENT',
  'ASTER-TOOL-DESC-EGRESS-OPTOUT',
] as const;

/** 工作区生命周期（M1） */
const WORKSPACE_ERROR_CODES = [
  'ASTER-WORKSPACE-UNTRUSTED',
  'ASTER-WORKSPACE-EXISTS',
  'ASTER-WORKSPACE-STORE-CORRUPT',
  // K1：原生目录选择器由主进程外壳注入，测试/无窗口环境未注入时使用
  'ASTER-WORKSPACE-PICKER-UNAVAILABLE',
] as const;

/**
 * 文件系统（M1 实现 + M2 工具侧）。
 * 命名分歧：M1 实现用 `ASTER-FS-NOT-DIRECTORY`，M2 工具侧用 `ASTER-FS-NOT-A-DIRECTORY`。
 * 保留码为 `ASTER-FS-NOT-A-DIRECTORY`（与 spec/13 §fs.list_dir 的 `NOT-A-DIRECTORY` 一致），
 * 旧码 `ASTER-FS-NOT-DIRECTORY` 仅在过渡期登记，弃用计划见 `DEPRECATED_ERROR_CODES`。
 */
const FS_ERROR_CODES = [
  'ASTER-FS-NOT-FOUND',
  'ASTER-FS-PERMISSION',
  'ASTER-FS-NOT-DIRECTORY',
  'ASTER-FS-NOT-A-DIRECTORY',
  'ASTER-FS-OUTSIDE-WORKSPACE',
  'ASTER-FS-READ-ONLY',
  'ASTER-FS-TOO-LARGE',
  'ASTER-FS-BINARY',
  'ASTER-FS-ENCODING',
  'ASTER-FS-CHANGED',
  'ASTER-FS-DISK-FULL',
  'ASTER-FS-INVALID-ARGS',
  'ASTER-FS-INTERNAL',
  'ASTER-FS-IS-DIRECTORY',
  'ASTER-FS-PATCH-CONFLICT',
] as const;

const SEARCH_ERROR_CODES = ['ASTER-SEARCH-REGEX-INVALID'] as const;

/** 终端与 UI 联动（M2） */
const TERM_ERROR_CODES = [
  'ASTER-TERM-BLOCKED',
  'ASTER-TERM-ENV-NOT-ALLOWED',
  'ASTER-TERM-SPAWN-FAILED',
  'ASTER-TERM-TIMEOUT',
  'ASTER-TERM-OUTPUT-LIMIT',
  'ASTER-UI-NO-ACTIVE-WINDOW',
] as const;

const CKPT_ERROR_CODES = [
  'ASTER-CKPT-NOT-FOUND',
  'ASTER-CKPT-CONFLICT',
  'ASTER-CKPT-CORRUPT',
  'ASTER-CKPT-ROLLBACK-FAILED',
] as const;

/** 模型网关（M3 model-provider 的归一化错误表，逐个对齐实现常量名） */
const MODEL_ERROR_CODES = [
  'ASTER-MODEL-BAD-REQUEST',
  'ASTER-MODEL-AUTH',
  'ASTER-MODEL-QUOTA',
  'ASTER-MODEL-RATE-LIMIT',
  'ASTER-MODEL-CONTEXT',
  'ASTER-MODEL-SERVER',
  'ASTER-MODEL-NETWORK',
  'ASTER-MODEL-TIMEOUT',
  'ASTER-MODEL-STREAM-STALLED',
  'ASTER-MODEL-CONTENT-FILTER',
  'ASTER-MODEL-CANCELLED',
  'ASTER-MODEL-TOOL-ARGS-INVALID',
  'ASTER-MODEL-STREAM-MALFORMED',
  'ASTER-MODEL-UNKNOWN',
  'ASTER-MODEL-EGRESS-DENIED',
  'ASTER-MODEL-ENDPOINT-UNKNOWN',
  'ASTER-MODEL-CASSETTE-MISS',
  'ASTER-MODEL-TOKEN-DRIFT',
  // K1：M3 未合入前的宿主级不可用码，禁止用 UNIMPLEMENTED 伪装
  'ASTER-MODEL-UNAVAILABLE',
  // M1：生产 profile 缺少私有端点时必须拒绝（fail-closed，不回落云端）
  'ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED',
  'ASTER-DEP-CREDENTIAL-MISSING',
  // spec/30 §2.4 统一错误码表：5 个 ASTER-DEP-* 必须集中登记，禁止各模块自造
  'ASTER-DEP-CONTRACT-MISMATCH',
  'ASTER-DEP-MODE-ILLEGAL',
  'ASTER-DEP-PROFILE-NOT-FOUND',
  'ASTER-DEP-ZEROCHANGE-VIOLATION',
] as const;

/**
 * 设置与密钥（M3 settings）。
 * M3 实现内抛出的细码是 `SETTINGS-<FIELD>-<REASON>` 形式的表单校验码（无 `ASTER-` 前缀），
 * 不能进 `ErrorCode` 闭集。契约侧在此给出归一化码，M3 侧需在装配适配层把细码映射到
 * `details.reason`；细码本身仅用于设置页内联提示。
 */
const SETTINGS_ERROR_CODES = [
  'ASTER-SETTINGS-INVALID',
  'ASTER-SETTINGS-STORE',
  // 设置存储端口未注入时使用，与 UNIMPLEMENTED 区分（K1/K3 共用同一码）
  'ASTER-SETTINGS-UNAVAILABLE',
  'ASTER-SECRET-UNAVAILABLE',
  'ASTER-SECRET-DECRYPT',
  // 自定义模型（BYO）：许可缺失/拒绝、非用户端点、主机不在白名单、条目达上限
  'ASTER-SETTINGS-CUSTOM-DISABLED',
  'ASTER-SETTINGS-ENDPOINT-NOT-USER',
  'ASTER-SETTINGS-HOST-NOT-ALLOWED',
  'ASTER-SETTINGS-CUSTOM-LIMIT',
] as const;

/**
 * 身份登录与组织同步（K3 契约申请，17 项）。
 * 与 `apps/desktop/src/main/services/auth/auth-errors.ts` 的 DomainError 语义一一对应；
 * 登记后 K3 可改为从 contracts 导入，避免字符串码与契约漂移。
 */
const AUTH_ERROR_CODES = [
  'AUTH-2001',
  'AUTH-2002',
  'AUTH-2003',
  'AUTH-2004',
  'AUTH-2005',
  'AUTH-2006',
  'AUTH-2007',
  'AUTH-2008',
  'AUTH-2009',
  'AUTH-2010',
  'AUTH-2011',
  'AUTH-2012',
  // 启动期回调端点不可用（固定端口被占用或 redirect_uri 配置非法）
  'AUTH-2013',
] as const;

const ORG_ERROR_CODES = ['ORG-3001', 'ORG-3002', 'ORG-3003', 'ORG-3004'] as const;

/**
 * 客户端更新（spec/29 §11）。错误码与界面恢复动作一一对应：
 * 签名/重放/降级属于"拒绝信任"，不可重试；网络/磁盘可重试或走人工。
 */
const UPDATE_ERROR_CODES = [
  'ASTER-UPD-NETWORK',
  'ASTER-UPD-CHANNEL-MISMATCH',
  'ASTER-UPD-MANIFEST-STALE',
  'ASTER-UPD-SIGNATURE-INVALID',
  'ASTER-UPD-INTEGRITY',
  'ASTER-UPD-DOWNGRADE-BLOCKED',
  'ASTER-UPD-KEY-UNKNOWN',
  'ASTER-UPD-DISK-FULL',
  'ASTER-UPD-BUSY',
  'ASTER-UPD-NOT-READY',
  'ASTER-UPD-INSTALL-READONLY',
  'ASTER-UPD-INSTALL-DENIED',
  'ASTER-UPD-INSTALL-FAILED',
  'ASTER-UPD-REVOKED',
  'ASTER-UPD-ROLLBACK-SUGGESTED',
  'ASTER-UPD-SECRET-CHECK',
  'ASTER-UPD-INTERNAL',
] as const;

/**
 * 内置浏览器预览（P7 二期，spec/56）。
 * 预览是宿主内嵌的不可信上下文：没有面板、地址越界、截图失败必须给出可区分的码，
 * 不允许退化成 IPC-UNIMPLEMENTED 或静默成功。
 */
const PREVIEW_ERROR_CODES = [
  'ASTER-PREVIEW-NO-PANEL',
  'ASTER-PREVIEW-URL-REJECTED',
  'ASTER-PREVIEW-CAPTURE-FAILED',
] as const;

/**
 * 市场域：沿用 spec/47 §6.4 的码表，不自创码名。
 * 已实现 install/invoke/文件快照链路，以及 v0.13 新增的 skill 加载与不可执行两条；
 * 其余（网络代理、进程池、降级、吊销、结果体量等）留待后续里程碑。
 */
const MARKET_ERROR_CODES = [
  'ASTER-MKT-NOT-ENTITLED',
  'ASTER-MKT-UNSIGNED-REJECTED',
  'ASTER-MKT-INTEGRITY-MISMATCH',
  'ASTER-MKT-KEY-UNKNOWN',
  'ASTER-MKT-INSTALL-FAILED',
  'ASTER-MKT-HOST-START-REJECTED',
  'ASTER-MKT-FILE-NOT-GRANTED',
  'ASTER-MKT-FILE-REJECTED',
  'ASTER-MKT-PLUGIN-ERROR',
  // v0.13：skill 是数据资产，无进程可 invoke；加载失败与错用调用各自独立报码
  'ASTER-MKT-SKILL-LOAD-FAILED',
  'ASTER-MKT-SKILL-NOT-EXECUTABLE',
] as const;

/**
 * 自动化域（v1）：只补三条通道自身的失败码。
 * 许可被拒不复用 `ASTER-POLICY-DENIED`（该码语义钉在工具策略上），
 * 否则排查时无法区分"工具策略拒绝"与"功能许可未下发"。
 */
const AUTOMATION_ERROR_CODES = [
  'ASTER-AUTOMATION-NOT-FOUND',
  'ASTER-AUTOMATION-BUSY',
  'ASTER-AUTOMATION-DENIED',
] as const;

export const ERROR_CODES = [
  ...CORE_ERROR_CODES,
  ...IPC_ERROR_CODES,
  ...AGENT_ERROR_CODES,
  ...SESSION_ERROR_CODES,
  ...TASK_ERROR_CODES,
  ...TOOL_ERROR_CODES,
  ...WORKSPACE_ERROR_CODES,
  ...FS_ERROR_CODES,
  ...SEARCH_ERROR_CODES,
  ...TERM_ERROR_CODES,
  ...CKPT_ERROR_CODES,
  ...MODEL_ERROR_CODES,
  ...SETTINGS_ERROR_CODES,
  ...AUTH_ERROR_CODES,
  ...ORG_ERROR_CODES,
  ...UPDATE_ERROR_CODES,
  ...MARKET_ERROR_CODES,
  ...AUTOMATION_ERROR_CODES,
  ...PREVIEW_ERROR_CODES,
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * 弃用错误码登记表（key=旧码，value=保留码）。
 *
 * 弃用计划（`ASTER-FS-NOT-DIRECTORY` → `ASTER-FS-NOT-A-DIRECTORY`）：
 * 1. 保留 `ASTER-FS-NOT-A-DIRECTORY`：与 spec/13 §fs.list_dir 的 `NOT-A-DIRECTORY` 命名一致；
 * 2. 过渡期（本 PR 至 M4 契约批次）：旧码继续登记，仅为保证已交付分支（M1 workspace-fs
 *    当前抛旧码）合入时错误能通过 `ErrorCodeSchema`，不得新增引用；
 * 3. 迁移责任：M1 在其适配层把旧码映射为保留码后，本 PR 的通道 `aster.v1.workspace.open`
 *    的 `errorCodes` 同步改为保留码（由集成方在 M1 合入后的契约批次执行）；
 * 4. 删除条件：全仓（含 M1/M2/M3 与 fixtures）无旧码引用，且通道声明全部改用保留码，
 *    在 M4 契约批次移除旧码与 `FS_ERROR_META` 对应行；
 * 5. 静态约束：`contracts.test.ts` 锁定「引用旧码的通道清单」为当前唯一一处
 *    （`aster.v1.workspace.open`），任何新增引用即失败，防止旧码扩散。
 */
export const DEPRECATED_ERROR_CODES = {
  'ASTER-FS-NOT-DIRECTORY': 'ASTER-FS-NOT-A-DIRECTORY',
} as const satisfies Partial<Record<ErrorCode, ErrorCode>>;

export interface ErrorDefinition {
  /** 面向用户的中文原因，不含路径、堆栈、令牌 */
  readonly message: string;
  readonly retryable: boolean;
  /** 至少一个可执行恢复动作，禁止为空 */
  readonly recoverActions: readonly RecoverAction[];
  readonly reportTelemetry: boolean;
}

/** 元数据行：`code / 中文原因 / 可重试 / 恢复动作 / 是否上报` */
type ErrorMetaRow = readonly [ErrorCode, string, boolean, readonly RecoverAction[], boolean];

const CORE_ERROR_META = [
  ['ASTER-INTERNAL', '应用内部错误', false, ['copy_diagnostics', 'contact_admin'], true],
  ['ASTER-TIMEOUT', '操作超时', true, ['retry'], true],
  ['ASTER-CANCELLED', '操作已取消', false, ['retry'], false],
  [
    'ASTER-INTERNAL-EVENT-SCHEMA',
    '事件未通过契约校验，已被丢弃',
    false,
    ['copy_diagnostics'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const IPC_ERROR_META = [
  ['ASTER-IPC-INVALID-ARGS', '请求参数不合法', false, ['manual_takeover'], false],
  ['ASTER-IPC-UNKNOWN-CHANNEL', 'IPC 通道未注册', false, ['manual_takeover'], true],
  ['ASTER-IPC-DENIED', 'IPC 调用来源不被信任', false, ['manual_takeover'], true],
  ['ASTER-IPC-UNIMPLEMENTED', '通道已登记但对应模块尚未装配', false, ['contact_admin'], true],
  [
    'ASTER-ACCOUNT-UNCONFIGURED',
    '桌面端未配置管理服务地址，无法读取账户信息',
    false,
    ['contact_admin'],
    true,
  ],
  [
    'ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE',
    '账户服务暂不可用（上游返回 5xx），请稍后重试',
    true,
    ['retry', 'contact_admin'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const AGENT_ERROR_META = [
  ['ASTER-AGENT-UNAVAILABLE', 'Agent 进程暂不可用', true, ['retry', 'copy_diagnostics'], true],
  [
    'ASTER-AGENT-SEQ-INVALID',
    'Agent 消息序号非法',
    false,
    ['manual_takeover', 'copy_diagnostics'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const SESSION_ERROR_META = [
  ['ASTER-SESSION-NOT-FOUND', '会话不存在或已删除', false, ['manual_takeover'], false],
  [
    'ASTER-SESSION-UNAVAILABLE',
    '会话存储服务尚未装配（K3 合入前）',
    false,
    ['contact_admin'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const TASK_ERROR_META = [
  [
    'ASTER-TASK-STATE-INVALID',
    '任务状态迁移不合法',
    false,
    ['manual_takeover', 'copy_diagnostics'],
    true,
  ],
  ['ASTER-TASK-QUOTA-EXCEEDED', '任务超出租户配额', true, ['retry'], true],
  ['ASTER-PLAN-INVALID', '计划结构不合法', false, ['reduce_scope'], false],
  ['ASTER-PLAN-STEP-NOT-FOUND', '计划中不存在该步骤', false, ['reduce_scope'], false],
  ['ASTER-USER-CANCELLED', '用户主动取消任务', false, ['manual_takeover'], false],
  ['ASTER-TODO-LIMIT', '待办条目超出上限', false, ['reduce_scope'], false],
  ['ASTER-TODO-VERSION-CONFLICT', '待办版本冲突，需重新读取', true, ['retry_step'], false],
] as const satisfies readonly ErrorMetaRow[];

const TOOL_ERROR_META = [
  ['ASTER-NOT-EXECUTED', '工具调用未执行（批次前置失败）', true, ['retry_step'], false],
  ['ASTER-POLICY-DENIED', '工具调用被策略拒绝', false, ['open_settings'], false],
  ['ASTER-APPROVAL-REQUIRED', '工具调用需要人工审批', false, ['manual_takeover'], false],
  ['ASTER-APPROVAL-INVALID', '审批决定不合法', false, ['manual_takeover'], false],
  // spec/13 §1.4：审批过期不可自动重试，必须重新提交审批
  ['ASTER-APPROVAL-EXPIRED', '审批已过期', false, ['manual_takeover'], false],
  ['ASTER-APPROVAL-REPLAY', '审批令牌被重放', false, ['manual_takeover'], true],
  ['ASTER-ASK-EXPIRED', '向用户追问的等待窗口已过', true, ['retry'], false],
  // 描述符声明不自洽属于编码期缺陷：注册即拒绝，不可重试，只能改描述符本身
  [
    'ASTER-TOOL-DESC-APPROVAL-INCOHERENT',
    '工具描述符的风险/副作用与审批策略不自洽，注册被拒',
    false,
    ['manual_takeover', 'copy_diagnostics'],
    true,
  ],
  [
    'ASTER-TOOL-DESC-EGRESS-OPTOUT',
    '非幂等出网工具未声明每次审批，疑似绕过出网策略，注册被拒',
    false,
    ['manual_takeover', 'copy_diagnostics'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const WORKSPACE_ERROR_META = [
  ['ASTER-WORKSPACE-UNTRUSTED', '工作区尚未信任，写入被拒绝', false, ['manual_takeover'], false],
  ['ASTER-WORKSPACE-EXISTS', '目标工作区已存在', false, ['retry_step'], false],
  [
    'ASTER-WORKSPACE-STORE-CORRUPT',
    '最近项目记录损坏，已降级为空列表',
    false,
    ['copy_diagnostics'],
    true,
  ],
  [
    'ASTER-WORKSPACE-PICKER-UNAVAILABLE',
    '目录选择器不可用（主进程未注入）',
    false,
    ['manual_takeover'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const FS_ERROR_META = [
  ['ASTER-FS-NOT-FOUND', '文件或目录不存在', false, ['reduce_scope'], false],
  ['ASTER-FS-PERMISSION', '没有访问该路径的权限', false, ['open_settings'], true],
  ['ASTER-FS-NOT-DIRECTORY', '目标路径不是目录', false, ['reduce_scope'], false],
  ['ASTER-FS-NOT-A-DIRECTORY', '目标路径不是目录', false, ['reduce_scope'], false],
  ['ASTER-FS-IS-DIRECTORY', '目标是目录，不能按文件读取', false, ['reduce_scope'], false],
  ['ASTER-FS-OUTSIDE-WORKSPACE', '路径超出工作区范围', false, ['reduce_scope'], true],
  ['ASTER-FS-READ-ONLY', '工作区或文件为只读', false, ['open_settings'], false],
  ['ASTER-FS-TOO-LARGE', '文件过大，仅可预览', false, ['reduce_scope'], false],
  ['ASTER-FS-BINARY', '二进制文件不支持文本编辑', false, ['reduce_scope'], false],
  ['ASTER-FS-ENCODING', '文件编码不受支持', false, ['reduce_scope'], false],
  // spec/13 §1.4：基线哈希不符不可自动重试，需用户重新读取后再决定
  ['ASTER-FS-CHANGED', '文件已被外部修改', false, ['retry_step', 'manual_takeover'], false],
  ['ASTER-FS-PATCH-CONFLICT', '补丁应用冲突', true, ['retry_step'], false],
  ['ASTER-FS-DISK-FULL', '磁盘空间不足', true, ['reduce_scope'], true],
  ['ASTER-FS-INVALID-ARGS', '文件参数不合法', false, ['manual_takeover'], false],
  ['ASTER-FS-INTERNAL', '文件操作内部错误', false, ['copy_diagnostics'], true],
] as const satisfies readonly ErrorMetaRow[];

const SEARCH_ERROR_META = [
  ['ASTER-SEARCH-REGEX-INVALID', '检索正则表达式不合法', false, ['reduce_scope'], false],
] as const satisfies readonly ErrorMetaRow[];

const TERM_ERROR_META = [
  ['ASTER-TERM-BLOCKED', '终端命令被策略拦截', false, ['open_settings'], true],
  ['ASTER-TERM-ENV-NOT-ALLOWED', '终端环境变量不被允许', false, ['open_settings'], false],
  ['ASTER-TERM-SPAWN-FAILED', '终端进程启动失败', true, ['retry'], true],
  ['ASTER-TERM-TIMEOUT', '终端命令执行超时', true, ['retry'], false],
  ['ASTER-TERM-OUTPUT-LIMIT', '终端输出超出上限', false, ['reduce_scope'], false],
  ['ASTER-UI-NO-ACTIVE-WINDOW', '没有可用的活动窗口', false, ['manual_takeover'], false],
] as const satisfies readonly ErrorMetaRow[];

const CKPT_ERROR_META = [
  ['ASTER-CKPT-NOT-FOUND', 'Checkpoint 不存在', false, ['retry_step'], false],
  ['ASTER-CKPT-CONFLICT', 'Checkpoint 引用冲突', true, ['retry_step'], false],
  ['ASTER-CKPT-CORRUPT', 'Checkpoint 内容校验失败', false, ['copy_diagnostics'], true],
  ['ASTER-CKPT-ROLLBACK-FAILED', 'Checkpoint 恢复失败', false, ['manual_takeover'], true],
] as const satisfies readonly ErrorMetaRow[];

const MODEL_ERROR_META = [
  ['ASTER-MODEL-BAD-REQUEST', '模型请求参数不合法', false, ['reduce_scope'], false],
  ['ASTER-MODEL-AUTH', '模型认证失败', false, ['reconfigure_key'], true],
  ['ASTER-MODEL-QUOTA', '模型额度已耗尽', false, ['reconfigure_key', 'switch_model'], true],
  ['ASTER-MODEL-RATE-LIMIT', '模型请求被限流', true, ['retry', 'switch_model'], true],
  // spec/14 §4.4 / §7.5：context_overflow 不可自动重试，先压缩再开新回合
  ['ASTER-MODEL-CONTEXT', '超出模型上下文窗口', false, ['reduce_scope', 'switch_model'], false],
  ['ASTER-MODEL-SERVER', '模型服务端错误', true, ['retry', 'switch_model'], true],
  ['ASTER-MODEL-NETWORK', '模型网络请求失败', true, ['retry'], true],
  ['ASTER-MODEL-TIMEOUT', '模型请求超时', true, ['retry'], true],
  ['ASTER-MODEL-STREAM-STALLED', '模型流式输出停滞', true, ['retry'], true],
  ['ASTER-MODEL-CONTENT-FILTER', '内容被安全策略拦截', false, ['reduce_scope'], false],
  ['ASTER-MODEL-CANCELLED', '模型请求已取消', false, ['retry'], false],
  ['ASTER-MODEL-TOOL-ARGS-INVALID', '模型返回的工具参数不合法', false, ['retry_step'], false],
  // spec/14 §4.4：流内帧非法时流已部分消费（partial=true），重试会导致重复输出，故不可重试（ADR-026）
  ['ASTER-MODEL-STREAM-MALFORMED', '模型流式响应结构损坏', false, ['retry'], true],
  // spec/14 §7.5：unknown 为「否（保守）」，不可自动重试，只保留诊断
  ['ASTER-MODEL-UNKNOWN', '模型请求未知错误', false, ['copy_diagnostics', 'manual_takeover'], true],
  ['ASTER-MODEL-EGRESS-DENIED', '出站请求被白名单拦截', false, ['open_settings'], true],
  ['ASTER-MODEL-ENDPOINT-UNKNOWN', '模型端点未登记', false, ['open_settings'], false],
  ['ASTER-MODEL-CASSETTE-MISS', '录制回放缺少对应磁带', false, ['copy_diagnostics'], true],
  ['ASTER-MODEL-TOKEN-DRIFT', 'token 计数与估算漂移超阈', true, ['retry_step'], false],
  // K1：M3 合入前模型网关未装配；与 UNIMPLEMENTED 区分，前端可展示"暂不可用"
  [
    'ASTER-MODEL-UNAVAILABLE',
    '模型网关尚未装配（M3 合入前不可用）',
    false,
    ['contact_admin'],
    true,
  ],
  // M1：生产 profile 未注入私有模型端点时必须拒绝，不得回落云端
  [
    'ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED',
    '生产环境未配置私有模型端点',
    false,
    ['contact_admin'],
    true,
  ],
  ['ASTER-DEP-CREDENTIAL-MISSING', '缺少依赖所需的凭证', false, ['reconfigure_key'], true],
  [
    'ASTER-DEP-CONTRACT-MISMATCH',
    '仿真与真实契约 schema/错误码不一致',
    false,
    ['copy_diagnostics', 'contact_admin'],
    true,
  ],
  [
    'ASTER-DEP-MODE-ILLEGAL',
    '依赖运行模式非法（生产 mock 或同依赖多模式）',
    false,
    ['open_settings', 'manual_takeover'],
    true,
  ],
  [
    'ASTER-DEP-PROFILE-NOT-FOUND',
    '仿真 profile 不存在或契约版本不匹配',
    false,
    ['copy_diagnostics', 'open_settings'],
    true,
  ],
  [
    'ASTER-DEP-ZEROCHANGE-VIOLATION',
    'mock/real 切换前后代码差异非空',
    false,
    ['manual_takeover', 'copy_diagnostics'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

const SETTINGS_ERROR_META = [
  ['ASTER-SETTINGS-INVALID', '设置参数不合法', false, ['open_settings'], false],
  ['ASTER-SETTINGS-STORE', '设置读写失败', true, ['retry', 'open_settings'], true],
  ['ASTER-SETTINGS-UNAVAILABLE', '设置存储端口尚未注入', false, ['contact_admin'], true],
  ['ASTER-SECRET-UNAVAILABLE', '系统密钥存储不可用', false, ['open_settings'], true],
  ['ASTER-SECRET-DECRYPT', '密钥解密失败', false, ['reconfigure_key'], true],
  // 以下四条只在 model.save / model.remove 抛出；恢复动作给出可执行下一步
  ['ASTER-SETTINGS-CUSTOM-DISABLED', '未获授「自定义模型」许可', false, ['contact_admin'], false],
  [
    'ASTER-SETTINGS-ENDPOINT-NOT-USER',
    '该模型由部署提供，不可修改或删除',
    false,
    ['open_settings'],
    false,
  ],
  [
    'ASTER-SETTINGS-HOST-NOT-ALLOWED',
    '该地址不在内网白名单，无法保存',
    false,
    ['contact_admin'],
    true,
  ],
  ['ASTER-SETTINGS-CUSTOM-LIMIT', '自定义模型数量已达上限', false, ['open_settings'], false],
] as const satisfies readonly ErrorMetaRow[];

/** K3 钉钉登录失败路径（HTTP 语义见 contract-requests.md 第 1 节） */
const AUTH_ERROR_META = [
  ['AUTH-2001', '授权请求或回调参数异常', true, ['retry'], true],
  ['AUTH-2002', '身份服务网络超时或不可达', true, ['retry', 'contact_admin'], true],
  ['AUTH-2003', '登录 state 校验失败', true, ['retry'], true],
  ['AUTH-2004', '授权码过期或无效', true, ['retry'], false],
  ['AUTH-2005', '用户取消登录', true, ['retry'], false],
  ['AUTH-2006', '账号已停用或没有访问权限', false, ['contact_admin'], false],
  ['AUTH-2007', '登录态并发刷新冲突', true, ['retry'], false],
  ['AUTH-2008', '登录凭证已被吊销', true, ['retry'], false],
  ['AUTH-2009', '身份服务请求被限流', true, ['retry'], true],
  ['AUTH-2010', '设备因多次失败被临时锁定', false, ['contact_admin'], false],
  ['AUTH-2011', '设备时钟偏移超出允许范围', true, ['retry', 'open_settings'], false],
  ['AUTH-2012', '身份服务维护中', true, ['retry'], true],
  // 启动期即拒绝：固定回调端口被占用或 redirect_uri/端口配置非法，不静默换端口
  [
    'AUTH-2013',
    '登录回调地址不可用，请检查端口占用或回调配置',
    true,
    ['retry', 'contact_admin'],
    true,
  ],
] as const satisfies readonly ErrorMetaRow[];

/** K3 组织同步失败路径 */
const ORG_ERROR_META = [
  ['ORG-3001', '组织成员分页数据不完整', true, ['retry'], true],
  ['ORG-3002', '组织同步游标失效，需要全量同步', true, ['retry'], false],
  ['ORG-3003', '组织部门数据异常', false, ['contact_admin'], true],
  ['ORG-3004', '组织同步权限不足', false, ['contact_admin'], false],
] as const satisfies readonly ErrorMetaRow[];

/** spec/29 §11 客户端更新错误元数据 */
const UPDATE_ERROR_META = [
  ['ASTER-UPD-NETWORK', '更新源不可达或下载中断', true, ['retry'], true],
  ['ASTER-UPD-CHANNEL-MISMATCH', '更新包与当前通道不匹配', false, ['copy_diagnostics'], true],
  [
    'ASTER-UPD-MANIFEST-STALE',
    '更新清单序号不递增，疑似重放',
    false,
    ['copy_diagnostics', 'contact_admin'],
    true,
  ],
  [
    'ASTER-UPD-SIGNATURE-INVALID',
    '更新清单签名校验失败',
    false,
    ['copy_diagnostics', 'contact_admin'],
    true,
  ],
  ['ASTER-UPD-INTEGRITY', '更新包哈希与大小校验失败', false, ['retry'], true],
  ['ASTER-UPD-DOWNGRADE-BLOCKED', '拒绝安装低于当前版本的包', false, ['copy_diagnostics'], true],
  ['ASTER-UPD-KEY-UNKNOWN', '更新清单使用了未受信任的密钥', false, ['contact_admin'], true],
  ['ASTER-UPD-DISK-FULL', '磁盘可用空间不足，无法安全更新', true, ['retry'], false],
  ['ASTER-UPD-BUSY', '已有更新任务在进行', true, ['retry'], false],
  ['ASTER-UPD-NOT-READY', '更新包尚未下载或校验', true, ['retry_step'], false],
  [
    'ASTER-UPD-INSTALL-READONLY',
    '安装目录不可写，已切换为手动安装',
    false,
    ['manual_takeover'],
    false,
  ],
  ['ASTER-UPD-INSTALL-DENIED', '设备策略禁止自更新，请联系管理员', false, ['contact_admin'], false],
  ['ASTER-UPD-INSTALL-FAILED', '更新安装失败', true, ['retry', 'manual_takeover'], true],
  ['ASTER-UPD-REVOKED', '该版本已被发布方撤销', false, ['retry'], true],
  ['ASTER-UPD-ROLLBACK-SUGGESTED', '连续启动失败，可回滚到上一版本', true, ['rollback'], true],
  [
    'ASTER-UPD-SECRET-CHECK',
    '更新后密钥不可用，请立即联系管理员',
    false,
    ['contact_admin', 'copy_diagnostics'],
    true,
  ],
  ['ASTER-UPD-INTERNAL', '更新流程内部错误', false, ['copy_diagnostics'], true],
] as const satisfies readonly ErrorMetaRow[];

/** M1 只登记实际触达的 9 个市场码；顺序与 spec/47 §6.4 保持一致，便于逐项核对 */
const MARKET_ERROR_META = [
  ['ASTER-MKT-NOT-ENTITLED', '市场中没有该插件或当前组织无许可', false, ['contact_admin'], false],
  ['ASTER-MKT-UNSIGNED-REJECTED', '插件包缺少签名文件', false, ['copy_diagnostics'], true],
  [
    'ASTER-MKT-INTEGRITY-MISMATCH',
    '插件摘要或签名与包内容不一致',
    false,
    ['copy_diagnostics'],
    true,
  ],
  ['ASTER-MKT-KEY-UNKNOWN', '签名密钥不在当前信任环', false, ['contact_admin'], true],
  ['ASTER-MKT-INSTALL-FAILED', '插件安装失败', true, ['retry', 'copy_diagnostics'], true],
  [
    'ASTER-MKT-HOST-START-REJECTED',
    '插件未安装、命令未声明或入口非法',
    false,
    ['open_settings'],
    false,
  ],
  ['ASTER-MKT-FILE-NOT-GRANTED', '文件不在本次调用的授权范围内', false, ['reduce_scope'], false],
  ['ASTER-MKT-FILE-REJECTED', '文件超过单次读取上限或不是常规文件', false, ['reduce_scope'], false],
  ['ASTER-MKT-PLUGIN-ERROR', '插件调用失败或超时', true, ['retry', 'copy_diagnostics'], true],
  [
    'ASTER-MKT-SKILL-LOAD-FAILED',
    'Skill 未安装、缺少 SKILL.md、正文超长或元数据不一致',
    false,
    ['copy_diagnostics'],
    true,
  ],
  [
    'ASTER-MKT-SKILL-NOT-EXECUTABLE',
    'Skill 是声明式数据资产，不可作为插件命令调用',
    false,
    ['copy_diagnostics'],
    false,
  ],
] as const satisfies readonly ErrorMetaRow[];

const AUTOMATION_ERROR_META = [
  ['ASTER-AUTOMATION-NOT-FOUND', '自动化不存在', false, ['copy_diagnostics'], false],
  ['ASTER-AUTOMATION-BUSY', '已有自动化正在运行', true, ['retry'], false],
  [
    'ASTER-AUTOMATION-DENIED',
    '当前登录态或许可不允许运行自动化',
    false,
    ['contact_admin', 'manual_takeover'],
    false,
  ],
] as const satisfies readonly ErrorMetaRow[];

/** P7 二期：预览面板缺失 = 会话没有打开预览，不是“未实现” */
const PREVIEW_ERROR_META = [
  ['ASTER-PREVIEW-NO-PANEL', '当前会话没有打开预览面板', false, ['manual_takeover'], false],
  [
    'ASTER-PREVIEW-URL-REJECTED',
    '预览地址不被允许（仅支持 http/https）',
    false,
    ['manual_takeover'],
    false,
  ],
  ['ASTER-PREVIEW-CAPTURE-FAILED', '预览页面截图失败', true, ['retry'], true],
] as const satisfies readonly ErrorMetaRow[];

/** 与 `ERROR_CODES` 的分组顺序一一对应，便于逐域核对 */
const ERROR_META = [
  ...CORE_ERROR_META,
  ...IPC_ERROR_META,
  ...AGENT_ERROR_META,
  ...SESSION_ERROR_META,
  ...TASK_ERROR_META,
  ...TOOL_ERROR_META,
  ...WORKSPACE_ERROR_META,
  ...FS_ERROR_META,
  ...SEARCH_ERROR_META,
  ...TERM_ERROR_META,
  ...CKPT_ERROR_META,
  ...MODEL_ERROR_META,
  ...SETTINGS_ERROR_META,
  ...AUTH_ERROR_META,
  ...ORG_ERROR_META,
  ...UPDATE_ERROR_META,
  ...MARKET_ERROR_META,
  ...AUTOMATION_ERROR_META,
  ...PREVIEW_ERROR_META,
] as const;

/**
 * 元数据表构造注册表。
 * `Object.fromEntries` 的索引签名无法被 TS 收敛到具体键联合，故用双断言；
 * 运行时完整性由 `contracts.test.ts` 断言键数等于 `ERROR_CODES.length` 兜底。
 */
export const ERROR_REGISTRY: Record<ErrorCode, ErrorDefinition> = Object.fromEntries(
  ERROR_META.map(([code, message, retryable, recoverActions, reportTelemetry]) => [
    code,
    { message, retryable, recoverActions, reportTelemetry },
  ]),
) as unknown as Record<ErrorCode, ErrorDefinition>;

/** 允许出现在 details 的标量值；禁止对象、数组与文件正文 */
export const ErrorDetailsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);
export type ErrorDetails = z.infer<typeof ErrorDetailsSchema>;

export const AppErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
  details: ErrorDetailsSchema.optional(),
  traceId: z.string().min(1),
  recoverActions: z.array(RecoverActionSchema).min(1),
});
export type AppError = z.infer<typeof AppErrorSchema>;

/**
 * 按登记信息构造错误对象，避免调用点各自编造文案或遗漏恢复动作。
 */
export function createAppError(code: ErrorCode, traceId: string, details?: ErrorDetails): AppError {
  const definition = ERROR_REGISTRY[code];
  const base = {
    code,
    message: definition.message,
    retryable: definition.retryable,
    traceId,
    recoverActions: [...definition.recoverActions],
  };
  return details ? { ...base, details } : base;
}

export function isAppError(value: unknown): value is AppError {
  return AppErrorSchema.safeParse(value).success;
}
