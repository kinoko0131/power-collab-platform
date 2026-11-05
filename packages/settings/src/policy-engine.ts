/**
 * 企业策略引擎：装载后台下发的策略文档，回答两类问题（spec/34 F-SET-06 判据一/二）。
 *
 * - 「这个键被锁了吗？本地能不能写？」→ `lockFor` / `assertWritable`（判据一：100% 拒绝）
 * - 「本地值和企业值冲突时哪个生效？」→ `resolve`（判据二：取更严格值，序见 policy-order.ts）
 *
 * fail-closed 的四条落地（缺任一条，"锁定"就只是显示效果）：
 * 1. 文档解析失败 / 签名校验不过 / 未签且未显式声明可信 ⇒ **整份文档不生效**，
 *    而不是"部分规则生效"；已生效的旧文档继续生效。
 * 2. 文档过期 ⇒ 锁**继续生效**，只把状态标成 stale。
 *    反过来（过期即解锁）等于让断网客户端用"等"来绕过治理。
 * 3. 未登记的键 / 不可比的取值 ⇒ 拒绝写入，绝不按"没有策略"放行。
 * 4. `issuedAt` 单调：只接受不早于当前的文档，挡住"重放一份旧策略把锁撤掉"。
 * 5. 规则真相只存在**深冻结快照**里，`#rules` 索引每次读取都与快照对账：
 *    索引被运行期改写（多塞一条假规则 / 抹掉一条真规则）时判不可解或按快照为准，
 *    两个方向都不会把锁定项读成"可写"（见 `findInSnapshot` 与 `#ruleOf`）。
 *
 * 签名校验只持有注入的 verifier：本包不自建信任根、不内置公钥（密钥只能由
 * model-gateway 在内存解密，AGENTS.md §7.2）；未注入 verifier 而文档带签名 ⇒ 拒绝装载。
 *
 * 作者：Sam（@sam）
 */
import { findPolicyKeySpec } from './policy-catalog.js';
import { parseEnterprisePolicy } from './policy-document.js';
import type { EnterprisePolicyDocument, EnterprisePolicyRule } from './policy-document.js';
import { compareStrictness } from './policy-order.js';
import type { PolicyValue } from './policy-order.js';
import { SettingsError } from './errors.js';

/** 策略来源标识：UI 侧据此显示"由企业策略管理"（PRD F-SET-06 交互、spec/45 §4.2） */
export interface PolicyLock {
  readonly key: string;
  /** 纯锁键没有可比值，此时为 null */
  readonly value: PolicyValue | null;
  readonly policyVersion: string;
  readonly issuedAt: number;
  readonly label: string;
  /** 文档已过期但仍在生效（fail-closed），UI 需提示"待后台续期" */
  readonly stale: boolean;
  readonly note: string | null;
}

export type LockedSettingResolution =
  /** 无策略，或本地值本身就更严格 ⇒ 保留本地值 */
  | { readonly status: 'local'; readonly value: PolicyValue; readonly lock: PolicyLock | null }
  /** 未锁定但企业值更严格 ⇒ 采用企业值（不是"拒绝"，而是"取更严格"） */
  | { readonly status: 'policy'; readonly value: PolicyValue; readonly lock: PolicyLock }
  /** 锁定项的本地写 ⇒ 拒绝（判据一） */
  | { readonly status: 'denied'; readonly value: null; readonly lock: PolicyLock }
  /** 键未登记或取值不可比 ⇒ 拒绝（fail-closed，绝不默认放行） */
  | {
      readonly status: 'unresolved';
      readonly value: null;
      readonly lock: PolicyLock | null;
      readonly reason: string;
    };

export type SignatureVerifier = (document: EnterprisePolicyDocument) => boolean | Promise<boolean>;

export interface EnterprisePolicyEngineOptions {
  now(): number;
  /** 由装配方注入（后台公钥/内网 CA 属于外部依赖，本包不内置信任根） */
  verifySignature?: SignatureVerifier;
  /**
   * 允许装载无签名文档：只用于内网引导期的首份策略，必须由装配方显式打开。
   * 默认 false——"没签名"不等于"可信"。
   */
  trustUnsigned?: boolean;
}

