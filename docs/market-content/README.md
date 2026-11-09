# market-content 目录索引

> 作者：Sam（@sam） ｜ 规范：`docs/spec/24-Skills规范.md` §2.3/§2.5.2、`docs/spec/26-国企模板库.md` §2.3.1

首批市场内容资产。每个资产目录以 `market-item.json` 为锚点；技能正文为 `SKILL.md` + 内容层 `skill.yaml`，模板正文为 `TEMPLATE.md` + 内容层 `template.yaml`。本 README 只给类别、条目数与校验入口，**不逐条索引**，避免与资产正文双写。

| 类别 | 目录 | 市场条目数（2026-11-04 快照） | 说明 |
|---|---|---|---|
| 公文技能 | `v1/official-doc/skills/` | 6 | 起草、审核、方案、总结、政策简报、会议纪要 |
| 公文模板 | `v1/official-doc/templates/` | 5 | 通知、请示、报告、纪要、方案，`kind=template` |
| 供电业务技能 | `v1/grid/` | 6 | 缺陷、线损、营销稽查、停电计划、可靠性、安全 |
| PPT 技能 | `v1/ppt/` | 4 | 经营分析、项目建议、安全日、培训 |
| 数据模板 | `v1/data-templates/` | 5 | 台账类模板，`kind=template` |

## 命名与字段口径

- `packageId` 必须等于 `id`；id 允许点号分层（`pc.<type>.<domain>.<name>`，段数 ≤ 5，每段 `[a-z][a-z0-9-]{1,62}`）。
- `kind` 必填：`skill` / `template` / `plugin`，且与 id 的类型段一致；安装层按 `kind` 分支选 schema。
- `requiredLicense` 省略即公开；否则写 `license.<key>`，不接受“待业务确认”这类占位串。
- 内容包禁止出现运行态字段：`installed` / `installedVersion` / `commands`。
- `manifest.json` 由打包器注入，作者手写的 `integrity` 一律被覆盖。

## 新增一条资产

1. 建目录 `v1/<类别>/<id>/`，目录名与 `id` 完全一致。
2. 写 `market-item.json`：`id` / `packageId` / `name` / `version` / `summary` / `kind`（可选 `requiredLicense`）。
3. skill 写 `SKILL.md` 与 `skill.yaml`；template 写 `TEMPLATE.md` 与 `template.yaml`（含 `variables`、`owner`、`changeNote`、`renderEngine: md-v1`）。
4. skill 在 `tests/cases.yaml` 放 ≥ 8 条触发/不触发用例；template 放 `tests/render-cases.yaml`（渲染用例，不共用技能字段）。
5. 跑下面的校验与打包。

## 校验与打包

```bash
node scripts/market-content/validate.mjs     # 全量校验；有 ERROR 退出码 1
node scripts/market-content/build-index.mjs  # 生成 dist/market-content/market-index.json 并回报契约缺口
node scripts/market-content/build-index.mjs --as-of 2026-11-04T00:00:00Z  # 需要时间戳时显式给

# 打包（必须显式给信任环：--trust-ring 或 --self-trust 二选一）
node scripts/market-content/pack.mjs v1/official-doc/skills/pc.skill.official-doc.draft \
  --out dist/market-content/pc.skill.official-doc.draft --self-trust --verify
node scripts/market-content/pack.mjs v1/data-templates/pc.template.grid.reliability \
  --out dist/market-content/pc.template.grid.reliability --trust-ring <信任环.json> --verify

# 只验签（不复算产物、不重打包）
node scripts/market-content/pack.mjs dist/market-content/pc.skill.official-doc.draft \
  --verify --trust-ring <信任环.json>
```

