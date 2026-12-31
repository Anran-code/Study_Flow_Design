# #9 答辩后验证记录

2026-12-31，雍致鸣。基线为 #7 的 6affe96。本轮使用固定时钟、三名合成账号和独立 PostgreSQL 测试库，不读取演示数据，不调用外部模型。Codex 辅助实现并复测。接口与两份脱敏样本见[答辩后范围与进度接口](../../docs/答辩后范围与进度接口.md)。

## 进度回放

使用同一组输入，两人可用 09:00 至 13:00，甲的 X 原定 09:00 至 10:00，乙的 Y 依赖 X，原定 10:00 至 11:00。生成时保留五分钟给组长确认。前五例截止 13:00，第六例 Y 截止 11:30。无成员额外偏好。

| 当前状态与策略 | 6affe96 的 Y 起点 | 本轮 Y 起点或结论 |
|---|---|---|
| 09:25 已验收，保留 | 10:00 | 10:00 |
| 09:25 已验收，尽早 | 09:30 | 09:30 |
| 09:25 待验收，尽早 | 10:00 | 10:00 |
| 10:10 仍进行中，保留 | 10:15 | NEEDS_INPUT，HANDOFF_UNKNOWN，无可确认草案 |
| 10:40 已验收，保留 | 10:45 | 10:45 |
| 10:40 已验收，保留，提前截止 | 不可行 | 不可行，45 分钟可用，缺 15 分钟 |

在仓库根目录运行 `python -m scripts.replay_handoffs`。对照 [原始输入与基线](before.json) 和 [本轮输出](after.json)。新增单测也模拟草案产生后才跨越交接时间、提前意愿和通知时间变化。手动候选、轻量算法、CP-SAT 及 AI 先经过共用准备逻辑。确认按当前时钟再次检查。

## 测试记录

使用独立空库设置 STUDYFLOW_TEST_DATABASE_URL，安装项目依赖后运行。XML 仅保留用例与结果，移除计算机名称。

| 阶段 | 复现命令 | 通过 / 失败 / 跳过 |
|---|---|---|
| 本轮整套回归，兼容性补丁前 | `python -m pytest tests -q` | [290 / 0 / 0](suite9.xml) |
| 兼容性补丁后，#7 基线上专项复测 | `python -m pytest tests/integration/test_feedback.py tests/solver/test_handoff_limits.py tests/integration/test_ai_scheduling.py tests/integration/test_collaboration_planning.py -q` | [41 / 0 / 0](finalchecks.xml) |
| 本轮修改临时叠加 #8 的 85bff8a | `python -m pytest tests/integration/test_compact_schema.py tests/integration/test_feedback.py tests/solver/test_handoff_limits.py -q` | [22 / 0 / 0](nine.xml) |

三轮存在重复用例，不能相加。每次出现同一条 TestClient 依赖弃用警告。前端 `npm run typecheck` 与 `npm run build` 通过。本轮未进行真人试用、浏览器端新表单测试或全量负载复测。

首次叠加 #8 时 9 项失败。该分支的权限查询只返回指定列，缺失个人偏好字段。调整为在权限检查后按需读取，迁移前排队的旧请求按无新增偏好处理。再次叠加后 22 项通过。此记录只证明列出的组合测试，不表示 #8 已合并。

## 交叉复核提示

请 #10 复核四份任务书的判定与界面请求格式，请 #11 比较手工和自动排程处理升级前后的差异。在提交前再次核对实际采用的分支。当前代码不含软偏好评分、自动拆分工时和后台超时通知。
