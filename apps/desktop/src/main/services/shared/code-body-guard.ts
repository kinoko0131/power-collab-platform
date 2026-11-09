/**
 * 代码正文剥离：日志写入、诊断包生成、异常序列化三个出口的「正文级」脱敏引擎。
 *
 * 规范依据：AGENTS.md §0「代码默认不出内网」、§4.7（日志禁止打印文件内容）、§7 红线 2；
 * spec/34 §3.2 F-HLP-02「诊断包密钥/令牌/代码正文命中 0」；prd/03 NFR-OBS-08。
 * 规则表（受保护片段/硬证据/灰区信号/阈值）拆到 `code-body-signals.ts`，本文件只保留流程。
 *
 * 为什么不是「在凭证脱敏里再加几条正则」：
 * 1) 凭证脱敏是「形态匹配」（sk-/Bearer/键值/长随机串），代码正文是「类别判定」——
 *    把 `monthlyWage` 这类标识符写进黑名单，换一个变量名即失效；判定对象必须是
 *    「这一段文字是不是一条语句」；
 * 2) 诊断包存在的意义是可排障，整段清空 message 只会让用例变绿而产品变残：这里只剥离
 *    语句体，保留错误类型、函数名、栈帧形态、文件基名与既有脱敏标记。取舍是明确的——
 *    「保留结构 + 剥离语句体」比「整段摇掉」多一套切分与递归判定，但诊断包依旧能定位问题；
 * 3) fail-closed：灰区（信号不足以定性、但落在括号体内或同一条消息已有代码证据）按
 *    「可能是正文」处理并脱敏——宁可少一段上下文，也不让业务源码出内网。
 *
 * 覆盖面：JS/TS、Python、Java/C#、Go/Rust/C、SQL、Shell、PHP/Ruby 的语句与栈帧形态，
 * 以及括号内的 YAML/JSON 配置映射体（`键: 标量` 序列，见 FLOW_MAPPING_BODY）；
 * 标识符按 Unicode 字母/数字取类（不用 ASCII-only 的 `\w`），避免中文标识符绕过。
 *
 * 流程：掩码受保护片段 → 按掩码位切块 → 块内按语句终止符切段 → 逐段判定 →
 * 命中的段只剥括号体内部（骨架不是正文时）→ 用 `[REDACTED](code N)` 回填原长度。
 *
 * 作者：Sam（@sam）
 */
import {
  CODE_SCORE,
  FLOW_MAPPING_BODY,
  FRAME_SHELL,
  GRAY_SCORE,
  GRAY_SKIP_PATTERNS,
  HARD_CODE_PATTERNS,
  MASK_CHAR,
  MAPPING_PAIR_RUN,
  MAPPING_REGION,
  MIN_CODE_SPAN,
  PROTECTED_PATTERNS,
  REDACTED_MARK,
  SOFT_SIGNALS,
} from './code-body-signals.js';

interface Span {
  readonly start: number;
  readonly end: number;
  /** 该片段起点所处的括号嵌套深度 */
  readonly depth: number;
  /**
   * 是否位于括号体内：灰区 fail-closed 的判据之一。
   * 掩码把一条语句切成几块、递归进入括号体之后，「在括号里」这个事实都必须继续成立，
   * 否则残留碎片会因深度丢失而退回「保留」分支。
   */
  readonly bracket: boolean;
}

/** 长度不变的掩码：受保护片段替换为 MASK_CHAR，索引与原串一致，剥离时可直接用原串切片 */
function maskProtected(text: string): string {
  if (text.length === 0) return text;
  const flags = new Uint8Array(text.length);
  for (const pattern of PROTECTED_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      const stop = Math.min(start + match[0].length, flags.length);
      for (let i = start; i < stop; i += 1) flags[i] = 1;
    }
  }
  let masked = '';
  for (let i = 0; i < text.length; i += 1) {
    // charAt 而非 text[i]：越界读在 strict + noUncheckedIndexedAccess 下是 string，不是 undefined
    masked += flags[i] === 1 ? MASK_CHAR : text.charAt(i);
  }
  return masked;
}

function isHardCode(masked: string): boolean {
  return HARD_CODE_PATTERNS.some((pattern) => pattern.test(masked));
}

function softScore(masked: string): number {
  let score = 0;
  for (const { pattern, weight } of SOFT_SIGNALS) {
    if (pattern.test(masked)) score += weight;
  }
  return score;
}

/**
 * 单段判定。
 *
 * `inBracket`/`evidence` 只放大灰区：硬证据与 ≥CODE_SCORE 是确定正文；灰区（信号不足以定性）
 * 只有在「落在括号体内」或「同一条消息已出现代码证据」时才连带脱敏——这两处正是日志粘贴
 * 源码的典型位置，其余情况保留，避免摇掉可排障信息。
 */
