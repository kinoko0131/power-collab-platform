/**
 * 代码正文判定的规则表：受保护片段、硬证据、灰区信号与阈值。
 *
 * 与 `code-body-guard.ts`（判定引擎）分开的原因：单文件 ≤400 行的仓库约束，
 * 也为了让「规则」与「流程」各自可以被独立评审——规则是会被反复增补的部分，
 * 流程是稳定部分；新增一种语言形态只需要改这张表，不需要动切分/递归逻辑。
 *
 * 判定的是「这一段文字是不是一条语句」这个类别，不是标识符黑名单：
 * 换变量名、换语言、把正文放进另一个字段都不影响结论（见 code-body-guard.test.ts 的绕过用例）。
 *
 * 作者：Sam（@sam）
 */

/** 掩码占位符：既不属于 `\p{L}`/`\p{N}`，也不是运算符，落在掩码位上不贡献任何信号 */
export const MASK_CHAR = '\u0000';
/** 凭证脱敏留下的标记；正文剥离复用同一字面量，保证既有「含 [REDACTED]」判定继续成立 */
export const REDACTED_MARK = '[REDACTED]';

/**
 * 点分形态白名单：只有这些后缀算「主机名/文件名」并受到保护。
 *
 * 为什么按后缀而不是任意点分串：`api.deepseek.com`、`payroll.ts` 是日志里最常见的点分串，
 * 而 `rows.map`、`console.log`、`System.out.println`、`pkg.mod.Func` 同样常见且本身就是代码。
 * 一律掩码会把代码切碎到判不出来（放过正文），一律不掩码会把域名当正文（摇掉诊断信息），
 * 所以按「后缀是 TLD 还是源码扩展名」这条可判定的类别收口。
 */
const DOTTED_SUFFIX = String.raw`(?:com|cn|net|org|gov|edu|mil|io|co|dev|app|intranet|local|internal|test|example|invalid|localhost|ts|tsx|mts|cts|js|jsx|mjs|cjs|json|py|java|kt|kts|scala|go|rs|c|h|cc|cpp|hpp|cs|fs|vb|php|rb|pl|lua|swift|m|mm|sh|bash|zsh|fish|bat|ps1|sql|yaml|yml|toml|ini|conf|cfg|env|md|rst|txt|log|xml|html|htm|vue|svelte|css|scss|less|lock|proto|graphql|jar|war|class|dll|so|dylib|exe|bak)`;

/** Unicode 感知的标识符片段：中文/假名/西里尔标识符同样计入，不给「换语言就绕过」留口子 */
const ID = String.raw`[\p{L}\p{N}_$][\p{L}\p{N}_$]*`;

/**
 * 受保护片段：判定前一律掩码，并且成为剥离的屏障（剥离区间不得跨越它们）。
 *
 * 为什么先掩码再判定：URL、路径、主机名/文件基名、UUID、时间戳、带单位指标与本仓库错误码
 * 在日志里大量出现，且都带 `.` `/` `:` `-` 这类「像代码」的标点。不先摘掉它们，任何按
 * 标点密度或成员链做的判定都会退化成「把正常诊断信息当正文」。摘掉后它们原样保留，
 * 也保证已经被凭证规则处理过的 `[REDACTED]` 不会被正文规则二次吞掉（否则诊断包会
 * 失去「此处确已脱敏」的可见证据）。
 */