export interface PolicyInstallResult {
  readonly policyVersion: string;
  readonly ruleCount: number;
  readonly lockedCount: number;
  readonly replaced: boolean;
}

/**
 * `now` 必须由引擎时钟传入：缺省成 0 会让 `stale` 恒为 false，
 * 过期策略在 UI 上被显示成"长期有效"，管理员据此不再续期、用户据此以为锁会自己消失。
 */
function toLock(
  rule: EnterprisePolicyRule,
  document: EnterprisePolicyDocument,
  now: number,
): PolicyLock {
  const spec = findPolicyKeySpec(rule.key);
  return {
    key: rule.key,
    value: rule.value,
    policyVersion: document.policyVersion,
    issuedAt: document.issuedAt,
    label: spec?.label ?? rule.key,
    stale: isStale(document, now),
    note: rule.note ?? null,
  };
}

/** 只回答"是否已过有效期"；过期不代表失效——锁继续生效（见文件头 fail-closed 第 2 条） */
export function isStale(document: EnterprisePolicyDocument, now: number): boolean {
  return document.expiresAt !== undefined && now > document.expiresAt;
}

/**
 * 快照扫描：只按下标读**已深冻结数组**的自有属性。
 * 为什么需要这条路径：`Map.prototype.get` 是 realm 级公共内在对象，同进程代码可改写；
 * 一旦它被改成对某个键返回 `undefined`，只看 Map 的裁决就会把一条真锁读成"没有策略"并放行。
 * 冻结数组的下标与 `length` 都是不可写、不可配置的自有属性，原型链上的改写取不到它们，
 * 因此这里是本类唯一可信的取数路径；`#rules` 只作为被校验的加速索引存在。
 */
function findInSnapshot(
  snapshot: readonly EnterprisePolicyRule[],
  key: string,
): EnterprisePolicyRule | undefined {
  for (let index = 0; index < snapshot.length; index += 1) {
    const rule = snapshot[index];
    if (rule !== undefined && rule.key === key) return rule;
  }
  return undefined;
}

/**
 * 深冻结单条规则：`ruleFor()` 交出的是 Map 里的对象引用，
 * 不冻结就等于把 `locked` 字段直接交给调用方改写（实测可撤锁）。
 */
function freezeRule(rule: EnterprisePolicyRule): EnterprisePolicyRule {
  const value: PolicyValue =
    typeof rule.value === 'object' ? Object.freeze([...rule.value]) : rule.value;
  return Object.freeze({ ...rule, value });
}

export class EnterprisePolicyEngine {
  /**
   * 生效文档与规则表用 ES 私有（`#`）而非 TS `private`：后者在运行时可被
   * `engine['rules'] = new Map()` 一句清空（实测可撤掉所有锁），
   * 而"策略只能由后台新文档解除"（见下方不提供 uninstall 的说明）必须是语言层不变量。
   */
  #document: EnterprisePolicyDocument | null = null;
  /** 加速索引：每次读取都与 `#snapshot` 对账，不一致即按被篡改处理（fail-closed） */
  #rules = new Map<string, EnterprisePolicyRule>();
  /** 生效规则的冻结快照：本类唯一的真相来源，见 `findInSnapshot` */
  #snapshot: readonly EnterprisePolicyRule[] = Object.freeze([]);
  readonly #clock: { now(): number };
  readonly #verifier: SignatureVerifier | null;
  readonly #trustUnsigned: boolean;

  constructor(options: EnterprisePolicyEngineOptions) {
    this.#clock = options;
    this.#verifier = options.verifySignature ?? null;
    this.#trustUnsigned = options.trustUnsigned ?? false;
  }

  get installed(): boolean {
    return this.#document !== null;
  }

  get policyVersion(): string | null {
    return this.#document?.policyVersion ?? null;
  }

