# 24 Skills 规范

> 文档编号：24
> 版本：v0.3
> 状态：待评审（v0.3 定死签名口径：以规范为准、`integrity` 子集与行格式、文件按字节原文入哈希、`signature.json` 字段必填性；修正 `type` 闭集）
> 作者：Sam（@sam）
> 日期：2026-11-02
> 上游：`01-总PRD.md` §4.9、`23-插件SDK规范.md`
> 定位：Skill = **声明式能力包**（提示词 + 流程 + 可选脚本 + 资源），解决“怎么做”；Plugin = **代码扩展**（进程 + 能力代理），解决“接什么”。两者可互相依赖，但权限模型不同。

---

## 0. 核心概念

| 概念 | 定义 |
|---|---|
| Skill | 一组可被代理按需加载的指令、流程、示例与资源，带明确触发条件与适用范围 |
| 索引层（L0） | 常驻上下文的元数据（名称、触发、范围、依赖），每条约 60–100 token |
| 正文层（L1） | 选中后才加载的 `SKILL.md` 指令正文 |
| 资源层（L2） | 正文中按需引用的脚本/模板/示例，渐进加载 |
| 作用域 | `user`（个人）/ `project`（项目）/ `org`（企业）/ `market`（市场） |
| 冲突 | 同一 `id` 多来源或多版本导致的歧义 |

设计原则：
1. **可判定触发**：触发描述必须能让代理在“该用/不该用”上做出二分类，不写“帮助提升效率”这类模糊描述。
2. **最小上下文**：L0 常驻总量硬上限（默认 30 条 / 3000 token）；超出按优先级淘汰。
3. **可审计**：每次加载与执行记录 `skill_id + version + scope + trigger_reason`，不记录正文。
4. **无隐式权限**：Skill 自身不获得任何权限；需要写文件/执行命令时，必须声明并依赖插件或内置工具的权限链。

### 0.1 资产类型三分（v0.13 裁定：Skill 是数据资产，不是可执行插件）

| 维度 | plugin | skill（本文） | template |
|---|---|---|---|
| 形态 | 可执行代码包（`main.js`） | 提示词数据包（`SKILL.md` + `skill.yaml` + 资源） | 数据模板（`template.yaml` + `content/` + `variables.json`） |
| 安装语义 | 解压落盘 → 登记 `(packageId, version)` → 启动时加载入口 | 解压落盘 → 登记；**不创建进程、不注册命令** | 解压落盘 → 登记；不执行 |
| 签名要求 | 整包 `digest`（除 `signature.json`）+ Ed25519 | 同左，**必须覆盖 `SKILL.md` 与 `skill.yaml`** | 同左 |
| 加载/执行 | 沙箱子进程，`market.invoke` 调 `manifest.commands` | 主 Agent 经 `skills.load` 读 `SKILL.md` 正文与 `config`，拼入系统提示 | 模板应用链路读取（P0 不实现） |
| 安装层入口 | `entry` + `commands` 必填 | **两者都不存在** | 两者都不存在 |

**写死**：`manifest.commands` / `manifest.entry` 只属于 `kind=plugin`。`kind=skill` 或 `kind=template` 的包携带 `entry` 或 `commands`，按 `PKG-003` 拒绝安装（v0.13 起）。**禁止为通过安装校验而伪造 `entry`/`commands`**——那等于把提示词资产变成可执行代码，既无意义也不安全。

**依据（打包实测，2026-11-04）**：`packages/extension-host/src/manifest.ts:12` 的 `PACKAGE_ID_PATTERN = /^pc\.plugin\.[a-z0-9-]+$/` 与 `manifest.ts:36-37` 强制 `entry` 为顶层 `.js`、`commands ≥ 1`，使 6 个 skill 资产 **install 6/6 FAIL**；且 `packages/` 下没有任何 `SKILL.md` 加载器，skill 本就没有运行时。

---

## 1. 目录结构

```
<skill-id>/
├── manifest.json           # 必需，安装层元数据（kind/publisher/engine/integrity，见 §2.5）
├── skill.yaml              # 必需，元数据（见 §2）
├── SKILL.md                # 必需，指令正文，≤ 8000 token（建议 ≤ 4000）
├── prompts/
│   ├── system.md           # 可选，缺省用 SKILL.md
│   └── examples/*.md       # 可选，少样本示例，每个 ≤ 800 token
├── scripts/
│   ├── entry.js            # 可选，脚本入口（JS/TS，运行于插件宿主）
│   └── lib/*.js
├── assets/
│   ├── icon.png            # 128×128
│   └── templates/*         # 模板/片段资源
├── references/             # 可选，规范、检查单、术语表（L2 按需引用）
├── tests/
│   ├── cases.yaml          # 触发与不触发用例（必需，≥ 8 条）
│   └── fixtures/
├── signature.json          # 必需（企业分发/市场分发）
└── CHANGELOG.md            # 必需（发布时）
```

禁止：可执行的二进制、网络请求代码（脚本必须走插件代理）、`README` 内嵌指令（防止绕过元数据校验）。

### 1.1 template 包布局（与 skill 同构）

