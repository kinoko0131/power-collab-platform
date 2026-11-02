# SUPERSEDED — 本证据包不再计入通过数

- 包：`reports/M1-WKS/20261102T213227Z-8e71036/`
- 状态：**已被取代（superseded）**，保留作为历史快照，**不计入本次通过数**
- 单跑自校验：`node scripts/gates/evidence-verify.mjs report.json` → exit 0（历史快照本身可校验）

## 取代原因（head 已变化）

1. **R4 整改（方案 A）**：`packages/workspace-fs/src/path-guard.acceptance.test.ts` 的
   `it.skipIf(!isCaseInsensitivePlatform())` 已被删除，改为用例内探测文件系统折叠能力后分支断言
   （提交 `a849308`）。本包的 `logs/g1-unit.log` 对应的是**旧断言树**，不再代表交付树。
2. **合入 main**：契约 PR #8（`a81f748`）以 merge commit `0e8f5dc` 合入本分支。
3. **旧错误码适配**：M1 侧产出的旧 `NOT_DIRECTORY` 命名错误码改为保留码
   `ASTER-FS-NOT-A-DIRECTORY`（提交 `79592ce`）。

因此按 `spec/33 §5.4-5`（命令记录必须与实际执行树一致），在 `79592ce` 重新采集了完整证据包：
`reports/M1-WKS/20261102T221832Z-79592ce/`，本包自该校验起仅作历史对照。

## 附加说明

本包 `report.json` 中的 `platformWaivers`（`approvedBy` / `skippedOn` / `executedOn` /
`expectedSkipCountPerPlatform`）为第三轮自造字段，**不在 `spec/33 §5.1` schema 内**，穷尽 `docs/` 无出处；
`spec/33 §6.3-2` 也无豁免机制。该字段已在第四轮方案 A 中撤销，新包不再包含任何非 schema 字段。
本包保留原样以保持历史可追溯，请勿以其作为当前交付证据。
