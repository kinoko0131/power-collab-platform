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
node scripts/market-content/build-index.mjs  # 生成 v1/market-index.json 并回报契约缺口
node scripts/market-content/pack.mjs v1/official-doc/skills/pc.skill.official-doc.draft --verify
node scripts/market-content/pack.mjs v1/data-templates/pc.template.grid.reliability --verify
```

- 模板包的三类派生产物都由打包器生成，作者不用手抄：`variables.json` ← `template.yaml.variables`；`content/main.md` ← `TEMPLATE.md`（根级 `TEMPLATE.md` 改名进 `content/`）；`CHANGELOG.md` ← `template.yaml.changeNote`（缺则 ERROR，不编造）。作者自备同名文件但与源不一致时按 PKG-003 报错。
- 打包产物默认落 `dist/market-content/<id>/`（不收进版本库），含 `manifest.json` 与 `signature.json`。
- 算序见 spec/24 §2.5.2：`integrity.hash` = 内容文件（排除 `manifest.json` / `signature.json`）；`digest` = 除 `signature.json` 外全部文件（含 `manifest.json`），即签名对象。派生文件在 integrity 之前生成，因此同样进入两段哈希。
- 对已打包目录加 `--verify` 只验签、不重打包；输入若已是包却未加 `--verify`，直接报错退出。

校验覆盖：id 规则、`id === packageId`、必填字段与 kind、许可键、运行态字段、frontmatter、验收用例、单文件 ≤ 800 行。