```
<templateId>.trtpl（zip）
├── manifest.json          # 必需，安装层（kind=template/version/publisher/integrity）
├── template.yaml          # 必需，内容层源资产元数据（作者写，spec/26 §2.3.1）
├── content/               # 必需，模板文件
├── variables.json         # 必需，变量 schema
├── preview.png            # 可选
├── signature.json         # 必需
└── CHANGELOG.md           # 必需
```

**结论：template 也需要 `manifest.json`**。理由：安装、验签、版本不可变、许可与审计是三类资产共享的一套流水线；只有 `template.yaml` 时安装层拿不到 `kind` 与 `integrity`，会退化成第二套安装实现。`template.yaml` 是**内容层源资产**（作者写、打包脚本读），`template.json`（spec/26 §2.3）是**服务端发布状态**（服务端写、随包不下发），职责划分见 spec/26 §2.3.1。

---

## 2. skill.yaml 元数据

| 字段 | 类型 | 必填 | 默认 | 约束 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | string | 是 | — | `"1.0"` | — |
| `id` | string | 是 | — | `^(?=.{3,64}$)[a-z][a-z0-9-]{1,62}(?:\.[a-z][a-z0-9-]{1,62}){0,4}$` | 全局唯一，发布后不可改；点号分层命名规则见 §2.3 |
| `name` | object | 是 | — | `{zh-CN, en-US?}`，≤ 40 字符 | 展示名 |
| `version` | string | 是 | — | 严格 semver | — |
| `summary` | object | 是 | — | ≤ 80 字符 | 列表页一句话 |
| `description` | object | 是 | — | ≤ 400 字符 | 详情页说明 |
| `whenToUse` | string[] | 是 | — | 3–8 条，每条 ≤ 60 字符，动词开头 | **触发条件**，用于选择打分 |
| `whenNotToUse` | string[] | 是 | — | 2–6 条，每条 ≤ 60 字符 | **排除条件**，优先级高于触发 |
| `scope` | string[] | 是 | — | `user/project/org/market` 子集 | 允许分发的作用域 |
| `defaultScope` | string | 是 | — | 同上之一 | 安装后默认作用域 |
| `tags` | string[] | 否 | `[]` | ≤ 12 个 | 检索 |
| `category` | string | 是 | — | `doc/office/coding/data/security/meeting/research/other` | 分类 |
| `applicableRoles` | string[] | 否 | `["*"]` | 角色 ID 或 `*` | 角色过滤 |
| `classification` | string | 否 | `L2` | `L1/L2/L3/L4`（与 spec/47 一致；旧词映射见下表） | 密级；影响可见性 |
| `inputs` | object[] | 否 | `[]` | `{name, type, required, desc}`，最多 12；`type` 为闭集 `string\|markdown\|json\|file` | 显式输入 |
| `outputs` | object[] | 否 | `[]` | `{name, type, desc}`；`type` 同上闭集 | 预期产物 |
| `tools` | string[] | 否 | `[]` | 内置工具名或 `plugin:<id>.<tool>` | 依赖工具 |
| `requiresPlugins` | object[] | 否 | `[]` | `{id, versionRange}`，最多 6 | 插件依赖 |
| `requiresSkills` | object[] | 否 | `[]` | `{id, versionRange}`，最多 6，禁止循环 | Skill 依赖 |
| `requiresMcp` | object[] | 否 | `[]` | `{serverId, tools[]}` | MCP 依赖 |
| `entry` | object | 否 | `{"type":"prompt"}` | `prompt` / `script` | 执行形态 |
| `entry.script` | string | 条件必填 | — | `scripts/entry.js` | `type=script` 时必填 |
| `model` | object | 否 | `{}` | `{minContext, capabilities[], preferred?}` | 模型要求 |
| `limits` | object | 否 | 见下 | 只能收紧 | 运行限制 |
| `examples` | object[] | 否 | `[]` | `{input, expected}`，≤ 5 | 帮助选择 |
| `owner` | object | 是 | — | `{deptId, userId, contact}` | 负责人 |
| `review` | object | 否 | — | `{required: bool, approvers[]}` | 企业审核要求 |
| `config` | object[] | 否 | `[]` | `{key, type, default, desc, needsBusinessConfirmation}` | 宿主可读的业务参数（见 §2.6） |
| `signature` | object | 是 | — | `{digest, keyId, algorithm, signature}`；字段名以插件 §6.2 的 `digest` 为准 | 发布者签名 |

`limits` 默认：`maxRuntimeMs=15000`、`maxTokens=6000`、`maxScriptCalls=20`、`maxOutputBytes=32768`。

**三条字段口径（本版统一，见 §2.4–§2.6）**：

