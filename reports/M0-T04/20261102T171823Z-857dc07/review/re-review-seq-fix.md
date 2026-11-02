# 定向复审：seq 推进修复（提交 857dc07）

- 审查者：另一独立子代理（只读、独立上下文）
- 复审对象：上一轮 [1] 阻断项（seq 提前推进导致任务永久被判 `ASTER-AGENT-SEQ-INVALID`）
- 说明：**内部审查不等于验收。**

**阻断项状态：CLOSED**

依据（`apps/desktop/src/main/lifecycle/agent-supervisor.ts`）：
- 投递抛错：`set` 已移入 `try` 内 `postMessage` 成功之后（:173-181），抛错走 catch 直接 settle，序号不占用。
- 已 abort：已取消请求在 `pending.set` 与投递之前直接 reject（:157-160），不占用序号；投递后 abort 时消息已送达，`set` 已执行，主进程与 worker 同步前进。
- 超时：`set`（:176）早于计时器注册触发的超时（:168-172）完成，消息已投递则 seq 必然后进，不会回退。

**是否引入回退：否。**
- 并发下序号重复不存在：`request` 体内 `get`/`post`/`set`（:135、:174、:176）在同一不可交错的同步块内，并发调用仍严格 +1。
- `set` 只做覆盖、无回退；重启路径仍在 :242 清表，与 worker 新进程一致。

**实测用例通过数：13 passed（2 个文件；agent-supervisor 9 个）。**

**新增用例**（`agent-supervisor.test.ts:253-269`）确有断言：`failNextPost` 真抛错（:95-100），断言返回 `ASTER-AGENT-UNAVAILABLE`，再断言重试 `seq === 1` 且回包后 `resolve` 为 `seq:1`。不足：未用假 worker 校验期望值；超时路径“seq 保持前进”缺少专门断言（仅靠代码顺序保证）。

**残余风险（非本次回退）**：投递成功但消息被静默丢弃时主进程仍前进，会与 worker 期望值长期失配；该问题旧实现同样存在。

本审查为内部审查，不等于验收；审查者独立上下文，未读取实现方对话。