export const PROTECTED_PATTERNS: readonly RegExp[] = [
  // 既有脱敏标记（含本模块产出的正文标记）——保证重复调用结果不变
  /\[REDACTED\](?:\(code \d+\))?/gu,
  // 协议 URL（凭证脱敏已先剥掉查询串）
  /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>`]*/gu,
  // 邮箱：避免 `@` 被当作装饰器信号
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu,
  // POSIX/Windows 路径、包名斜杠链（栈帧里的 file 部分）
  // 斜杠后必须有内容才算路径：`base / rate` 里的除号若被当路径掩码，会把一条语句截断成
  // 「括号不配对」的碎块，导致语句体判定失效（Python 除法语句的绕过点）。
  /(?:[A-Za-z]:[\\/]|~\/|\.\/)[^\s"'`()]+|\/[^\s"'`()]+|[^\s"'`():;]+\/[^\s"'`()]+/gu,
  // `file:line:col` 定位串（含 node 内部模块形态）
  /[A-Za-z][\w+.-]*(?::[\w./-]+)+:\d+(?::\d+)?/gu,
  // 主机名与源码文件名：只在后缀落在白名单内时保护，成员链不受影响；
  // 紧跟左括号/方括号的点分串是「调用」而不是文件（`console.log(a)`），
  // 把它当文件名保护起来就等于给日志里的语句体留了免检通道。
  new RegExp(`[A-Za-z][\\w-]*(?:\\.[\\w-]+)*\\.(?:${DOTTED_SUFFIX})(?![\\w-])(?!\\s*[([])`, 'giu'),
  // UUID 与其派生 ID
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu,
  // ISO 时间戳
  /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?/gu,
  // 本仓库错误码与需求编号
  /ASTER-[A-Z0-9-]+/gu,
  // 带量纲的数值：只掩「数字+单位」这种指标形态，裸数字不参与——否则
  // `x=1+2;` 的终止符会被切成两截语句碎片，赋值判定失效（长度保护绕过点）。
  /\d+(?:\.\d+)?(?:ms|min|h|MB|KB|GB|%|s|B)(?![\w-])/giu,
];

/**
 * 硬证据：出现即可判定为语句体，不进入灰区。
 *
 * 只收自然语言与紧凑 k=v 日志几乎不会出现的构造，避免把「no available worker found for
 * queue (size=20)」这类运维句子误判——控制流一律要求关键字后紧跟括号、或以 `:`/`{` 收尾。
 */
export const HARD_CODE_PATTERNS: readonly RegExp[] = [
  // 语言专属运算符与模板/注释定界符
  /=>|->|::|:=|\|\||\?\?|===|!==|\*\*|\+=|-=|\*=|%=|\$\{|#\{|<!--|^\s*#!|\(\s*\)\s*\(/u,
  /&&|\/\*|\*\/|"""|'''|@\{/u,
  // `标识符 …= 表达式 ;|)`：空格赋值或压缩赋值带运算符，语句终止符是决定性证据
  new RegExp(`(?:^|[\\s({;])${ID}[^=\\n;()]{0,40}(?:=\\s|\\s=\\s)[^\\n;()]{0,120}[;)]`, 'u'),
  new RegExp(`(?:^|[\\s({;])${ID}\\s*=\\s*[^=;\\s()]{1,40}[*+\\-/%^][^=;\\n()]{0,80}[;)]`, 'u'),
  // 函数/方法声明（脚本语言）与 C/Java 风格签名 `类型 名(参数)`
  new RegExp(`(?:^|\\s|;)\\s*(?:def|func|fn|function|sub|proc|lambda)\\s+${ID}\\s*\\(`, 'u'),
  new RegExp(
    `\\b(?:int|long|float|double|bool|boolean|char|String|void|uint|size_t)\\s+${ID}\\s*\\(`,
    'u',
  ),
  // 类型/模块声明：修饰词必须紧贴关键字，不让 `error for class X` 这类散文拼成声明
  new RegExp(`(?:^|\\s)[a-z@$]*(?:class|interface|struct|enum|trait|impl)\\s+${ID}\\s*[({:]`, 'u'),
  // 声明式赋值（const/let/静态类型修饰词 + 标识符 + 赋值）
  new RegExp(
    `(?:^|[\\s;({])(?:export\\s+)?(?:const|let|var|val|static|final|public|private|protected|volatile|unsigned)\\s+${ID}\\s*=`,
    'u',
  ),
  // 强类型语言的可执行语句：`return 变量 * 变量` / `print(变量 * 变量)`
  new RegExp(
    `(?:^[ \\t]*|[\\s(;{])(?:return|print|println|printf|echo|assert|raise)\\s*\\(?${ID}\\s*[*+\\-/]`,
    'u',
  ),
  // 段首语句关键字：源码是按行粘贴的，`return total` 这种行首关键字本身就是语句。
  // 只认小写形式——英文散文句子通常首字母大写，日志里的裸关键字基本都是源码。
  new RegExp(
    `(?:^|[\\s;({])[\\t ]*(?:return|throw|raise|yield|await|assert|exit|die|local|echo|printf?|println?)\\s+${ID}`,
    'u',
  ),
  // 三项以上的算术链：`base * coefficient + overtimeHours * rate` 没有关键字也没有赋值，
  // 但 ASCII 标识符被运算符串成 3 项以上，只可能是表达式正文。操作数刻意只认 ASCII：
  // 中文业务散文写"乘以/加上"，电话号与版本号里运算符两侧没有空格，都不会命中这条。
  /(?:[A-Za-z0-9_.)\]]+\s+[*+\-/]\s+){2,}[A-Za-z0-9_.(]+/u,
  // C 风格控制语句（关键字后紧跟括号）与 Python/Ruby 冒号收尾
  /(?:^|[\s(;])(?:if|elif|elsif|while|switch|match|catch)\s*\(/u,
  /\bfor\s*\(\s*[^;\n]{0,60};\s*[^;\n]{0,60};/u,
  /\bfor\s+[^\n]{0,40}\sin\s+[^\n]{0,40}[([]/u,
  /(?:^|[\s;{])(?:if|elif|elsif|while|for)\s+[^\n]{1,80}:\s*$/mu,
  /(?:^|[\s;}])\s*(?:else|try|do)\s*\{/u,
  // SQL：成对出现的大写关键字才算语句，小写 `from`/`where` 这类散文词不算
  /SELECT[\s\S]{0,80}?\bFROM\b|INSERT\s+INTO|UPDATE[\s\S]{0,60}?\bSET\b|DELETE\s+FROM|GRANT[\s\S]{0,40}?\bTO\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE)/iu,
  // 模板字符串与格式占位符
  /%[sd]\b|`[^`\n]{4,}`/u,
];

/**
 * 映射体（YAML flow mapping / JSON 对象字面量 / 括号内的 `key: value` 配置摘要）。
 *
 * 为什么单独成一条结构判据，而不是往硬证据里再加几条「像配置」的正则：
 * 这类正文既没有分号也没有 `=`，靠语句终止符与赋值符号的硬证据永远判不到
 * （`bad config (payroll: {base: 30000, bonusRate: 0.25})` 整条穿过的原因），
 * 而薪资基数、奖金系数这类业务配置值恰恰是最不该进外发诊断包的东西。
 *
 * 判的是「括号里整段都是 `键: 标量` 序列」这个结构，不是键名黑名单：
 * 换 `payroll` 为任意字段名照命中；三条约束共同把散文挡在门外——
 * 1) 必须被 `(`/`[`/`{` 与对应闭合符**整段包住**，且紧邻闭合符前不能再有别的词：
 *    「一句话里带冒号」（`Reason: timeout after 30s`、`(note: see spec/34)`）
 *    的冒号两侧是自然语言，凑不出「开括号 + 键 + 闭合符」的整段形状；
 * 2) 值必须是**无空白的标量**（数字/带单位数字/裸词/引号串）：散文的值是短语
 *    （`(reason: connection refused, retry: 3, host: …)` 里 `connection refused` 含空格，
 *    第一段就断链），因此这类日志句不会被判成配置体；代价是 `{note: salary policy v2}`
 *    这种「值里带空格的映射」同样封不住，属已知边界，写在 guard 的注释里；
 * 3) 至少 2 个成对项，且键必须以字母/`_`/`$` 开头：`(12:30, 13:45)` 这类时间范围
 *    不会被当成两个配置项。
 *
 * 与「保留」一侧的分界：`config summary {mode=encrypted_file, retry=3, window=60s}` 用
 * logfmt 的紧凑 `k=v`，是运维摘要不是源码；YAML/JSON 的 `k: v` 才是配置正文，
 * 所以本判据只认 ASCII 冒号形态，`=` 形态一律不参与（全角「：」同样不命中，中文散文安全）。
 * URL、路径、`file:line:col`、主机名、时间戳已在 PROTECTED_PATTERNS 里被掩码成
 * 控制字符，标量类取不到它们，因此 `(host: db.internal, port: 5432)` 只会因成对项
 * 不足或掩码断链而不命中，不会把定位信息摇掉。
 */
const MAP_KEY = String.raw`"?[\p{L}$@][\p{L}\p{N}_$@.-]*"?`;
const MAP_SCALAR = String.raw`(?:-?\d+(?:\.\d+)?[\p{L}%]{0,4}|"[^"\n]{0,60}"|'[^'\n]{0,60}'|[\p{L}$@][\p{L}\p{N}_$@.+-]{0,40})`;
const MAP_PAIR = String.raw`(?:${MAP_KEY}\s*:\s*${MAP_SCALAR}\s*)`;

/** 括号体内的映射体：开括号 + ≥2 组 `键: 标量` + 闭合括号，整段无其它词 */
export const FLOW_MAPPING_BODY = new RegExp(
  String.raw`[(\[{]\s*${MAP_PAIR}(?:,\s*${MAP_PAIR})+[\])}]`,
  'u',
);

/**
 * 同一个映射体去掉外层括号后的形状：整段必须只有 `键: 标量` 序列，不容一个多余词。
 *
 * 为什么还要这一条：递归进入括号体后判定文本里已经没有开闭括号可依据，缺它的话
 * `load profile {tier: gold, quota: 200}` 会退到引擎的「整段兜底剥离」，把 `load profile`
 * 前缀一起摇掉，违反「保留可排障结构」的取舍。只在括号体内启用（引擎用 inBracket 收口）：
 * 括号外裸写的 `a: 1, b: 2` 与「一句话里带冒号」同形，放宽就会大面积误伤散文，
 * 因此那类保持不剥，是登记过的已知残留。
 */
export const MAPPING_PAIR_RUN = new RegExp(String.raw`^\s*${MAP_PAIR}(?:,\s*${MAP_PAIR})+$`, 'u');

/**
 * 「整段就是一个配置映射体」，允许值位上是嵌套的花括号体（`键: {…}`，一层即可）：
 * 用于决定剥离粒度——命中时整段剥离，而不是只剥最内层括号体。
 *
 * 为什么需要：只剥最内层会把 `payroll: {…}` 的键名与花括号留在外发诊断包里，
 * 键名（`monthlyBase`/`bonusRate` 这类）本身就是业务字段名；整段剥离后剩下的
 * 只有报错前缀与 `[REDACTED](code N)`，与 SQL/Java 语句体的既有输出形态一致。
 * 该判据只在「已被判成正文的括号体区间」上使用，且要求整段从第一个键开始、
 * 到最后一个值结束，散文句子（首词后不是冒号）取不到形状。
 */
const MAP_GROUP = String.raw`(?:\{(?:[^{}]|\{[^{}]*\})*\})`;
const MAP_ITEM = String.raw`(?:${MAP_KEY}\s*:\s*(?:${MAP_GROUP}|${MAP_SCALAR})\s*)`;

export const MAPPING_REGION = new RegExp(String.raw`^\s*(?:${MAP_ITEM}){1,}$`, 'u');

/**
 * 灰区豁免：栈帧行是「结构」而不是「正文」。
 *
 * 为什么单独列：`at Foo.bar (/srv/app/payroll.ts:12:3)` 一旦被当成正文剥掉，诊断包就失去
 * 定位能力；括号内若是语句体，会由括号段递归判定单独处理，所以这里只豁免帧行形状本身。
 */
export const GRAY_SKIP_PATTERNS: readonly RegExp[] = [
  /^[^\S\n]{2,}at\s+[^\s(][^\n()]*$/,
  /^[^\S\n]{2,}at\s+[^\s(][^\n(]*\((?:[^()]|\([^()]*\))*\)\s*$/,
];

/**
 * 栈帧行的「结构壳」：`  at Name.member (…) ` 形状。
 *
 * 为什么单独识别：V8/JVM 帧行的函数名槽位天然带成员链（`at Array.forEach (<anonymous>)`、
 * `at Object.<anonymous>`），这些链与代码信号同形；若按「命中即剥」处理，诊断包会失去定位能力。
 * 命中此形状时不整段剥离，只递归判定括号体内部；帧名前缀若自身仍是语句（如
 * `at monthlyWage = base * coefficient + bonus (…)`），照常剥离。
 */
export const FRAME_SHELL = /^[^\S\n]{2,}at\s+[^\s(][^\n(]*\((?:[^()]|\([^()]*\))*\)\s*$/;

export interface Signal {
  readonly pattern: RegExp;
  readonly weight: number;
}

/** 软信号：单条不足以定性，叠加到阈值才算正文；括号体内的灰区由 fail-closed 兜住 */
export const SOFT_SIGNALS: readonly Signal[] = [
  // 代码风格的空格赋值，区别于 `api_key=value` 紧凑 k=v
  { pattern: new RegExp(`${ID}\\s*=\\s*${ID}\\s*[*+/%-]\\s*${ID}`, 'u'), weight: 2 },
  // 运算符链：`a * b`、`a + b + c`、`a | b`（shell 管道与按位运算在日志散文里极少出现）
  { pattern: /[\p{L}\p{N}_)\]]\s*[*+\-/^|&]\s*[\p{L}\p{N}(_]/u, weight: 2 },
  { pattern: /[*+\-/^|&][\s\S]*?[*+\-/^|&]|[<>=!]=|\s[<>]=?\s/u, weight: 1 },
  { pattern: new RegExp(`${ID}\\s*\\.\\s*${ID}\\s*\\.\\s*${ID}`, 'u'), weight: 1 },
  // 标准库/宿主对象成员链：帧行的函数名槽位也会出现（`at Array.forEach`），所以只算灰区证据
  {
    pattern: new RegExp(
      `\\b(?:console|Math|JSON|Object|Array|System|fmt|process|window|document|require|__\\w+)\\s*\\.\\s*${ID}`,
      'u',
    ),
    weight: 2,
  },
  // 紧凑 k=v：日志与配置摘要的常见形态，最多 1 分
  { pattern: new RegExp(`${ID}\\s*=\\s*[^=\\s]{1,80}`, 'u'), weight: 1 },
  // 调用形态与成对括号
  { pattern: new RegExp(`${ID}\\s*[([]`, 'u'), weight: 1 },
  { pattern: /[([][^()\n]*[)\]]|\{\s*[^\s{}][^{}\n]*\s*\}/u, weight: 1 },
  // 字符串字面量与语句终止符
  { pattern: /["'`][^"'`\n]{2,}["'`]/u, weight: 1 },
  { pattern: /;/u, weight: 1 },
  // 行注释 `// …`：带 scheme 的 URL 已在受保护区掩掉，剩下的裸 `//` 基本都是源码注释
  { pattern: /(^|[\s:;])\/\/[ \t]*\S/u, weight: 2 },
  // 语言关键字（未构成硬证据时的补充信号；大写形式避免与英文散文撞词）
  {
    pattern:
      /(?:^|[\s;({])(?:export|import|module|namespace|package|await|async|yield|typeof|instanceof|BEGIN|END|THEN|ELSE|DO|DONE|FI|SELECT|FROM|WHERE|JOIN|SET|VALUES)(\s|$)/u,
    weight: 2,
  },
];

/** 判定阈值：≥CODE_SCORE 直接定性；≥GRAY_SCORE 且落在括号体/已有代码证据的上下文里按正文处理 */
export const CODE_SCORE = 4;
export const GRAY_SCORE = 2;

/**
 * 长度保护：短串多半是枚举值、ID 与数值，不参与灰区判定。
 * 只对「既没有硬证据、也不在被污染的括号体内」的片段生效，避免 `x=1+2;` 这类压缩语句漏出。
 */
export const MIN_CODE_SPAN = 12;
