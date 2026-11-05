/**
 * 企业策略键登记表：哪些键可下发、值长什么样、按什么序比较（spec/45 §8.2、spec/34 F-SET-06）。
 *
 * 为什么必须集中登记而不是让引擎就地判断：
 * 1. 「冲突取更严格值」要求每个键有一个**声明的**严格序；散落在调用点的比较规则等于没有规则。
 * 2. fail-closed 要求未知键直接判非法——只有登记表能区分"已知但没注册比较器"和"根本不存在"。
 * 3. `comparator: null` 表示纯锁键（只能 `locked=true`，不下发可比值）；
 *    这一约束在文档 schema 层强制，避免"锁键带了个比较不了的值"这种半吊子状态。
 *
 * 键集合的取材口径（只抄 spec 已给出的，不自行扩张）：
 * - spec/45 §8.2 的 7 类策略键（`tool.allow` … `offline.graceHours`）；
 * - 本包实际守护的模型端点键（`ModelSettingsStore` 的写入面），来自 PRD `F-SET-06` 描述
 *   "锁定模型端点"。**未登记** PRD 提到但当前无消费方的 `更新` / `信任策略` 键：
 *   登记了也没有代码执行它，只会造出"策略已生效"的假观测面。
 *
 * 作者：Sam（@sam）
 */
import type { PolicyComparator } from './policy-order.js';

/** 值的形状标签：文档 schema 用它做 fail-closed 预检，避免把形状错的值送进比较器 */
export type PolicyValueKind = 'string' | 'number' | 'boolean' | 'string[]';

export interface PolicyKeySpec {
  /** 精确键名；模式键给出前缀（见 `POLICY_KEY_PATTERNS`） */
  readonly key: string;
  readonly valueKind: PolicyValueKind;
  /** null = 纯锁键：只允许 `locked: true`，不参与"取更严格值"比较 */
  readonly comparator: PolicyComparator | null;
  /** 面向 UI/审计的策略来源说明（spec/45 §4.2「由组织策略锁定」） */
  readonly label: string;
}

/** 密级取自 `packages/contracts/admin-catalog.ts` 的 `PackageClassificationSchema`；序位低者可见范围更小 ⇒ 更严格 */
const CLASSIFICATION_ORDER = ['public', 'internal', 'secret', 'confidential'] as const;

/** 遥测：off（0 上报）> restricted > enterprise-endpoint，序位小者放行的数据更少 ⇒ 更严格 */
const TELEMETRY_MODE_ORDER = ['off', 'restricted', 'enterprise-endpoint'] as const;

export const POLICY_KEY_SPEC = {
  'tool.allow': {
    key: 'tool.allow',
    valueKind: 'string[]',
    comparator: { kind: 'subset' },
    label: '允许进入 Agent 的工具白名单',
  },
  'command.deny': {
    key: 'command.deny',
    valueKind: 'string[]',
    comparator: { kind: 'superset' },
    label: '终端命令黑名单',
  },
  'egress.allow': {
    key: 'egress.allow',
    valueKind: 'string[]',
    comparator: { kind: 'subset' },
    label: '网络出口白名单',
  },
  'template.classificationMax': {
    key: 'template.classificationMax',
    valueKind: 'string',
    comparator: { kind: 'enum', order: CLASSIFICATION_ORDER },
    label: '客户端可见的最高模板密级',
  },
  'telemetry.mode': {
    key: 'telemetry.mode',
    valueKind: 'string',
    comparator: { kind: 'enum', order: TELEMETRY_MODE_ORDER },
    label: '遥测上报档位',
  },
  'offline.graceHours': {
    key: 'offline.graceHours',
    valueKind: 'number',
    comparator: { kind: 'min' },
    label: '离线宽限小时数（0 表示不允许离线）',
  },
  'model.endpoint.allowCustom': {
    key: 'model.endpoint.allowCustom',
    valueKind: 'boolean',
    // false 更严格：不允许本地新增端点，能力面更小（PRD F-SET-06「锁定模型端点」）
    comparator: { kind: 'boolean', strictWhenTrue: false },
    label: '是否允许本地新增模型端点',
  },
  'model.endpoint.allowedHosts': {
    key: 'model.endpoint.allowedHosts',
    valueKind: 'string[]',
    comparator: { kind: 'subset' },
    label: '模型端点允许的主机白名单',
  },
  'model.contextWindowLimit.max': {
    key: 'model.contextWindowLimit.max',
    valueKind: 'number',
    comparator: { kind: 'min' },
    label: 'context 上限（企业侧为上界）',
  },
  'model.maxOutputTokens.max': {
    key: 'model.maxOutputTokens.max',
    valueKind: 'number',
    comparator: { kind: 'min' },
    label: 'maxOutputTokens 上界',
  },
} as const satisfies Record<string, PolicyKeySpec>;

