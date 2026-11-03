# K3 契约与配置清单（转交集成方）

> 目标文件：`packages/contracts/src/errors.ts`（错误码登记）与 `config/external-deps.manifest.json`（依赖形态）。
> 当前 K3 以 `apps/desktop/src/main/services/auth/auth-errors.ts` 的 `DomainError` 承载完整语义，行为与下表一致；集成方登记后可改为从 contracts 导入。

## 1. 错误码登记

| 目标文件 | 码值 | 语义 / 触发条件 | HTTP | retryable | 恢复动作 |
|---|---|---|---|---|---|
| packages/contracts/src/errors.ts | AUTH-2001 | 授权请求或回调参数异常（缺 code、openExternal 失败、400 非 invalid_grant） | 400 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2002 | 网络超时 / 上游不可达 / 非 503 的 5xx | 502 | true | retry, contact_admin |
| packages/contracts/src/errors.ts | AUTH-2003 | state 不匹配 / 401 且非 revoked | 401 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2004 | 授权码过期或无效（invalid_grant）/ 回环等待超时 | 401 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2005 | 用户取消登录 / AbortSignal 终止 | 401 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2006 | 账号停用/离职，或无权限（403 且非组织同步阶段） | 403 | false | contact_admin |
| packages/contracts/src/errors.ts | AUTH-2007 | 并发刷新/恢复冲突（409） | 409 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2008 | refreshToken 被吊销（401 revoked） | 401 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2009 | 上游限流（429） | 429 | true | retry |
| packages/contracts/src/errors.ts | AUTH-2010 | 设备临时锁定（423，5 次失败 / 10 分钟内） | 423 | false | contact_admin |
| packages/contracts/src/errors.ts | AUTH-2011 | 设备时钟偏移超过 ±5 分钟 | 401 | true | retry, open_settings |
| packages/contracts/src/errors.ts | AUTH-2012 | 身份服务维护中（503） | 503 | true | retry |
| packages/contracts/src/errors.ts | ORG-3001 | 成员分页 has_more 但缺 next_cursor，或同步响应缺字段 | 502 | true | retry |
| packages/contracts/src/errors.ts | ORG-3002 | 增量同步游标失效，需要全量同步 | 409 | true | retry |
| packages/contracts/src/errors.ts | ORG-3003 | 部门数据异常：重复、自引用、循环或超过 maxDepth | 422 | false | contact_admin |
| packages/contracts/src/errors.ts | ORG-3004 | 组织同步权限不足（403 / errcode 60011） | 403 | false | contact_admin |

建议类型：

```ts
export type AuthErrorCode =
  | 'AUTH-2001' | 'AUTH-2002' | 'AUTH-2003' | 'AUTH-2004'
  | 'AUTH-2005' | 'AUTH-2006' | 'AUTH-2007' | 'AUTH-2008'
  | 'AUTH-2009' | 'AUTH-2010' | 'AUTH-2011' | 'AUTH-2012';
export type OrgErrorCode = 'ORG-3001' | 'ORG-3002' | 'ORG-3003' | 'ORG-3004';
```

## 2. 外部依赖清单（可直接落盘）

目标文件：`config/external-deps.manifest.json`（当前分支未创建该文件，读取逻辑已实现）。

**硬性规则：manifest 的默认 mode 绝不能被写成 `"mode": "mock"`。** mode 必须按环境表达：
生产必须解析为 `real`，未知环境回退 `default: "real"`；否则生产启动即 `ASTER-DEP-MODE-ILLEGAL`，登录整体不可用。

```json
{
  "dependencies": {
    "idp.dingtalk": {
      "modes": {
        "development": "mock",
        "test": "mock",
        "production": "real",
        "default": "real"
      },
      "profile": "dingtalk-v1",
      "contractVersion": "2026-11-03.1",
      "requiredEnv": [
        "ASTER_DEP_IDP_DINGTALK_APP_ID",
        "ASTER_DEP_IDP_DINGTALK_APP_SECRET"
      ]
    }
  }
}
```

- 该片段对应 `spec/30 §2.3` 优先级第 4 级（仓库清单）；前 3 级（进程环境变量 > 企业策略 > 用户设置）可覆盖它。
- `modes` 的键取 `ASTER_ENV`（`development` / `test` / `production`），未命中的环境走 `default`。
- `requiredEnv` 为必需凭证的环境变量名；缺失时 real 模式返回 `ASTER-DEP-CREDENTIAL-MISSING`（不出站）。
- `profile` 指向 mock 仿真 profile：`fixtures/mock/dingtalk-oidc/dingtalk-v1/`；`contractVersion` 与 profile manifest 必须一致。
- `production` 下被强制为 `mock`（环境变量/策略/设置）→ `ASTER-DEP-MODE-ILLEGAL`，fail-closed。

### 解析断言（G1 实测，4 条）

| 输入 | 期望 | 实测 |
|---|---|---|
| `ASTER_ENV=development` + 本片段 | `mode=mock` | pass |
| `ASTER_ENV=production` + 本片段 + 真实凭证 | `mode=real`，`profileId=null` | pass |
| `ASTER_ENV=production` + 本片段 + `ASTER_DEP_IDP_DINGTALK_MODE=mock` | 抛 `ASTER-DEP-MODE-ILLEGAL` | pass |
| `ASTER_ENV=test` + 本片段 | 走 `modes.test=mock` 分支（与 development 同一路径） | pass |

- 本轮（验收反馈 B2）已将 manifest 的 `"mode":"mock"` 修正为按环境 `modes` 表达，片段与断言见上。
