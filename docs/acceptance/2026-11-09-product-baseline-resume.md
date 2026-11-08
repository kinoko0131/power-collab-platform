# M0-T11 完整产品基线接续独立验收

> 作者：Sam（@sam）｜日期：2026-11-09｜验收者：verifier:product-baseline-resume
> 结论：**不通过**。文档内容核对通过；测试锁和整体范围门禁仍红，完整 G0 未执行，不允许据此合并、宣称 GREEN 或产品交付。
> 唯一执行目录：/Users/samqiu/Downloads/LocalAgent；实现者 root-project-owner:product-baseline-resume 已停止，本实例未参与实现。

任务为 M0-T11/product-baseline-resume，F-AGT-01、F-MDL-01 仅作治理关联，不是对应业务能力验收。依据 AGENTS §12、28 §3.1/6.1、33 顶部和 35 顶部/§8.2；本次只读三份源文档，只新增本记录及同名 QA JSON。来源 PR20 的 Git 对象为 `2221b4dc830bc8b941a778347f384c6a5f082272`，未访问实现方会话或复用历史验收结论。

| 对象 | 独立核对结果 |
| --- | --- |
| 当前 HEAD / 分支 | d992fe4781e8ca4a0fc158e87ea4dd76f6eae053 / chore/single-directory-resume；无交付提交 |
| 原冻结输入 | 2200 文件；09、17 是唯一变化的原文件，其余 2198 项 kind/mode/SHA 均保留；新增 59 和交接记录 |
| QA 冻结输入 | 2202 文件，完整 tree 与 71 项 dirty 逐项相等，验收结束排除两项授权输出后再次核验 |
| 索引 | stage entries SHA cf67134afc94b754862c7c830785b483b3d2c958bab6fec0224333191e1b59f3；暂存 diff 为空 |
| 租约 | claim、serial、docs-coordination、两个按输出路径 SHA 命名的 path 锁全部身份/范围/指纹一致；有效期 16:21:40–18:21:40 UTC，心跳间隔 15 分钟；未更改锁 |
| 环境 | Darwin 27.0.0，pnpm 9.12.3；默认 Node 22.23.2 初轮事实保留，正式复跑用现存 Node 22.15.0 |

## 内容与范围判据

| 判据 | 结果与证据 |
| --- | --- |
| 09 来源与原内容 | PASS：当前 148 行逐字节等于 PR20 的 09；逆算初始内容 SHA e0dbd6abb497eceef9d51642b4b6bd26f06e7723d231998500175c93afad94d8，等于原冻结摘要 |
| 用户决定 | PASS：办公优先兼顾研发、四类任务、仅取消补全保留 Inline、钉钉首发、双平台及内网服务完整交付；授权自动应用/执行不改变事务、企业 deny、一次性令牌和第三方隔离 |
| 数据与资源 | PASS：公开/有效脱敏才可云端；内部原文留内网；样例可自生成但不证明真实业务质量；Windows、内网服务器和钉钉租户尚未准备，均未计通过 |
| 59 接续 | PASS：与 PR20 比较仅版本/历史基点措辞、旧工作树与锁流程、当前租约和单目录说明变化；ADR-030/031/032 三组各 8 条编号约束逐字一致 |
| 17 保留 | PASS：原冻结 17 等于 HEAD，当前以 HEAD 全部字节为前缀，仅追加 10 行索引；候选 ADR-026–029 及全部旧正文保留 |
| 互指与状态 | PASS：59 的 4 个本地链接和 17→59 均存在，索引准确指向 §2/3/7；09/59/17 均将决定登记与实现、验收区分 |
| 信任根与反例 | PASS（文档范围）：禁止删除候选公钥/票据制造首次登记；保留独立身份、规则→公钥→历史票据→锁的签署顺序；全树证明信任资产、测试、阈值未被本轮改写 |
| 越权与失败路径抽查 | PASS（文本）：完全访问不覆盖企业拒绝/云端限制；未知分类/内网失败不得原文回退云端；候选修复不取得 GREEN；未把仿真、Mac 或静态检查替代真实资源 |
| 文档规范边界 | 原 17 为 877 行，本次仅追加索引，未顺手拆分历史文件；未增加依赖、业务契约、代码或执行能力 |

完整 Git delta：09 +148/-0、59 +115/-0、17 +10/-0，共 **+273/-0、185 有效行、3 文件**。接续 delta：09 +20/-1、59 +115/-0、17 +10/-0，共 **+145/-1、97 有效行**。09 原未跟踪，不能把净增 19 行当完整交付。有效计数排除空行及独立 HTML 注释，Markdown 标题计入；两份验收输出亦计入整体 ≤400 有效行/≤10 文件，最终数值见 QA JSON。

本验收首次误将 §4 的预算场景名称逆换，得到 f213f3…，未匹配而拒绝采用；随后独立枚举定位 §3 顺序 4 办公场景行，得到精确初始哈希。此为验收复算算法选择错误，不是源码变动。交接记录提及的早期尾换行失败不作为当前通过依据，当前 09 与 PR20 精确等字节才是依据。

## 实跑命令与结果

全部命令 cwd 均为上述唯一目录；令 `NODE=/Users/samqiu/.cache/powercollab-toolchains/node-v22.15.0-darwin-arm64/bin/node`。