function isCodeText(masked: string, context: { inBracket: boolean; evidence: boolean }): boolean {
  // 硬证据排在长度保护之前：`x=1+2;` 这类压缩语句很短，但仍是正文，
  // 用「太短不像正文」放过它就是给绕过留口子；反过来枚举值/ID 不会命中硬证据，不受影响。
  if (isHardCode(masked)) return true;
  // 括号包住的「键: 标量」映射体（YAML flow mapping / JSON 对象字面量）与硬证据同级：
  // 它既没有分号也没有 `=`，靠语句终止符那条路永远判不到，而薪资基数、奖金系数这类
  // 业务配置值正是外发诊断包的禁止项，所以排在长度保护之前（`{a: 1, b: 2}` 只有 12 字符）。
  // 区分「配置体」与「句子里带冒号」靠的是整段形状，不靠词表（判据三条约束见
  // code-body-signals.ts 的 FLOW_MAPPING_BODY 注释）：必须「开括号 + ≥2 组 `键:无空白标量`
  // + 紧邻闭合括号」，于是 `Reason: timeout after 30s`、`(note: see spec/34)` 与
  // `(reason: connection refused, retry: 3, host: …)` 都不会命中。
  // 已知上界（不扩大触发面换取「0 命中」）：括号内含多词值的映射体
  // （`{note: salary policy v2, rate: 0.25}`）与括号外裸写的 `a: 1, b: 2` 仍会保留——
  // 一旦放宽到这两类，同形的运维散文就会一起被摇掉。
  if (FLOW_MAPPING_BODY.test(masked)) return true;
  // 递归进括号体后文本里已无开闭括号：整段就是 `键: 标量` 序列时继续按正文处理。
  // 只在 inBracket 内启用——缺它 `load profile {tier: gold, quota: 200}` 会走「整段兜底剥离」，
  // 把 `load profile` 前缀一起摇掉；放宽到括号外裸写形态则与散文同形，会大面积误伤。
  if (context.inBracket && MAPPING_PAIR_RUN.test(masked)) return true;
  // 括号体内残留语句终止符 + 同一条消息已有硬证据 ⇒ 这是被掩码切碎的另一条语句，
  // 按正文处理，长度不参与判定（`/usr/bin/bash: line 7: <语句>; <语句>` 的绕过点）。
  const failClosedFragment = context.inBracket && context.evidence && masked.includes(';');
  if (masked.length < MIN_CODE_SPAN) return failClosedFragment;
  const score = softScore(masked);
  if (score >= CODE_SCORE) return true;
  // 帧行形状优先豁免：括号体内的语句由递归判定处理，不在这里整段吃掉
  if (GRAY_SKIP_PATTERNS.some((pattern) => pattern.test(masked))) return false;
  return score < GRAY_SCORE ? failClosedFragment : context.inBracket || context.evidence;
}

/** 括号深度增量：越界读（noUncheckedIndexedAccess 下的 `string | undefined`）与中性字符同样算 0 */
function bracketDelta(ch: string | undefined): number {
  if (ch === '(' || ch === '{') return 1;
  if (ch === ')' || ch === '}') return -1;
  return 0;
}

/**
 * 掩码位是剥离屏障：把文本切成不含掩码的连续块（路径/时间戳/既有脱敏标记自成一块）。
 *
 * 每块携带「进入时的括号深度与括号标志」：路径与指标会把一条语句切成几块
 * （`at run (/usr/bin/bash: line 7: export W=${BASE}*113; echo $W)`），若丢掉这个事实，
 * 括号内的 `;` 会被当成语句边界，残留块因太短而漏判——那是绕过点，不是取舍。
 */
function splitMaskBlocks(masked: string): Span[] {
  const blocks: Span[] = [];
  let depth = 0;
  let start = 0;
  let open = false;
  let blockDepth = 0;
  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === MASK_CHAR) {
      if (open) {
        blocks.push({ start, end: i, depth: blockDepth, bracket: blockDepth > 0 });
        open = false;
      }
      continue;
    }
    if (!open) {
      open = true;
      start = i;
      blockDepth = depth;
    }
    depth = Math.max(0, depth + bracketDelta(ch));
  }
  if (open) blocks.push({ start, end: masked.length, depth: blockDepth, bracket: blockDepth > 0 });
  return blocks;
}

/** 语句切分：`;` 归属语句（终止符本身是判定证据），换行只作分隔；括号内的终止符不参与切分 */
function splitStatements(masked: string, scope: Span): Span[] {
  const spans: Span[] = [];
  let depth = scope.depth;
  let start = scope.start;
  let spanDepth = scope.depth;
  const push = (end: number): void => {
    if (end <= start || masked.slice(start, end).trim() === '') return;
    spans.push({ start, end, depth: spanDepth, bracket: scope.bracket || spanDepth > 0 });
  };
  for (let i = scope.start; i < scope.end; i += 1) {
    const ch = masked[i];
    const delta = bracketDelta(ch);
    if (delta !== 0) {
      depth = Math.max(0, depth + delta);
      continue;
    }
    if (depth === 0 && (ch === ';' || ch === '\n')) {
      push(ch === ';' ? i + 1 : i);
      start = i + 1;
      spanDepth = depth;
    }
  }
  push(scope.end);
  return spans;
}