  /** 无策略时全部按本地值执行；这条判断是"引擎未装配"与"装配了但没锁"的唯一区分点 */
  get active(): boolean {
    return this.#document !== null;
  }

  get stale(): boolean {
    const document = this.#document;
    return document !== null && isStale(document, this.#clock.now());
  }

  /**
   * 装载策略文档。任何一步不过都抛出错误且不改动当前状态——
   * 保持旧文档生效，避免"下发一份坏策略就把所有锁撤掉"。
   */
  async install(raw: unknown): Promise<PolicyInstallResult> {
    const parsed = parseEnterprisePolicy(raw);
    if (!parsed.ok) {
      throw new SettingsError(
        'SETTINGS-POLICY-INVALID',
        `企业策略文档非法，已整份拒绝（${parsed.issues.length} 项）`,
      );
    }
    const document = parsed.document;
    await this.#verify(document);
    const current = this.#document;
    if (current !== null && document.issuedAt < current.issuedAt) {
      throw new SettingsError(
        'SETTINGS-POLICY-VERSION-REGRESSION',
        '企业策略签发时间早于当前生效版本，拒绝降级',
      );
    }
    const snapshot = Object.freeze(document.rules.map(freezeRule));
    const rules = new Map<string, EnterprisePolicyRule>();
    for (const rule of snapshot) rules.set(rule.key, rule);
    const replaced = current !== null;
    // 三者一起提交：任何一步抛错都不能让"文档已换、快照还是旧的"这种半状态出现
    // 原地冻结解析结果（zod 已深拷贝，与调用方传入的 raw 不共享引用），
    // 保证 `#document` 与 `#snapshot` 永远指向同一批不可变规则
    Object.freeze(document.rules);
    Object.freeze(document);
    this.#document = document;
    this.#snapshot = snapshot;
    this.#rules = rules;
    return {
      policyVersion: document.policyVersion,
      ruleCount: rules.size,
      lockedCount: [...rules.values()].filter((rule) => rule.locked).length,
      replaced,
    };
  }

  /**
   * 这里**不提供** `uninstall()`/`clear()`：那等于给本地一条"一次调用撤掉所有锁"的后门，
   * 直接违反判据一。策略解除只能由后台下发一份不含该锁的新文档完成（spec/45 §8.4）。
   */
  ruleFor(key: string): EnterprisePolicyRule | null {
    return this.#ruleOf(key) ?? null;
  }

  /** 当前文档里所有锁定项：设置页据此把控件置灰并标注来源（F-SET-01 锁标识） */
  locks(): PolicyLock[] {
    const document = this.#document;
    if (document === null) return [];
    const now = this.#clock.now();
    return this.#snapshot.filter((rule) => rule.locked).map((rule) => toLock(rule, document, now));
  }

  /**
   * 取"该键生效的规则"：**冻结快照优先**，索引只在快照没有该键时兜底。
   * 快照优先意味着索引被改写（漏报一条真锁）不会导致"当作没有策略"；
   * 索引兜底意味着有人往索引塞一条 `locked: true` 的假规则时，结果是多锁一项而不是少锁一项。
   * 两个方向都不会让锁定项变得可写（spec/34 F-SET-06 判据一）。
   */
  #ruleOf(key: string): EnterprisePolicyRule | undefined {
    return findInSnapshot(this.#snapshot, key) ?? this.#rules.get(key);
  }

  /** 索引与快照不一致时的裁决原因：未登记键沿用「策略键未登记」，已登记键指向状态被篡改 */
  #tamperReason(key: string, authoritative: EnterprisePolicyRule | undefined): string {
    if (authoritative === undefined && findPolicyKeySpec(key) === null) return '策略键未登记';
    return '策略索引与生效文档不一致';
  }

