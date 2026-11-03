# 可靠性指标数据模板

> 条目 ID：`pc.template.grid.reliability` ｜ 版本：1.0.0 ｜ 类型：静态数据分析模板
>
> 运行前提（v1）：沙箱无网络、无写盘（仅 `work/` 经 broker）。本模板是静态字段与规则文件，不含脚本、不联网。
>
> 口径声明：公式按 **DL/T 836《供电系统供电可靠性评价规程》** 的通用定义组织；分部与现行版本由配置项 `std_dlt836_part` / `std_version` 注入（默认“未指定”，**需业务确认**）。

## 1. 适用范围

用于供电可靠性事件台账的建表、指标计算与口径校验，支撑 SAIDI、SAIFI、CAIDI、ASAI、MAIFI、ENS 分析。不替代可靠性管理系统的正式出数与现场原因认定。

## 2. 字段定义表

| 字段名 | 类型 | 必填 | 取值范围/约束 | 来源系统 |
|---|---|---|---|---|
| `period_start` | datetime | 是 | 统计期起始，Asia/Shanghai | 可靠性管理系统 |
| `period_end` | datetime | 是 | 统计期结束 | 可靠性管理系统 |
| `period_hours` | decimal(8,2) | 是 | 日历年通常 8760 | 计算字段 |
| `total_users` | integer | 是 | `>0`，与事件同一口径 | 可靠性管理系统 |
| `user_scope` | enum | 是 | 中压用户/低压用户/混合 | 可靠性管理系统 |
| `event_id` | string | 是 | 全局唯一 | OMS / DMS |
| `event_type` | enum | 是 | 计划/故障/限电/外力/自然灾害/其他 | OMS |
| `start_time` | datetime | 是 | 事件开始 | OMS |
| `end_time` | datetime | 是 | 必须晚于 `start_time` | OMS |
| `duration_h` | decimal(6,2) | 是 | `>0`，两位小数 | 计算字段 |
| `outage_users` | integer | 是 | `0 < outage_users ≤ total_users` | OMS |
| `is_momentary` | boolean | 否 | 是否短时停电，阈值取 `momentary_threshold_min` | 规则引擎 |
| `cause_category` | string | 否 | 原因分类（设备/外力/自然/运行等） | OMS |
| `responsible_unit` | string | 否 | 组织编码 | OMS |
| `voltage_level` | enum | 否 | `110kV`/`35kV`/`10kV`/`0.4kV` | OMS |
| `loss_load` | decimal(10,2) | 否 | 停电负荷，kW | DMS |
| `ens` | decimal(12,2) | 否 | `loss_load × duration_h` | 计算字段 |
| `source_system` | enum | 是 | OMS/DMS/95598 | 系统标识 |

## 3. 计算公式

| 指标 | 公式 | 单位 | 说明 |
|---|---|---|---|
| SAIDI | `Σ(outage_users_i × duration_h_i) / total_users` | 小时/户·年 | 可换算分钟/户·年 |
| SAIFI | `Σoutage_users_i / total_users` | 次/户·年 | 事件去重后 |
| CAIDI | `SAIDI / SAIFI` | 小时/次 | SAIFI=0 时不可计算 |
| ASAI | `(1 - SAIDI / period_hours) × 100%` | % | 保留 4 位小数 |
| MAIFI | `Σ短时停电用户数 / total_users` | 次/户·年 | 阈值取 `momentary_threshold_min` |
| ENS | `Σ(loss_load_i × duration_h_i)` | kWh | 需负荷数据 |
| AENS | `ENS / total_users` | kWh/户 | 需负荷数据 |
| 事件贡献度 | `单事件 N_i×t_i / Σ(N_i×t_i) × 100%` | % | 用于帕累托分析 |

**精度约定**：SAIDI/CAIDI 保留 4 位小数（小时），SAIFI 保留 4 位小数，ASAI 保留 4 位小数（%），中间计算不提前舍入。

## 4. 判定阈值