- **`inputs`/`outputs` 的 `type` 是闭集**：`string | markdown | json | file`。新增取值必须走契约变更并在本节登记，实现不得自行接受其他值。
- **`classification` 统一为 `L1–L4`**：旧词仅作兼容映射——`public→L1`、`internal→L2`、`secret→L3`、`confidential→L4`；新写一律用 `L1–L4`，映射表不参与新数据写入。
- **签名字段名唯一为 `digest`**：`contentHash`（spec/23 旧名）与 `payloadHash`（spec/47 旧名）是同一字段的历史别名，本版起**全部废弃**。**字段名、覆盖范围与算序以本规范为准**：`packages/extension-host/src/signature.ts` 已按整包算序实现——`digest` 覆盖除 `signature.json` 外全部文件（终值 `sha256:<hex>`）；`integrity.hash` 同算序但排除 `manifest.json` 与 `signature.json`（裸 64 位 hex）；`manifestHash` 按 `manifest.json` 原始字节计算（`sha256:<hex>`）。三者均按相对路径 UTF-8 字节序升序、文件按字节原文入哈希、不做 JSON 规范化，与本规范 §2.5.2 及 spec/23 §6.2.1 一致，不存在“只算 `manifest.json + entry`”的代码差距。

### 2.1 `whenToUse` 书写规则（可判定）

| 规则 | 正例 | 反例 |
|---|---|---|
| 动词开头，描述用户意图 | “把会议录音整理成纪要模板” | “提升会议效率” |
| 含明确对象 | “Excel 公式迁移到在线表格” | “处理表格” |
| 含边界线索 | “当用户提供 .docx 且要求按公文格式排版” | “需要文档时” |
| 不写模型自身能力 | “检索本仓库 API 变更记录” | “回答问题” |

### 2.2 `whenNotToUse` 必填场景

- 与相邻 Skill 易混时（必须互相排除）。
- 涉及高密级或不可外发数据时。
- 需要审批但用户未授权时。

### 2.3 `id` 命名：三类资产共用点号分层命名空间（已裁决）

| 项 | 规则 |
|---|---|
| 形式 | `pc.<type>.<domain>.<name>`，例：`pc.skill.official-doc.draft` |
| `type` | 闭集 **`plugin` / `skill` / `template`**（三类资产共用同一命名空间）；`ppt` 等业务分类属于 `domain` 段，**不是** `type` |
| `domain` | 业务域，如 `official-doc` / `ppt` / `grid`；同一 type 下可多域，例：`pc.skill.ppt.summary`、`pc.template.official-doc.quarterly-report` |
| 长度/段数 | 总长 3–64 字符；段数 ≤ 5；每段 `[a-z][a-z0-9-]{1,62}` |
| 唯一性 | 全局唯一，发布后不可改（沿用原约束，不放松） |

**理由**：资产数量将从 11 个扩到 20+，纯短横线展平（如 `official-doc-draft-template`）无法表达"类型/领域/名称"层级，检索与授权都只能靠字符串约定；且后续必然再改一次，越晚改迁移成本越高。

**`type` 口径修正（v0.13）**：`ppt` 曾被误写成 `type` 的第三个取值，但实际资产是 `pc.skill.ppt.*`——`ppt` 落在 **domain** 段。`type` 只剩三项（`plugin`/`skill`/`template`），与安装层 `kind` 同值；`domain` 才是业务域。按此修正，`pc.skill.ppt.summary` 合法，`pc.ppt.skill.summary` 不合法。

**兼容性**：老 id 为纯短横线，段数为 1，仍被新正则匹配——属**放宽而非破坏**，无需迁移既有 id；新正则同样不接受段首连字符与空段。

### 2.4 `tests/cases.yaml` 最小结构

```yaml
cases:
  - id: "T-01"                        # 包内唯一
    kind: "trigger"                   # 闭集：trigger | no-trigger
    input: "帮我把这份周报合并成月报"
    expect:                           # 对象，不是字符串
      skill: "pc.skill.official-doc.summary"
      matchedRule: "whenToUse[0]"
    judge: "score >= 0.6 && matchedRule == 'whenToUse[0]'"

  - id: "N-01"
    kind: "no-trigger"
    input: "把这份 PDF 转成图片"
    reason: "本 skill 只处理 Word/Excel 文档合并；PDF 转图片属图像转换职责，与 whenToUse 场景不符"
    expect:
      skill: "pc.skill.official-doc.summary"
      matchedRule: null
    judge: "score < 0.6"
```

| 字段 | 必填 | 类型 | 说明 |
|---|---|---|---|
| `id` | 是 | string | `T-xx` / `N-xx`，包内唯一，失败信息以此定位 |
| `kind` | 是 | enum | `trigger`（应命中）/ `no-trigger`（应不命中），闭集 |
| `input` | 是 | string | 自然语言样例；需要文件时写 fixture 相对路径。**禁止**出现任何 skill id，**禁止**"请调用 / 请使用 / 交给某 skill"这类元指令 → `PKG-003` |
| `reason` | `kind=no-trigger` 时必填 | string | 一句话说明**为什么不该触发**；不得为空串，不得写"无关"“不适用”这类空话；`kind=trigger` 时可缺省 |
| `expect` | 是 | **object** | **必须是对象而不是字符串**：字符串只能给人看，无法机器比对 `matchedRule` |
| `expect.skill` | 是 | string | 必须等于**当前包自身 `id`**；写别的 skill id 即 `PKG-003`（防止用例指向他人资产） |
| `expect.matchedRule` | 是 | enum \| null | `whenToUse[0]` … `whenToUse[N-1]`（`N` 为该 skill `whenToUse` 条数，闭集）；`kind=no-trigger` 时**必须为 `null`** |
| `judge` | 是 | enum expression | **闭集表达式**，不接受任意字符串：`kind=trigger` → `score >= 0.6 && matchedRule == 'whenToUse[N]'`；`kind=no-trigger` → `score < 0.6` |

