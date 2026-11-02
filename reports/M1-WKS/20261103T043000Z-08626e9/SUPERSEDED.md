# SUPERSEDED（已作废，仅作历史留档）

- 作废时间：2026-11-03
- 作废原因：`evidence-verify` 退出码 1 —— `hashes.json` 引用的 5 张截图与 `report.md`
  **不在包内**（上轮 `git checkout` 恢复旧目录时只带回已跟踪文件），且 `G4` 记录的是
  `skipLibCheck` 修复**之前**的 renderer `tsc` 失败；包内 `headSha=08626e9` 也早于交付 HEAD。
- 替代包：`reports/M1-WKS/20261102T213227Z-8e71036/`
- 本轮复跑退出码：**exit 1**，**不计入本次通过数**。
- 处置：按验收方要求**不删除**本目录内容，只在此标注作废，避免后续误用。

作者：Sam（@sam）