- 模板包的三类派生产物都由打包器生成，作者不用手抄：`variables.json` ← `template.yaml.variables`；`content/main.md` ← `TEMPLATE.md`（根级 `TEMPLATE.md` 改名进 `content/`）；`CHANGELOG.md` ← `template.yaml.changeNote`（缺则 ERROR，不编造）。作者自备同名文件但与源不一致时按 PKG-003 报错。
- 打包产物默认落 `dist/market-content/<id>/`（`dist/` 已在 `.gitignore`），含 `manifest.json` 与 `signature.json`。索引同样只写 `dist/`，不写 `docs/`，避免校验产物混入版本库。
- 算序见 spec/24 §2.5.2：`integrity.hash` = 内容文件（排除 `manifest.json` / `signature.json`）；`digest` = 除 `signature.json` 外全部文件（含 `manifest.json`）。派生文件在 integrity 之前生成，因此同样进入两段哈希。
- 值格式（同一节）：`integrity.hash` 是**裸 64 位 hex**（无 `sha256:` 前缀），`signature.digest` 是 `sha256:<hex>`。验签遇到带前缀的 `integrity.hash` 会直接报错，不会静默通过。打包日志也按同口径打 `integrity(hex)=<裸hex>`，避免被误读成 manifest 带前缀。
- `signature.json` 含 `schemaVersion` / `algorithm` / `keyId` / `digest` / `manifestHash` / `signedAt` / `signature`（字段集是闭集，不增删）。签名对象是**规范化 JSON 载荷**（上列前六项的**声明值**，键字典序、无空白、**末尾不追加换行**；唯一权威实现是 `packages/extension-host/src/signature-payload.mjs`，`signature.ts` 与打包器共用），不是 `digest` 原串；`manifestHash = sha256:<hex>` 取 manifest 原始字节。验签先用声明值重建载荷，通过后再拿实算 `digest` / `manifestHash` 与声明值比对，不符报 `INTEGRITY_MISMATCH`——签名只证明「声明字段被签过」，内容是否被改由比对负责。
- 对已打包目录加 `--verify` 只验签、不重打包；输入若已是包却未加 `--verify`，直接报错退出。

## 信任边界

- 打包器**只读**信任环，**绝不写** `fixtures/`。仓库内的 [trusted-keys.json](../../fixtures/market-content/trusted-keys.json) 是**离线登记的历史公钥**，只用于对照，不代表本次签发的证书。
- 验签默认要求显式 `--trust-ring <path>`；没有时必须加 `--self-trust`，两者都缺直接失败退出，**不会隐式回落到仓库内的 fixture**。`--self-trust` 会在 stdout 打印 `SELF-TRUST: 本次验签不构成外部信任根验证`。
- 私钥与公钥只落在 `$TMPDIR/pc-market-pack-keys/`（`ed25519.pem` 权限 600）。该目录若被判定落在仓库根内，会在**任何写盘之前**直接拒绝。公钥文件缺失不会崩，按“公钥可由私钥导出”重建。

## CI 口径

- **CI 只跑 `--self-trust` 冒烟**：仓库信任环里的公钥没有对应私钥（私钥不入库），CI 拿不到签名私钥，因此不可能验过任何新产物——这是设计必然，不是缺陷。
- 对外分发的验签由**离线签名环境**负责：经典交付流程是离线持有私钥打包 + 用分发信任环验签，CI 不参与该环节。
- `--trust-ring` 指向仓库信任环 `fixtures/market-content/trusted-keys.json` 时，新打的包必然 `Ed25519 验签失败`（签名私钥不在该环内），**属预期**，不要当回归失败排查。

## 自动化测试

```bash
node --test scripts/market-content/pack.test.mjs
```

9 条用例全部现场构造最小包（不依赖 `v1/` 下的 26 条资产）：① 打包→验签通过；② 改内容一行→`integrity.hash` + `signature.digest` 两段 `INTEGRITY_MISMATCH`，**Ed25519 仍 PASS**（签名只对声明值负责）；③ 派生 `variables.json` 与 `template.yaml` 不一致→PKG-003；④ 打包器不写 `fixtures/`（`git status -- fixtures` 为空）；⑤ 无 `--trust-ring` 且无 `--self-trust`→退出码非 0；⑥ `integrity.hash` 带前缀→明确报错；⑦ 篡改 `signature.json` 的 `digest` 但不重签→Ed25519 失败（证明声明值确在签名保护内；签名失败即短路，不再报完整性差异）；⑧ `classification` 旧词 `internal` / `public` 与越界 `L5` 一律拒绝，`L3` 通过；⑨ 内容层 `summary` 写成裸字符串→拒绝并指明必须是双语对象。

校验覆盖：id 规则、`id === packageId`、必填字段与 kind、许可键、运行态字段、frontmatter、验收用例、单文件 ≤ 800 行。id 的类型段只允许 `plugin` / `skill` / `template`（`pc.ppt.*` 非法，PPT 类资产应写 `pc.skill.ppt.*`）。