| 判定项 | 配置键 | 未配置时示例 | 判定规则 |
|---|---|---|---|
| 标准分部 | `std_dlt836_part` | （空） | 留空＝按通用定义；分部号不写死，须业务确认 |
| 标准版本 | `std_version` | （空） | 留空＝以现行受控版本为准；版本不写死，避免错配 |
| SAIDI 目标 | `target_saidi_h` | 3.00 小时/户·年 | 实际值 ≤ 目标为达标 |
| SAIFI 目标 | `target_saifi` | 1.00 次/户·年 | 实际值 ≤ 目标为达标 |
| ASAI 目标 | `target_asai_pct` | 99.9000 % | 实际值 ≥ 目标为达标 |
| 短时停电阈值 | `momentary_threshold_min` | 3 分钟 | `duration_h` ≤ 阈值判短时 |
| 限电/避峰是否计入 | `include_curtailment` | false | 按开关单列或计入 |
| 自然灾害是否计入 | `include_natural_disaster` | false | 按开关单列或计入 |
| 事件有效性 | — | 见 §5 | 用户数、时长、类型合法 |

> 阈值唯一事实源：`template.yaml` 的 `config[]`。上表默认值仅为未配置时的示例，均为**示例值，需业务确认**，不得表述为法定考核目标。

## 5. 常见脏数据与清洗规则

| 编号 | 脏数据形态 | 识别规则 | 清洗动作 | 是否阻断指标 |
|---|---|---|---|---|
| C1 | 停电用户数超过总数 | `outage_users > total_users` | 整条剔除，标“用户数越界” | 是 |
| C2 | 结束早于开始或时长为 0 | `end_time ≤ start_time` | 剔除，标“时间非法” | 是 |
| C3 | 事件重复 | 同 `event_id` 多条 | 去重保留最新 | 是 |
| C4 | 事件类型缺失 | `event_type` 空或非枚举 | 单列“未分类”，不计入分子 | 是 |
| C5 | 用户口径混用 | `user_scope=混合` 且未分列 | 分口径重算，禁止合并 | 是 |
| C6 | 同用户同时段重复计时 | 事件时间重叠且用户相同 | 取并集时长，避免重复计时 | 是 |
| C7 | 跨期事件归属错误 | 事件跨越 `period_end` | 按开始时间归属或按业务规则拆分 | 是 |
| C8 | 时长与起止不一致 | `duration_h` 与计算值差 > 0.01 | 以起止重算并标记 | 否 |
| C9 | 计划/故障标记与原因矛盾 | `event_type=计划` 但原因为故障 | 标“待核实”，暂不计入 | 是 |
| C10 | 短时停电混入长时统计 | 未标 `is_momentary` | 按阈值判定后分列 | 否 |

## 6. 验收用例（可判定）

给定统计期 8760 小时、总用户 10000 户（示例数据，已脱敏）：

| 事件 | 停电户数 | 时长(h) | 类型 | 预期处理 |
|---|---|---|---|---|
| A | 500 | 2 | 故障 | 计入 |
| B | 200 | 1 | 故障 | 计入 |
| C | 12000 | 1 | 故障 | 用户数越界，剔除 |

- **期望结论要点**：① SAIDI = 0.1200 小时/户·年；② SAIFI = 0.0700 次/户·年；③ CAIDI = 1.7143 小时/次；④ ASAI = 99.9986%；⑤ 事件 C 剔除并标注“用户数超过总数”；⑥ 事件贡献度 A 83.33%、B 16.67%。
- **判定方法**：数值误差 SAIDI/SAIFI/CAIDI ≤ 0.0001，ASAI ≤ 0.0001 个百分点；未剔除 C 判 FAIL。

## 7. 依据与待确认项

| 依据 | 用途 | 确认状态 |
|---|---|---|
| DL/T 836《供电系统供电可靠性评价规程》 | 指标定义与统计口径 | 名称与公式已核对；分部与版本由 `std_dlt836_part` / `std_version` 注入，**需业务确认** |
| 企业可靠性管理办法与年度指标 | 目标值、限电与灾害口径 | **需业务提供**；模板内目标与开关均为示例值，需业务确认 |
| OMS/DMS 事件字段映射 | 事件来源与原因分类 | **需业务确认** |

---

作者：Sam（@sam）