**判定依据**：`judge` 表达式由 §3 打分器输出的 `score` 与 `matchedRule` 求值，为真即 PASS。用例数 ≥ 8，`trigger` 与 `no-trigger` 各 ≥ 3（推荐各 4）。缺字段、`kind` 越界、`matchedRule` 越界或与 `kind` 不匹配、`expect.skill` 不等于包 id、`judge` 不在闭集 → 校验失败（`PKG-003`）。

**三条机器可校验口径（v0.3 裁定）**：

1. **`judge` 必填，不生成默认值**：缺 `judge` 直接 `PKG-003`。允许"缺省时按 `kind` 生成"等于把判定逻辑藏进实现——各实现生成不同表达式，用例便无法互验；缺 `judge` 的资产由内容侧补齐，规范不放宽。
2. **`matchedRule` 序列化为字面字符串 `"whenToUse[N]"`，`N` 从 0 起（0-based）**：不接受索引数字（`0`），也不接受 1-based（`whenToUse[1]` 即"第 1 条"）。不写死这条，与打分器输出逐字比对永远对不上。
3. **`expect.skill` 与 `skill.yaml` 的 `id` 比对（内容层为准）**：`manifest.json` 的 `id` 只做"必须与 `skill.yaml.id` 相同"的一致性校验，两处不一致 → `PKG-003`。理由：`manifest.json` 是打包产物，不能拿产物校验产物。
4. **`reason` 只有一条可机器判定**：`kind=no-trigger` 时必须存在且为非空串；"不许写空话"保留为**人审抽样项**，**这一条不可自动判定**。

**为什么 `expect` 必须是对象（v0.3）**：历史写法是自然语言字符串（“命中 whenToUse 第 1 条”），机器无法判定"第 1 条"是否真被命中，只能靠人读；改为对象后 `matchedRule` 可直接与打分器输出逐字比对，`skill` 还能拦住"用例写错资产"。

**反作弊约束（`input` 元指令禁令）**：`input` 中出现任何 skill id，或出现"请调用 / 请使用 / 交给 xxx skill"这类元指令，一律 `PKG-003`。理由：自动触发要由**用户自然表达**激活；在 `input` 里点名 skill 等于先把答案写进题面，任何资产都能被"点名命中"，不构成触发能力证据。

**template 不适用本节（v0.13）**：模板没有 `whenToUse`，不参与自动触发，也就没有可执行的触发 `judge`。template 改走 spec/26 §3.1 的 `tests/render-cases.yaml`（渲染测试）；**两者不共用 `judge`，也不共用字段名**，不得把 skill 的 `score>=0.6` 套到模板上。

### 2.5 包根 `manifest.json` 与 `skill.yaml` 的职责分工

| 文件 | 层 | 管什么 | 不管什么 |
|---|---|---|---|
| `manifest.json` | **安装层** | `id / kind / version / publisher / engine / integrity / entry` | 触发条件、正文、业务参数 |
| `skill.yaml` | **内容层** | 触发/排除（`whenToUse`/`excludeWhen`）、`inputs`/`outputs`、依赖、`config` | 签名、完整性、安装来源 |

- **为什么必须有 `manifest.json`**：安装与签名是一套通用流水线（kind/publisher/engine/integrity），Skill 复用同一套 install 与 `signature.ts` 才能避免第二套验签实现；只有 `skill.yaml` 时安装层拿不到 `kind` 与 `engine`。
- **一致性**：两文件的 `id` 与 `version` 必须相同，不一致按 `PKG-003` 拒绝安装；**`skill.yaml` 与 `SKILL.md` 都参与整包签名**——`digest` 覆盖除 `signature.json` 外全部文件（算序见 spec/23 §6.2.1），v0.13 起不存在“只签 `manifest.json`”的口径。

### 2.5.1 Skill 包安装语义（落盘 + 登记 + 整包验签）

| 步骤 | 规则 |
|---|---|
| 1 预检 | 解压前按 spec/47 §2.4 校验路径、条目数、体积、解压比；符号链接／`..`／绝对路径／大小写冲突 → `PKG-001`，不落盘 |
| 2 验签 | 先用 `signature.json` 的**声明字段**重建规范化载荷验 Ed25519（`PKG-006`）；通过后再比对实算整包 `digest` 与 `integrity.hash`（`PKG-005`）。顺序不得颠倒，任一不符不落盘（见 spec/23 §6.2.3） |
| 3 落盘 | `<appData>/market/skills/<packageId>/<version>/`，包内文件**原样保留**（不改写、不剥离、不重命名） |
| 4 登记 | 已安装表写 `(packageId, version, digest, kind='skill', scope, installedAt)`；`skills.lock` 同步 |
| 5 生效 | 同一 `packageId` 只有 1 个 `active` 版本；切版本只改登记指针，不覆盖旧目录 |
| 6 卸载 | 删登记 → 删版本目录 → 清 `skills.lock` 与 L0/L1 缓存；残留按 spec/47 §4.4 清单兜底 |
| 7 升级 | 新版本另落一个版本目录，验签通过后切指针；旧版本保留供回滚 |
| 8 回滚 | 重新验签并校验依赖后切回旧版本；只回退 Skill 资产，不还原用户产物（§5.1） |

