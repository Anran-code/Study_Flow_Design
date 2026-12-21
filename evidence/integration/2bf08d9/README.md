# StudyFlow 主分支联合验证

2026-12-21 在 Windows 上验证 [2bf08d9](https://github.com/Anran-code/Study_Flow_Design/commit/2bf08d95b4a8eb1c8cf84348cd8ba8c834986be7)。本轮未发现阻塞主流程的问题。

| 检查 | 结果与证据 |
|---|---|
| 后端与算法 | [202 项通过](tests.txt)，无跳过。Starlette TestClient 对 httpx 的弃用警告 1 条。 |
| 前端与协作 | npm run build 成功。[代理流程 12/12](proxy.txt)、[协作 28/28](verify_collaboration.mjs.txt)、[权限与依赖 12/12](regression_review_fixes.mjs.txt)。另用 probe_cycle_trigger.py 直接写入循环依赖，数据库拒绝更新。 |
| 双会话可用时间 | [85/85](avail.txt)。覆盖 409 冲突、断网保留输入、跨周日期及旧响应迟到。两个批量入口重新预览后只写当前周。 |
| 计划确认 | [异常恢复](plan.txt)、[首次排程与重排](fresh.txt)、[过期与重新生成](expiry.txt)均通过。确认提交后模拟 503 和断线，核实后分别得到 v1 和 v2，未产生重复版本。两种算法均显示 5 分钟预留提示。 |
| 通知 | [三账号核对](notifications.txt)。过期场景重新生成并确认 v1 后，通知 Worker 连续执行两次。三个账号分别登录查询个人通知，各仅收到一条，指向同一正式版本。 |

## 复现条件

- Python 3.14.6、PostgreSQL 17.12、Node 24.14.1、Edge 159.0.4402.55。使用单独初始化的本机 PostgreSQL 实例，端口 15463。测试库 studyflow_test 与浏览器演示库 studyflow 分开。仅在隔离库重置数据。
- 执行 `python -m pytest tests -q --tb=short`。前端执行 `npm run build`。启动本机 Uvicorn 8000 和 Vite 5173，按 backend/README.md 初始化演示用户。分别运行 scripts 下的 verify_browser_flow.mjs、verify_collaboration.mjs、regression_review_fixes.mjs 和 probe_cycle_trigger.py。
- 每组规划场景前重新初始化隔离演示库。Playwright 指向本地 Edge，设置 STUDYFLOW_CHROME 和 STUDYFLOW_TEST_PYTHON。运行 `node scripts/verify_plan_review.cjs`，再分别带 `--fresh`、`--expiry` 重跑。脚本按需启动真实规划 Worker。外部 AI 关闭，验证了降级路径。
- 保留最后一组确认结果，连续两次运行 `python -m backend.app.worker --once`，分别以 yong、li、dong 登录，通过 Vite 请求 `/api/me/notifications`，核对条数、收件人与版本。
- 双会话测试使用独立实验账号 exp06。临时副本将 verify_availability_conflicts.mjs 的 Chrome 和 Python 路径替换为 Edge 与本机虚拟环境，使用独立浏览器配置目录并移除禁用沙箱参数。测试断言和业务代码未修改。

本轮覆盖本机功能联调。未复测最终版本负载、受限资源环境、真实模型质量或多机部署。
