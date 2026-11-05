/**
 * 策略严格序：判定「企业值」与「本地值」谁更严格（spec/34 F-SET-06 判据二、spec/12 §7.2）。
 *
 * 为什么不简单地"一律取企业值"：spec/12 §7.2 的口径是「企业策略可加严，不可放宽」。
 * 取企业值会把本地更保守的配置反向放开（例如本地遥测已关、企业只要求"受限"）；
 * 取本地值则企业治理失效。所以必须给出一条**可判定的偏序**，并对"判不出来"显式 fail-closed。
 *
 * 定序来源（逐条对应 spec/45 §8.2 的策略类型，不引入表外口径）：
 * - `subset`（允许集，如 `egress.allow`）：放行更少的一方更严格 ⇒ A ⊆ B 时 A 更严格。
 *   两侧互不包含时**不可比**——此时没有任何一方"更严格"，只能拒绝写入（不能猜）。
 * - `superset`（禁止集，如 `command.deny`）：拒得更多的一方更严格 ⇒ A ⊇ B 时 A 更严格。
 * - `enum`（危险度序）：按登记表声明的序位比较，序位小者更严格。
 *   序位由策略键登记表给出，不是字符串字典序——字典序会让 `confidential` < `secret`
 *   这类巧合被误当成密级高低。取值不在序位表内同样判不可比。
 * - `min`（数值上界，如 `offline.graceHours`）：数值小的一方允许得更少 ⇒ 更严格。
 *   只用于"上界型"键；下界型键当前无消费方，故不实现（不预留未用抽象）。
 * - `boolean`（开关）：由登记表声明 true/false 哪个方向是保守侧。
 *   例如 `model.endpoint.allowCustom` 的 false 更严格（能力更少），而
 *   `requireApproval` 类键的 true 更严格——方向必须由键自己声明，不能全局假定。
 *
 * 作者：Sam（@sam）
 */

export type PolicyValue = string | number | boolean | readonly string[];

export type StrictnessVerdict = 'policy-stricter' | 'local-stricter' | 'equal' | 'incomparable';

export type PolicyComparator =
  | { readonly kind: 'subset' }
  | { readonly kind: 'superset' }
  | { readonly kind: 'enum'; readonly order: readonly string[] }
  | { readonly kind: 'min' }
  | { readonly kind: 'boolean'; readonly strictWhenTrue: boolean };

function asList(value: PolicyValue): readonly string[] | null {
  // typeof 收窄即可覆盖数组分支，不需要 as 断言：其余分支都是 primitive
  return typeof value === 'object' ? value : null;
}

/** 集合作严格序：真子集方向由 `smallerIsStricter` 决定；互不包含返回 null（不可比） */
function compareSets(
  left: readonly string[],
  right: readonly string[],
  smallerIsStricter: boolean,
): StrictnessVerdict | null {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size === b.size && [...a].every((item) => b.has(item))) return 'equal';
  const aInB = [...a].every((item) => b.has(item));
  const bInA = [...b].every((item) => a.has(item));
  // 双向都不包含：偏序不可比，交给上层 fail-closed
  if (!aInB && !bInA) return null;
  const leftIsSmaller = aInB;
  const leftIsStricter = smallerIsStricter ? leftIsSmaller : !leftIsSmaller;
  return leftIsStricter ? 'policy-stricter' : 'local-stricter';
}

function compareEnum(
  policy: PolicyValue,
  local: PolicyValue,
  order: readonly string[],
): StrictnessVerdict | null {
  if (typeof policy !== 'string' || typeof local !== 'string') return null;
  const policyRank = order.indexOf(policy);
  const localRank = order.indexOf(local);
  if (policyRank < 0 || localRank < 0) return null;
  if (policyRank === localRank) return 'equal';
  return policyRank < localRank ? 'policy-stricter' : 'local-stricter';
}

function compareMin(policy: PolicyValue, local: PolicyValue): StrictnessVerdict | null {
  if (typeof policy !== 'number' || typeof local !== 'number') return null;
  if (!Number.isFinite(policy) || !Number.isFinite(local)) return null;
  if (policy === local) return 'equal';
  return policy < local ? 'policy-stricter' : 'local-stricter';
}

function compareBoolean(
  policy: PolicyValue,
  local: PolicyValue,
  strictWhenTrue: boolean,
): StrictnessVerdict | null {
  if (typeof policy !== 'boolean' || typeof local !== 'boolean') return null;
  if (policy === local) return 'equal';
  const policyIsConservative = strictWhenTrue ? policy : !policy;
  return policyIsConservative ? 'policy-stricter' : 'local-stricter';
}

/**
 * 以 `policyValue` 为第一参数、`localValue` 为第二参数比较严格度。
 * 形状不符（如 `min` 键收到字符串）一律 `incomparable`：宁可拒绝写入，
 * 也不能把"读不懂的策略"当成"没有策略"放行。
 */
export function compareStrictness(
  comparator: PolicyComparator,
  policyValue: PolicyValue,
  localValue: PolicyValue,
): StrictnessVerdict {
  switch (comparator.kind) {
    case 'subset':
    case 'superset': {
      const policy = asList(policyValue);
      const local = asList(localValue);
      if (policy === null || local === null) return 'incomparable';
      return compareSets(policy, local, comparator.kind === 'subset') ?? 'incomparable';
    }
    case 'enum':
      return compareEnum(policyValue, localValue, comparator.order) ?? 'incomparable';
    case 'min':
      return compareMin(policyValue, localValue) ?? 'incomparable';
    case 'boolean':
      return compareBoolean(policyValue, localValue, comparator.strictWhenTrue) ?? 'incomparable';
  }
}

/** 值相等判定：数组按集合语义比较，避免下发顺序造成"看起来不一样"的假冲突 */
export function samePolicyValue(left: PolicyValue, right: PolicyValue): boolean {
  const leftList = asList(left);
  const rightList = asList(right);
  if (leftList !== null || rightList !== null) {
    if (leftList === null || rightList === null) return false;
    const a = new Set(leftList);
    const b = new Set(rightList);
    return a.size === b.size && [...a].every((item) => b.has(item));
  }
  return left === right;
}