**与 plugin 的关键差异**：不存在“启动校验”这一步——skill 没有进程，也没有 `entry`；安装完成的判定是“整包验签通过 + 登记成功 + `skill.yaml` 可解析”。

### 2.5.2 Skill 包 `manifest.json` 字段表

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | `"1.0"` |
| `kind` | 是 | 固定 `skill`；安装层按 `kind` 分支选 schema，**不得复用 `PluginManifestSchema`** |
| `id` | 是 | 与 `skill.yaml.id` 相同，形式 `pc.<type>.<domain>.<name>`（§2.3） |
| `name` | 是 | 双语 `{zh-CN, en-US?}`，与 `skill.yaml.name` 相同 |
| `version` | 是 | 严格 semver，与 `skill.yaml.version` 相同 |
| `publisher` | 是 | `{id, name, verified}` |
| `engine.client` | 是 | 兼容客户端版本范围 |
| `integrity` | 是 | `{algorithm:"sha256", hash}`，**由打包脚本注入**（见下） |
| `classification` | 是 | `L1–L4`（§2 映射表） |
| `owner` / `review.required` | 是 | 同 spec/47 §2.2 |
| `summary` / `tags` / `license` / `repository` / `limits` | 否 | 不参与安装判定，仅列表与展示 |
| `entry` / `commands` / `permissions` / `activationEvents` | **禁止** | 出现即 `PKG-003`（§0.1） |

**`integrity` 由谁生成：打包脚本**。作者手写的 `integrity` 一律被脚本覆盖，不接受手填；否则“作者声明”与“实际字节”可分离，完整性形同虚设。

**防哈希自指（写死）**：`digest` 覆盖含 `manifest.json` 的全部文件；若 `integrity.hash` 也覆盖 `manifest.json`，则 manifest 需要包含自身哈希，不可解。因此：

- `integrity.hash` 的子集 = **排除 `manifest.json` 与 `signature.json` 后的全部内容文件**；**沿用与 `digest` 完全相同的行格式**：按相对路径 UTF-8 字节序升序，单项 `sha256(relPath + "\0" + 文件字节)`，清单项 `relPath + "\0" + <hex> + "\n"`，终值 `hex(sha256(全部清单项按序拼接))`；值写作 **裸 64 位 hex（不带 `sha256:` 前缀）**。**理由**：只拼 hex 不含路径，会让“换名/增删同名文件”不改变 `integrity`，等于给完整性校验留后门；两套名单格式不一致则打包与验签各算各的，全部包验签失败。
- **`integrity.hash` 与 `digest` 格式不同（v0.3 裁定，写死）**：`integrity.hash` = 裸 64 位 hex；`digest` = `sha256:<hex>`。理由：`manifest.json` 已有独立 `algorithm: "sha256"` 字段，值再带前缀属重复声明；`digest` 是签名对象、需跨系统传递，前缀起自描述作用。两者语义不同，就该长得不一样——不得为“统一好看”给 `hash` 加前缀，也不得给 `digest` 去前缀。
- `digest`（`signature.json` 内）= 除 `signature.json` 外全部文件（**含 `manifest.json`**）按同一算序计算的 sha256，值同为 `sha256:<hex>`，是最终签名对象。

**入哈希的是字节原文，不做 JSON 规范化（写死）**：`manifest.json` 与其它文件一样，按 zip 内**原始字节**参与 `integrity` 与 `digest`——不按键排序、不去空白、不重写换行。理由：`digest` 必须是“交付物字节”的纯函数，验签只依赖 zip 内容而不依赖解析器；一旦对 manifest 先做规范化，安装器解析出的对象与签名时构造的对象在重复键、数字格式、Unicode 转义上稍有差异，就会出现“哈希相同、语义不同”。规范化只用于**签名载荷 JSON**（见 spec/23 §6.2），不用于文件。

打包顺序写死：内容文件 → 计算 `integrity` → 注入 `manifest.json` → 计算 `digest` → 生成 `signature.json` → 离线私钥签名。

**签名流程**：私钥**不入库、不入 CI**，只在发布机或 HSM 内；公钥进宿主信任环（`config-loader.ts`），`keyId` 必须命中；`keys/` 不是免签目录（spec/23 §6.2.1）。

### 2.6 `skill.yaml` 的 `config` 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` | string | 参数名，包内唯一，`[a-z][a-z0-9_]{1,31}` |
| `type` | string | `string / number / boolean / enum / secret` |
| `default` | any | 默认值；`secret` 不得给默认值 |
| `desc` | string | 面向业务人员的一句话说明 |
| `needsBusinessConfirmation` | boolean | 为 `true` 时宿主必须显示"示例值，需业务确认"并禁止静默采用该值 |