| 命令 | 退出码 / 关键输出 |
| --- | --- |
| `"$NODE" --version` | 0 / v22.15.0 |
| `"$NODE" scripts/gates/no-skip.mjs` | 0 / 扫描 957，命中 0；脚本排除 docs/reports，不当作文档语义证明 |
| `"$NODE" scripts/gates/ipc-ledger.mjs` | 0 / contract=68，preload=68，差集 0 |
| `"$NODE" scripts/gates/gates-manifest.mjs` | 0 / gates=14，独立配置 3 个均纳管，缺失 0 |
| `"$NODE" scripts/gates/tests-lock.mjs --verify` | **1** / locked=359，checked=413，drift=99（changed=45/new=54），testFiles=260 |
| `"$NODE" scripts/gates/scope.mjs --claim ops/claims/M0-T11-product-baseline-resume-qa.json` | **1** / 输出前 changed=71，inScope=0，outOfScope=71；旧 dirty 原样保留，不扩 claim 洗绿 |
| `git diff --check` | 0 / 无诊断；覆盖受跟踪改动 |
| `git diff --no-index --check /dev/null docs/prd/09-完整产品交付基线.md`，同命令检查 59 | 各 1 / stdout、stderr 为空；新增文件有差异的退出码，不称作 exit0 格式测试 |

默认工具链初轮 `pnpm gate:no-skip`、`pnpm gate:ipc-ledger`、`pnpm gate:gates-manifest` 分别 exit0；`pnpm gate:tests-lock --verify`、`pnpm gate:scope --claim ops/claims/M0-T11-product-baseline-resume-qa.json` exit1，与正式复跑计数相同。未将默认 Node 当锁定工具链。Prettier 忽略 Markdown/docs/reports，本轮未把被忽略当格式通过。

完整 G0、安装、构建、打包及目录型测试未跑；本次没有业务行为变更。用户在验收中新增允许系统临时区短期测试夹具并清理的例外，未据此扩大本单元范围。未执行 G-REAL，未产生 exit78/正式 DEFERRED，也未将未跑项写成 PASS。

## 核心复算方法

以下只读命令重验来源、初始内容和 24 条约束；Git 对象不会落盘：
```bash
python3 - <<'PY'
import hashlib, pathlib, re, subprocess
g = lambda p: subprocess.check_output(['git','show',p])
p = 'docs/prd/09-完整产品交付基线.md'
b = pathlib.Path(p).read_bytes()
assert b == g('2221b4dc830bc8b941a778347f384c6a5f082272:'+p)
s = b.decode().split('\n## 10.')[0]
paragraph = next(x for x in s.splitlines() if x.startswith('2026-11-05 用户随后开启'))
s = s.replace(paragraph+'\n\n','')
s = s.replace('公文辅助与预算编制，均能','公文辅助与预算草拟，均能')
assert hashlib.sha256(s.encode()).hexdigest() == 'e0dbd6abb497eceef9d51642b4b6bd26f06e7723d231998500175c93afad94d8'
p = 'docs/spec/17-ADR记录.md'
assert pathlib.Path(p).read_bytes().startswith(g('HEAD:'+p))
p = 'docs/spec/59-完整交付权限与数据边界决策.md'
old = g('2221b4dc830bc8b941a778347f384c6a5f082272:'+p).decode()
rows = lambda s: re.findall(r'^[1-8]\. .+$',s,re.M)
assert len(rows(old)) == 24 and rows(old) == rows(pathlib.Path(p).read_text())
print('09 exact; original preserved; 17 prefix; ADR clauses 24/24')
PY
```

全树复算使用 `git ls-files --cached --others --exclude-standard -z`，排除两项 QA 输出；按 path 排序，将 `path NUL kind NUL 四位八进制mode NUL contentSha256 LF` 的 UTF-8 字节求 SHA256，符号链接只哈希目标；逐项与 QA 冻结文件的 files 比较。dirty 用 `git status --porcelain=v1 -z --untracked-files=all` 的两字符 status/path 加相同文件记录，按 path 排序后 canonical JSON（sort_keys、ensure_ascii=False、分隔符逗号/冒号）哈希。原始 2200 项另与原冻结 files 对比；索引用 `git ls-files --stage -z`、`git diff --cached --binary` 求 SHA256。验收前后实算结果载 QA JSON，不依赖旧结论。

## 阻断、责任与交还

B-01：测试锁 99 项漂移，须由治理恢复单元依 ADR-032 独立审查、合法签署并全量重验；不得直接刷新锁。责任：集成负责人及独立验收方；关闭节点：任何合并/GREEN 声明前。
B-02：整体范围门禁红且完整 G0 未跑，须保留所有权与稳定基线后在后续流程单元解决并重验；本单元不扩 claim、不改旧 dirty。责任：项目负责人/集成负责人；关闭节点：本单元再次申请通过前。
外部资源未备只登记目标依赖，不作为本次文档内容缺陷；真实链路、业务质量、双平台与部署均未验收。签署仅为本独立验收者的裁决，项目负责人未代签。无提交、推送、tag、发布；ops/claims 是本机证据，未发布可移植机器证据包。记录后复核原 dirty、源、索引与锁不变，停止本机操作并交回协调执行权。

