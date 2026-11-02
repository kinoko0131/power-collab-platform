# 电力协作平台 PowerCollab 变更记录（CHANGELOG）

> 格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循 [Semantic Versioning 2.0.0](https://semver.org/lang/zh-CN/)。
> 版本号唯一真源为根 `package.json` 的 `version` 字段；发布与回滚规则见 `docs/spec/29-版本管理与回滚.md`。
> 作者：Sam（@sam）

## [Unreleased]

### Added

- 初始化本地 Git 仓库，默认分支 `main`；新增 `.gitignore`、`.gitattributes`、`README.md` 与 `CHANGELOG.md`。
- 建立与 `docs/spec/10-仓库结构与开发环境.md` 对齐的最小目录骨架（`apps/`、`packages/`、`services/`、`test/`、`scripts/`、`docs/acceptance/` 等），仅含占位说明，不含业务实现。
- 新增 `docs/spec/28-交付流程与子代理验收.md`：模块定义、实现方不得自签、独立子代理验收、三态结论、证据归档与禁止清单。
- 新增 `docs/spec/29-版本管理与回滚.md`：分支模型、提交规范、语义化版本与 tag、发布闸门与合并策略、回滚策略、热修与备份节点、远端协作。
- `AGENTS.md` 末尾追加「本项目的交付与验收纪律」。
- 新增事故记录目录与模板：`docs/incidents/`。

### Notes

- 尚无发布版本，不创建任何版本 tag；首个 `vX.Y.Z` tag 在首个可交付版本通过发布闸门后按 `docs/spec/29` 打注。