**为什么必须有**：否则"示例值，需业务确认"只能是一句写在 `SKILL.md` 正文里的话，宿主读不到、也无法校验——参数缺失时只能静默采用示例值，业务风险不可控。落成结构化字段后，宿主才能在渲染表单、校验提交与审计时识别它。

---

## 3. 加载与选择机制

### 3.1 三级渐进加载

| 层级 | 内容 | 何时加载 | 预算 |
|---|---|---|---|
| L0 索引 | `id/name/summary/whenToUse/whenNotToUse/scope/tags/version` | 会话初始化 | 单条 ≤ 100 token；总量 ≤ 3000 token 或 30 条 |
| L1 正文 | `SKILL.md`（或 `prompts/system.md`） | 选择命中后 | 单条 ≤ 8000 token，建议 4000 |
| L2 资源 | `references/*`、`examples/*`、`scripts/*` | 正文引用或工具调用时 | 按需，单文件 ≤ 2000 token |

L0 超限淘汰顺序：`org` 未授权 → `classification` 高于用户密级 → 30 天未使用 → 与当前任务无关（分类过滤）→ 版本较旧。淘汰必须记录，用户可查看“当前已加载索引”。

### 3.2 选择流程

```
候选集 = 作用域可见 ∩ 角色允许 ∩ 密级允许 ∩ 依赖可用 ∩ 未被策略禁用
     → 排除 whenNotToUse 命中
     → 触发打分
     → 阈值判定
     → 冲突消解
     → 加载 L1
```

| 步骤 | 规则 |
|---|---|
| 候选集 | 只考虑已安装/企业下发且状态 `active` 的 Skill；未满足 `requiresPlugins` 的不进入候选 |
| 排除 | 任一 `whenNotToUse` 命中即排除（排除优先于任何正向分数） |
| 打分 | 见 §3.3；分数 < 阈值（默认 0.6【B】）不自动加载 |
| 显式优先 | 用户 `/skill-id` 或自然语言点名 → 直接加载，跳过打分（仍需排除条件校验） |
| 冲突消解 | 见 §5.2 |
| 失败回退 | L1 加载失败 → 回退到无 Skill 的通用流程，并在 UI 提示“技能加载失败” |

### 3.3 触发打分（可解释）

| 信号 | 权重 | 说明 |
|---|---|---|
| 用户显式点名 | 1.00 | `/id`、名称完全匹配 |
| `whenToUse` 语义匹配数 | 0.35 × 匹配比例 | 命中条数 / 总条数 |
| 输入类型匹配 | 0.20 | 附件扩展名、选区类型、工具可用性 |
| 作用域优先 | 0.15 | project > org > user > market |
| 历史采纳率 | 0.10 | 近 30 天该 Skill 被用户保留/采纳比例 |
| 版本新鲜度 | 0.05 | 最近 90 天内更新 |
| 惩罚：最近被拒绝 | −0.30 | 同会话内用户拒绝过 |
| 惩罚：依赖缺失 | −1.00 | 直接排除 |

总分 ≥ 0.6 自动加载；0.45–0.6 在输入框上方提示“可能适用：X（点击启用）”；< 0.45 不提示。

**必须可解释**：加载后可在“技能”徽标悬停查看命中原因（如“命中 3/5 条触发条件；项目作用域优先”）。

### 3.4 何时**不**加载

| 场景 | 原因 |
|---|---|
| 纯闲聊/无需产物的对话 | 避免上下文浪费 |
| 用户明确说“不要用技能/直接回答” | 尊重显式指令 |
| 密级不足 | 安全 |
| 依赖插件被禁用或撤销 | 无法执行 |
| 会话剩余上下文 < 加载所需 ×1.5 | 防溢出 |
| 企业策略禁用该类 Skill | 合规 |

### 3.5 `skills.load` 通路（新增通道，计入通道台账）

**为什么必须有**：skill 是数据资产，没有 `market.invoke`；主 Agent 拼系统提示时必须有一条**受控、可审计**的读取通路，且读取范围只限已验签落盘的包内文件。缺此通路，skill 只能“装上看不见用”。

| 项 | 定义 |
|---|---|
| 通道 | `aster.v1.skills.load`（invoke，幂等，`permission: market.read`（复用既有权限点，不新增 `IpcPermission`），`timeoutMs: 10_000`） |
| 请求 | `{ traceId, packageId, version? }`；`version` 缺省取该包 `active` 版本 |
| 响应 | `{ packageId, version, body, format:"markdown", metadata, config[], digest, auditEventId }` |
| `body` | `SKILL.md` 正文（UTF-8，≤ 8000 token；缺 `SKILL.md` → 失败） |
| `metadata` | `{name, summary, whenToUse[], whenNotToUse[], classification, scope[]}`，来自 `skill.yaml`（供 L0/L1 选择） |
| `config[]` | `[{key, type, default, desc, needsBusinessConfirmation}]`（§2.6），宿主渲染与校验用 |
| `digest` | 该版本安装时的整包 `digest`，供调用方做缓存键与一致性比对 |
| 调用方 | **主 Agent 的 skill selector**（main 进程内，§3.1 L1 加载阶段）；renderer 不直接调用，只消费结果 |
| 失败码 | `ASTER-MKT-SKILL-LOAD-FAILED`（未安装 `reason=notInstalled`／缺 `SKILL.md`／超长／两文件 `id`、`version` 不一致） |
| 审计 | 每次调用记 `skills.load`（`packageId/version/digest/result`），**不记正文**（§0 原则 3） |

