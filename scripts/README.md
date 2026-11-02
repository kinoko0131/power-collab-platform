# scripts 占位说明

> 作者：Sam（@sam） ｜ 状态：骨架占位，无脚本实现

计划落地的工程脚本（由 M0 及后续任务实现，均需通过门禁测试）：

| 脚本 | 用途 | 关联规范 |
|---|---|---|
| `verify-version.ts` | 校验 git tag、`package.json` 版本与 CHANGELOG 一致 | spec/29 §4 |
| `check-secrets.ts` | 扫描工作区与暂存区中的密钥/令牌 | spec/11 §10 |
| `check-log-fields.ts` | 扫描未登记日志字段 | spec/11 §5 |
| `sbom.ts` | 生成 CycloneDX SBOM | spec/10 §3.1 |
| `offline-verify.ts` / `offline-sign.ts` | 离线物料清单校验与签名 | spec/10 §7.2 |

禁止在脚本中硬编码密钥、绕过门禁或写入仓库外不可控路径。
