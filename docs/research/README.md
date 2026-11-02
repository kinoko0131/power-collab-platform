# research — 受限材料指针页

> 本目录**不再承载任何调研正文**。原有四份受限材料已于 2026-11-03 迁入受限档案。
> 作者：Sam（@sam）

## 材料去向

| 原路径 | 现位置 | 状态 |
|---|---|---|
| `docs/research/trae-product-teardown.md` | `legal-hold/research/trae-product-teardown.md` | 已迁移，未入库 |
| `docs/research/unknowns.md` | `legal-hold/research/unknowns.md` | 已迁移，未入库 |
| `docs/research/ui-spec-notes.md` | `legal-hold/research/ui-spec-notes.md` | 已迁移，未入库 |
| `docs/research/features-matrix.csv` | `legal-hold/research/features-matrix.csv` | 已迁移，未入库 |
| `docs/research/assets/` | 原地保留（空目录，无受限内容） | 保留 |

`legal-hold/` 已被 `.gitignore` 排除（见 `.gitignore` 第 78 行），因此上述文件**不会进入版本库**。

## 口径

1. **仅限权保留，不删除。** 已形成的取证记录与内部标识符快照一律留档；删除会带来"销毁证据"的额外指控风险。
2. 受限材料**不得**用于实现、不得复制到需求/设计/代码/对外材料、不得作为视觉或验收依据（`spec/21` §9、`spec/33` §7）。
3. 产品侧若需要"行为契约"，只写去标识符后的行为描述，落在 `docs/spec/` 对应章节。

## 访问与申请

| 项 | 规则 |
|---|---|
| 可访问人 | 法务、安全、项目负责人（其余人员不含默认权限） |
| 申请方式 | 向项目负责人提交书面申请，说明用途与使用范围，经法务确认后临时授权 |
| 使用方式 | 只读；不得复制、截图外传、不得粘贴进 PR/Issue/IM/设计稿 |
| 期限 | 单次授权不超过 1 次任务周期，到期自动失效，需重新申请 |
| 登记 | 每次访问在 `legal/44` §4 登记（访问人、用途、时间） |

## 追溯

- 迁移记录、未完成项与法务待确认事项见 [`docs/legal/44-整改记录.md`](../legal/44-整改记录.md)。
- **git 历史（自提交 `5ee0559` 起）仍含上述文件的副本**，本阶段不做历史改写；彻底清除需法务与负责人共同决策（`44` §4.1）。