export type PolicyKey = keyof typeof POLICY_KEY_SPEC;

/**
 * 模式键：`package.permission.<permission>`（spec/45 §8.2，权限名由插件 SDK 决定，无法枚举）
 * 与 `model.endpoint.<endpointId>`（PRD F-SET-06 的"锁定某个端点"，端点 ID 由本地数据决定）。
 * 两者都必须带前缀点，防止 `model.endpoint` 裸键与 `model.endpoint.allowCustom` 抢匹配。
 */
export interface PolicyKeyPattern {
  readonly prefix: string;
  readonly valueKind: PolicyValueKind;
  readonly comparator: PolicyComparator | null;
  readonly label: string;
}

export const POLICY_KEY_PATTERNS: readonly PolicyKeyPattern[] = [
  {
    prefix: 'package.permission.',
    valueKind: 'boolean',
    // 权限授予类：false（一律拒绝）更严格
    comparator: { kind: 'boolean', strictWhenTrue: false },
    label: '插件权限策略',
  },
  {
    prefix: 'model.endpoint.',
    valueKind: 'boolean',
    // 纯锁键：锁定具体端点，不下发可比值
    comparator: null,
    label: '由组织策略锁定该模型端点',
  },
];

export interface ResolvedKeySpec {
  readonly key: string;
  readonly valueKind: PolicyValueKind;
  readonly comparator: PolicyComparator | null;
  readonly label: string;
}

/** 未登记的键返回 null：调用方必须 fail-closed，不得按"无策略"放行 */
export function findPolicyKeySpec(key: string): ResolvedKeySpec | null {
  const exact = (POLICY_KEY_SPEC as Record<string, PolicyKeySpec | undefined>)[key];
  if (exact !== undefined) {
    return {
      key: exact.key,
      valueKind: exact.valueKind,
      comparator: exact.comparator,
      label: exact.label,
    };
  }
  for (const pattern of POLICY_KEY_PATTERNS) {
    if (!key.startsWith(pattern.prefix)) continue;
    const suffix = key.slice(pattern.prefix.length);
    // 空后缀（`model.endpoint.`）与命中精确键的同名后缀都不算合法模式实例
    if (suffix.length === 0) continue;
    return {
      key,
      valueKind: pattern.valueKind,
      comparator: pattern.comparator,
      label: pattern.label,
    };
  }
  return null;
}

/** 端点锁键：把"某个端点被组织策略锁定"这条产品语义收敛成一个构造函数，避免调用点拼字符串 */
export function endpointLockKey(endpointId: string): string {
  return `model.endpoint.${endpointId}`;
}

/**
 * 登记表必须是运行期不可写的：`findPolicyKeySpec` 是 fail-closed 的**判据本身**
 * （未登记 ⇒ 拒），如果同进程代码能 `POLICY_KEY_SPEC['ghost.key'] = {...}`，
 * 一条注入进去的假登记项就把"未登记键"洗成了合法键，判据一与判据二同时失效。
 * `as const` 只约束类型层，所以这里做真实冻结：序位表数组同样冻结，
 * 否则 `TELEMETRY_MODE_ORDER.push('everything')` 就能给枚举序加宽松档位。
 */
Object.freeze(POLICY_KEY_SPEC);
for (const spec of Object.values(POLICY_KEY_SPEC)) {
  Object.freeze(spec);
  if (spec.comparator !== null) {
    Object.freeze(spec.comparator);
    if (spec.comparator.kind === 'enum') Object.freeze(spec.comparator.order);
  }
}
Object.freeze(POLICY_KEY_PATTERNS);
for (const pattern of POLICY_KEY_PATTERNS) {
  Object.freeze(pattern);
  if (pattern.comparator !== null) Object.freeze(pattern.comparator);
}