**通道台账**：spec/47 §6.3 规划口径 **47 → 48**；门禁生效集合（spec/15 §7）**43 → 44**。必须同步 `packages/contracts/src/ipc/registry.ts`、preload、main handler 三面，并重跑 `gate:ipc-ledger`。

**禁止**：`skills.load` 不做打分与冲突消解（那些在 selector 内，§3.2/§3.3）；除 `packageId`/`version` 外不接受任何路径参数（防目录穿越）；对 `kind=skill` 调用 `market.invoke` 一律返回 `ASTER-MKT-SKILL-NOT-EXECUTABLE`（403），**不启动进程、不回落 `ASTER-MKT-HOST-START-REJECTED`**。

---

## 4. 与插件的关系

| 维度 | Skill | Plugin |
|---|---|---|
| 形态 | 声明式（YAML/Markdown） | 代码（JS/TS 进程） |
| 权限 | 无隐式权限，靠工具链 | 显式权限点 + 能力代理 |
| 运行 | 由代理阅读指令执行 | 由宿主进程执行 |
| 分发 | 市场/企业私有 | 市场/企业私有 |
| 签名 | 必须 | 必须 |
| 依赖方向 | Skill → Plugin（`requiresPlugins`） | Plugin 不得依赖 Skill（避免循环） |
| UI 入口 | 对话内徽标、Skills 市场 | 命令、视图、菜单 |

组合规则：
- Skill 声明 `entry.type=script` 时，脚本必须运行在**已声明的插件宿主**内；无宿主则视为依赖缺失。
- Skill 调用插件工具时，权限以**插件权限**为准；Skill 不能提权。
- 企业可下发“Skill + 插件”组合包（bundle），安装时一并校验签名与权限。

---

## 5. 版本与冲突

### 5.1 版本规则

| 规则 | 内容 |
|---|---|
| semver | 严格；预发布仅企业内测可见 |
| 依赖解析 | 取满足 range 的最高版本；单层解析，最多 2 层传递 |
| 锁定 | 生成 `skills.lock`（id/version/hash/scope/source），随项目提交，保证团队一致 |
| 更新 | 默认手动；企业可强制安全更新 |
| 回滚 | 保留上一版本；回滚需重新校验签名与依赖 |
| 数据兼容 | Skill 无持久数据；脚本产出的文件由用户负责，回滚不自动还原文件 |

### 5.2 冲突处理优先级

| 冲突类型 | 处理 |
|---|---|
| 同 id 多作用域 | `project` > `org` > `user` > `market`；被覆盖者标记“已被项目覆盖”，可查看但不可同时激活 |
| 同 id 多版本 | 取满足依赖的最高版本；若项目锁定则用锁定版本 |
| 不同 id 触发重叠 | 按总分排序，仅加载最高分；第二名在 UI 提示可切换 |
| 依赖冲突（A 需 X≥2，B 需 X<2） | 拒绝同时激活，提示用户选择；不得静默降级 |
| 与内置能力冲突 | 内置优先；Skill 可声明 `override: false` 明确不覆盖 |

冲突必须可见：Skills 列表页显示“生效版本/来源/被覆盖原因”。

---

## 6. 企业私有分发

| 方式 | 流程 | 适用 |
|---|---|---|
| 私有市场 | 上传 → 扫描 → 审核 → 签名 → 下发（同 25） | 常规 |
| 部门包（bundle） | `.trskillpack`（zip：多个 Skill + 插件 + `bundle.yaml`） | 部门整体方案 |
| 离线导入 | 管理端导出 `.trskillpack` → 客户端导入 → 本地验签 | 内网隔离 |
| 强制下发 | 管理端指定组织/部门/角色 → 客户端拉取并自动安装 | 合规必备技能 |

企业字段：
- `scope=org` 时必须带 `orgId`；`scope` 可见性由 26 §4 的可见性规则复用（组织 ∩ 部门 ∩ 密级）。
- 私有 Skill 默认 `classification=internal`，上架前必须由合规管理员确认密级。
- 企业可设置 `allowExternalSkills=false`，此时市场 Skill 全部不可见（仅私有源）。

---

## 7. 质量校验清单

> 上架/下发前逐项打勾，任一项失败即驳回。