/** 区间内的最外层括号体（返回其内部区间）；嵌套部分交给递归处理 */
function outerGroupBodies(masked: string, from: number, to: number, baseDepth: number): Span[] {
  const bodies: Span[] = [];
  let depth = baseDepth;
  let openAt = 0;
  let open = false;
  for (let i = from; i < to; i += 1) {
    const ch = masked[i];
    if (ch === '(' || ch === '{') {
      if (depth === baseDepth) {
        openAt = i + 1;
        open = true;
      }
      depth += 1;
    } else if (ch === ')' || ch === '}') {
      if (depth <= baseDepth) {
        // 属于区间之外的闭合括号（语句被掩码切碎的另一半）：只调深度，不产出括号体
        depth = Math.max(0, depth - 1);
        continue;
      }
      depth -= 1;
      if (depth === baseDepth && open && i > openAt) {
        bodies.push({ start: openAt, end: i, depth: baseDepth, bracket: true });
        open = false;
      }
    }
  }
  return bodies;
}

/** 骨架：去掉最外层括号体后剩下的部分（用空格拼接，防止两侧文本拼出新的假信号） */
function skeletonOf(masked: string, region: Span, bodies: readonly Span[]): string {
  let output = '';
  let cursor = region.start;
  for (const body of bodies) {
    output += masked.slice(cursor, body.start) + ' ';
    cursor = body.end;
  }
  return output + masked.slice(cursor, region.end);
}

/** 帧名前缀（`  at ` 到第一个左括号之间）自身是否为语句：`at a = b * c (…)` 是正文不是结构 */
function isFramePrefixCode(text: string): boolean {
  const open = text.indexOf('(');
  return open > 0 && isCodeText(text.slice(0, open), { inBracket: false, evidence: false });
}

/**
 * 选出一个语句段里应当剥离的区间。
 *
 * 关键取舍：若「骨架（错误类型 + 函数名 + 括号）」本身不是正文，就只递归剥离括号体内部，
 * 这样 `TypeError at compute (<语句体>)` 只丢语句体；若骨架也是正文（整段都是代码，
 * 或压缩语句），就整段剥离——fail-closed，不给残留源码留缝。
 * 栈帧行另走一条支路：只要帧名前缀不是语句，就只处理括号体，绝不整行剥离，
 * 否则 `at Array.forEach (<anonymous>)` 这类定位信息会被摇掉。
 */
function pickRegion(masked: string, region: Span, evidence: boolean): Span[] {
  const text = masked.slice(region.start, region.end);
  if (!isCodeText(text, { inBracket: region.bracket, evidence })) return [];
  const bodies = outerGroupBodies(masked, region.start, region.end, region.depth);
  if (bodies.length === 0) return [region];
  // 整段本身就是一个配置映射体（`键: 标量` / `键: {…}`）时按整段剥离：
  // 只递归剥最内层会把 `payroll: {` 这类业务字段名与花括号留在外发文本里。
  if (MAPPING_REGION.test(text)) return [region];
  if (FRAME_SHELL.test(text) && !isFramePrefixCode(text)) {
    return selectRanges(masked, bodies, evidence);
  }
  if (isCodeText(skeletonOf(masked, region, bodies), { inBracket: false, evidence: false })) {
    return [region];
  }
  const inner = selectRanges(masked, bodies, evidence);
  // 括号体单独看都不像正文，但整段确实命中硬证据：按整段处理，不给绕过留口子
  return inner.length > 0 ? inner : [region];
}

function selectRanges(masked: string, scopes: readonly Span[], evidence: boolean): Span[] {
  const picked: Span[] = [];
  for (const scope of scopes) {
    for (const region of splitStatements(masked, scope)) {
      picked.push(...pickRegion(masked, region, evidence));
    }
  }
  return picked;
}

/** 正文标记：保留 `[REDACTED]` 字面量（外发检查与既有测试以此为脱敏证据），附带原长度便于定位 */
function codeMarker(length: number): string {
  return `${REDACTED_MARK}(code ${length})`;
}

/**
 * 从文本中剥离代码正文，保留可诊断结构（错误类型、函数名、栈帧、文件基名、行列号）。
 *
 * 幂等：产出只含 `[REDACTED](code N)`，标记本身既是受保护片段又是剥离屏障，
 * 重复调用结果不变。
 */
export function stripCodeBodies(input: string): string {
  // 快路径：不含任何语法标点的文本（纯中文描述、枚举值、ID）不可能是语句体
  if (!/[[\]{}()=;:/&|+*\-<>!?~$%`'"\\]/u.test(input)) return input;
  const masked = maskProtected(input);
  const evidence = isHardCode(masked);
  const ranges = selectRanges(masked, splitMaskBlocks(masked), evidence);
  if (ranges.length === 0) return input;
  let output = '';
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue;
    output += input.slice(cursor, range.start) + codeMarker(range.end - range.start);
    cursor = range.end;
  }
  return output + input.slice(cursor);
}