  /** 仅当该键被声明为锁定时返回锁；未安装策略时返回 null */
  lockFor(key: string): PolicyLock | null {
    const document = this.#document;
    const rule = this.#ruleOf(key);
    if (document === null || rule === undefined || !rule.locked) return null;
    return toLock(rule, document, this.#clock.now());
  }

  /**
   * 解析"本地想写的值"在该键上的最终结果。
   * 比较器缺失（纯锁键）却走到这里说明文档绕过 schema（如直接构造索引）⇒ 判不可解，拒绝。
   */
  resolve(key: string, localValue: PolicyValue): LockedSettingResolution {
    const indexed = this.#rules.get(key);
    const authoritative = findInSnapshot(this.#snapshot, key);
    if (indexed !== undefined && indexed !== authoritative) {
      return {
        status: 'unresolved',
        value: null,
        lock: null,
        reason: this.#tamperReason(key, authoritative),
      };
    }
    const document = this.#document;
    if (document === null || authoritative === undefined) {
      return { status: 'local', value: localValue, lock: null };
    }
    return this.#decide(document, authoritative, key, localValue);
  }

  /** 单键裁决：锁定即拒（判据一），未锁定才比严格序（判据二），比不出来一律拒 */
  #decide(
    document: EnterprisePolicyDocument,
    rule: EnterprisePolicyRule,
    key: string,
    localValue: PolicyValue,
  ): LockedSettingResolution {
    const lock = toLock(rule, document, this.#clock.now());
    if (rule.locked) return { status: 'denied', value: null, lock };
    const spec = findPolicyKeySpec(key);
    if (spec === null) {
      return { status: 'unresolved', value: null, lock, reason: '策略键未登记' };
    }
    if (spec.comparator === null) {
      return { status: 'unresolved', value: null, lock, reason: '纯锁键不参与取值比较' };
    }
    const verdict = compareStrictness(spec.comparator, rule.value, localValue);
    if (verdict === 'incomparable') {
      return { status: 'unresolved', value: null, lock, reason: '本地值与企业值无法比较严格性' };
    }
    if (verdict === 'policy-stricter') return { status: 'policy', value: rule.value, lock };
    return { status: 'local', value: localValue, lock };
  }

  /** 判据一的执行点：锁定项一律抛错，调用方不得捕获后继续写 */
  assertWritable(key: string): void {
    const lock = this.lockFor(key);
    if (lock === null) return;
    throw new SettingsError(
      'SETTINGS-POLICY-LOCKED',
      `「${lock.label}」由组织策略锁定，本地不可修改`,
    );
  }

  async #verify(document: EnterprisePolicyDocument): Promise<void> {
    const signature = document.signature;
    if (signature === undefined) {
      if (this.#trustUnsigned) return;
      throw new SettingsError(
        'SETTINGS-POLICY-UNSIGNED',
        '企业策略文档未签名，且装配方未声明可信任来源',
      );
    }
    if (this.#verifier === null) {
      throw new SettingsError('SETTINGS-POLICY-UNVERIFIED', '企业策略带签名但未注入校验器');
    }
    const ok = await this.#verifier(document);
    if (!ok) {
      throw new SettingsError('SETTINGS-POLICY-SIGNATURE-INVALID', '企业策略签名校验不通过');
    }
  }
}

/**
 * 冻结本类方法表：`#` 挡住的是实例状态，挡不住 `Engine.prototype.lockFor = () => null`
 * 这种"把守卫问句改成恒假"的改写——改写后 store 会拿到"没有锁"的答复，判据一当场失效。
 * 冻结后同 realm 代码改方法要么抛 TypeError（严格模式），要么静默无效，两种都不会放行写入。
 *
 * **封不住的边界（如实登记，不宣称已封堵）**：同 realm 代码改写内在对象
 * （`Map.prototype.get` / `Array.prototype.filter` / `Object.freeze` 本身）无法从类内部防御，
 * 那属于"进程内已存在任意代码执行"的前提，只能靠进程边界（extension-host 的能力代理）解决；
 * 本类的兜底姿态是 fail-closed——索引被污染时判不可解（`resolve`），绝不判"没有策略所以放行"。
 */
Object.freeze(EnterprisePolicyEngine.prototype);