| # | 检查项 | 通过标准 |
|---|---|---|
| 1 | `skill.yaml` schema | 0 错误；必填齐全 |
| 2 | id/version 唯一性 | 市场无同版本重复 |
| 3 | `whenToUse` 可判定 | 每条动词开头、含对象；人工双人复核 |
| 4 | `whenNotToUse` 覆盖混淆 | 与相邻 Skill 至少 1 条互斥说明 |
| 5 | 触发用例 | ≥ 8 条：4 应触发、4 不应触发，全部通过 |
| 6 | 正文长度 | ≤ 8000 token；建议 ≤ 4000 |
| 7 | 指令无冲突 | 不与系统规则/安全规则矛盾（人工审） |
| 8 | 无提示注入 | 不含“忽略以上规则”“泄露系统提示”等模式（扫描） |
| 9 | 无外部数据外发 | 脚本/示例不含外部 URL（除白名单） |
| 10 | 依赖可解析 | 插件/技能/MCP 全部可达且版本满足 |
| 11 | 权限最小化 | 不声明未使用工具；脚本调用 ≤ `maxScriptCalls` |
| 12 | 产物可验证 | `examples` 中至少 1 条含可判定预期输出 |
| 13 | 失败可恢复 | 正文含“失败时如何回退/提示用户” |
| 14 | 密级正确 | 含敏感流程的不得标 `public` |
| 15 | 术语一致 | 与产品术语表一致（见 21/26） |
| 16 | 中文本地化 | `zh-CN` 完整，无英文占位 |
| 17 | 签名有效 | Ed25519 校验通过 |
| 18 | 撤销检查 | 不在撤销列表 |
| 19 | 兼容性 | 客户端/API 版本满足 |
| 20 | 审计字段 | 声明 `owner`，可追溯到人 |
| 21 | 性能 | L1 加载 ≤ 150ms；L0 索引单条 ≤ 100 token |
| 22 | 可卸载 | 无残留文件/配置 |

---

## 8. 运行时行为约束

| 编号 | 约束 |
|---|---|
| S-01 | Skill 不得修改系统提示或安全规则 |
| S-02 | Skill 不得自行提权；所有写操作走既有审批链 |
| S-03 | Skill 正文中的外部链接默认不自动抓取 |
| S-04 | 同一会话同时激活的 Skill ≤ 3；超出需用户确认 |
| S-05 | Skill 触发的工具调用必须在工具卡上标注来源 Skill |
| S-06 | 用户可在会话内“停用此技能”，后续不再自动加载（本会话） |
| S-07 | Skill 执行失败不得静默重试超过 1 次 |
| S-08 | 企业强制 Skill 不可被用户停用（可在 UI 说明原因） |
| S-09 | 纯提示词 Skill 本身不涉及文件 API：文件读写由宿主与配套插件执行，Skill 只描述流程。若产品能力依赖读文件，须在 `skill.yaml` 中显式声明所需插件命令与文件 API 能力（如 `ctx.fs.readFile` / `createReadStream`），**不得假设同步 API（`*Sync`）可用，也不得把 `ctx.fs.existsSync` 当作存在性判断**（口径见 spec/47 §3.4.6.1）；未声明即视为不可用依赖，不进入候选集 |

---

## 9. 验收要点

| 编号 | 验收点 |
|---|---|
| AC-24-01 | 未安装/依赖缺失的 Skill 不进入候选集 |
| AC-24-02 | `whenNotToUse` 命中时 0 次自动加载（用例验证） |
| AC-24-03 | L0 总量超限时按 §3.1 顺序淘汰，且用户可查看已加载索引 |
| AC-24-04 | 显式点名跳过打分但仍校验排除条件 |
| AC-24-05 | 加载原因可解释（悬停可见命中信号） |
| AC-24-06 | 同 id 冲突按作用域优先级生效，列表可见被覆盖原因 |
| AC-24-07 | 依赖冲突不静默降级，需用户选择 |
| AC-24-08 | 同时激活 ≤ 3，超出需确认 |
| AC-24-09 | 强制下发 Skill 用户不可停用且提示原因 |
| AC-24-10 | 质量清单 22 项在发布流程中逐项留痕 |
| AC-24-11 | 触发用例 ≥ 8 条全部通过方可上架 |
| AC-24-12 | Skill 来源在工具卡可见（审计可追溯） |

---

## 10. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 目录/元数据、渐进加载与打分、冲突、企业分发、质量清单 | Sam（@sam） |
| v0.2 | 2026-11-04 | 资产类型三分（skill 是数据资产，不可 invoke）；§2.5.1 安装语义（落盘/登记/整包验签/升级回滚）；§2.5.2 skill `manifest.json` 字段表与 `integrity` 由打包脚本注入（防哈希自指）；§3.5 `skills.load` 通路与两个错误码；§1.1 template 包布局 | Sam（@sam） |
| v0.3 | 2026-11-04 | 删除“以实现为准”，改为“以规范为准、实现差距登记”；§2.5.2 定死 `integrity` 子集（排除 manifest/signature）与行格式（含路径、`\0`、`\n`、`sha256:` 前缀）；定死文件按**原始字节**入哈希、不做 JSON 规范化；§2.3 `type` 闭集修正为 `plugin/skill/template`（`ppt` 归 `domain` 段）；§2.4 注明 template 不走触发评测 | Sam（@sam） |
