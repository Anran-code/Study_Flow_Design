# 答辩后改进 #10　验证证据

**负责人**：董泽福（前端与调研）；Codex 辅助编码、测试与整理。  
**范围**：成员偏好收集界面、进度补报与影响视图的前端接入，以及作业样本独立复核。后端接口与校验来自 PR #12（雍致鸣，5b1700b），偏好选时、局部重排与差异展示来自 PR #13（李一芃，9b7fee3）。  
**分支**：`dong-feedback-code`（本地工作区；从 `9b7fee3` 切出，含 #12、#13；本轮改动保留在工作区、未提交，由用户 commit、push 并创建 PR；不代表已经合并或部署）。

界面说明见 [答辩后偏好与进度界面说明](../../docs/答辩后偏好与进度界面说明.md)，样本复核见 [答辩后作业样本独立复核](../../docs/答辩后作业样本独立复核.md)，后端契约见 [范围与进度接口](../../docs/答辩后范围与进度接口.md) 与 [偏好选时与局部重排](../../docs/答辩后偏好选时与局部重排.md)。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `screenshots/01–05` | 开发期偏好页：初始未填写、保存首选、接受提前+通知 30 分钟、首选与避开双窗口、撤回后未填写 |
| `screenshots/06–09` | 开发期任务页：进行中入口、本人补报与影响面板、组长影响视图、并发冲突保留草稿 |
| `screenshots/10–15` | `verify_feedback10.cjs` 在全新库的截图：保存、双窗口、冲突、进行中、补报、组长影响 |
| `verify_feedback10.log` | 全新库 `studyflow_feedback10_verify2` 上 7 项检查的原始命令输出 |
| `manual-browser-transcript.txt` | 开发期三组浏览器脚本的人工整理输出，含一次失败尝试的原因与修正 |
| `pytest_feedback10.log` | 合并运行 `test_feedback.py` 与 `test_handoff_limits.py -k "not CP_SAT"` 的原始输出：13 passed, 5 deselected |
| `pytest_feedback_only.log` | 单独运行 `tests/integration/test_feedback.py` 的原始输出：8 passed（含 4 条课程链） |
| `02_任务书样本登记表.xlsx` | 工作簿 v1.1（与主交付包 `deliverables/答辩后改进/02_任务书样本登记表.xlsx` 同哈希）；正式双评 4 份/2 门课 + 扩展对照 6 份/4 门课 |
| `workbook_feedback10.xlsx`、`build_taskbook_workbook.py` | 生成工作簿的 source 与更新后的生成脚本，供复核与重生成 |

可复测浏览器脚本位于仓库 [scripts/verify_feedback10.cjs](../../scripts/verify_feedback10.cjs)；实现代码见 `frontend/src/pages/PreferencePage.tsx`、`ProgressFeedback.tsx`、`TasksPage.tsx` 与 `frontend/src/lib/feedback.ts`。

## 2. 浏览器验证

**环境**：Windows、Chromium（`C:/Program Files/Google/Chrome/Application/chrome.exe`）、Playwright；视口 1366×950，时区 Asia/Shanghai。API 8014、Vite 5176，指向全新迁移并 `seed_demo` 的隔离库 `studyflow_feedback10_verify2`。Node 的 playwright 模块来自本机开发依赖目录（`NODE_PATH`）。

**步骤**（在新库上执行一次）：

1. `li` 登录，进入 `/preferences`，新增首选时段并保存，重载后偏好仍在。
2. 勾选“接受提前开始的建议”，最短通知自动为 30 分钟；保存后新增避开时段并保存，共 2 条。
3. 再新增一条首选时段但不保存；用 `yong` 通过真实接口新建一个任务，使作业输入版本递增；`li` 点击保存，收到 409 `STALE_INPUT`，页面保留 3 条草稿并提示刷新。
4. 点击“刷新最新版本”，草稿保留；再次保存成功，共 3 条。
5. 撤回偏好，重载后回到“未填写”。
6. `li` 在“任务与依赖”开始自己的任务，补报剩余 30 分钟并勾选“暂时无法估计”；页面显示“已补报”与影响面板“交接未知”。
7. `yong` 打开任务页，看到相同的影响摘要与“已补报：剩余 30 分钟”；页面不显示成员的偏好明细。

**结果**：`verify_feedback10.log` 中 7 项 PASS + 总结行 PASS，退出码 0。脚本用真实浏览器、真实 HTTP 与独立数据库，不用模拟接口。
**说明**：首次并发测试用“标记阻塞”抬高版本未触发冲突；核对服务端代码后确认阻塞不递增 `input_version`，改用新增任务这一真实规划输入变更，测试通过。过程记录见 `manual-browser-transcript.txt`。

**重启复测**：脚本假定全新 `seed_demo` 库（偏好为空、`group-a-task` 为 TODO）。先建新库并迁移、seed，再启动 API（`STUDYFLOW_DATABASE_URL` 指向该库）与 Vite（`STUDYFLOW_API_ORIGIN` 指向 API），然后：

```powershell
$env:STUDYFLOW_TEST_ORIGIN = 'http://127.0.0.1:5176'
$env:STUDYFLOW_DEMO_PASSWORD = '<seed_demo 使用的密码>'
$env:STUDYFLOW_CHROMIUM = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
# 本机未安装根级 node_modules 时，让 Node 找到 Playwright：
$env:NODE_PATH = '<本机 node_modules 路径>'
node scripts/verify_feedback10.cjs
```

## 3. 后端回归与样本链

在分支工作区根目录、隔离测试库上运行（本机 runtime 缺 `ortools`，CP_SAT 不参与本次验证）：

```powershell
python -m pytest tests/integration/test_feedback.py -q -p no:cacheprovider
python -m pytest tests/integration/test_feedback.py tests/solver/test_handoff_limits.py -q -k "not CP_SAT" -p no:cacheprovider
```

- `tests/integration/test_feedback.py`：**8 passed**。含 `test_course_chain` 的 4 条课程链 SAD-I、SAD-II、SAD-III、CST3492-B；链为 3 个模拟任务、每项 30 分钟，只证明代表性流程可运行。
- 合跑并排除 CP_SAT：**13 passed, 5 deselected**（feedback 8 + LIGHTWEIGHT 5）。
- `tests/solver/test_handoff_limits.py` 的 5 个 CP_SAT 用例因本机运行时 `ModuleNotFoundError: No module named 'ortools'` 失败，属环境问题，未在本机验证 CP_SAT 路径；LIGHTWEIGHT 5 项通过。
- PR #12 的 [验证记录](../feedback9/README.md) 另记录整套回归 290 / 0 / 0 与兼容性补测 41 / 0 / 0；那是 #12 的记录，不是本次复跑，且两轮有重复用例，不能相加。

## 4. 样本独立复核与指标

详见 [答辩后作业样本独立复核](../../docs/答辩后作业样本独立复核.md) 与工作簿 v1.1。

- **正式双评（建议报告采用）**：4 份 / 2 门课，SAD-I 完整支持，SAD-II、SAD-III、CST3492-B 部分支持，不适用 0、待核实 0；完整支持 **1/4 = 25.0%**。
- **扩展对照（非正式双评）**：6 份 / 4 门课，完整 1、部分 4（含 S04 编译原理）、待核实 1（S05 软件工程课程设计，课程级）、不适用 0；完整支持 1/6 ≈ 16.7%。
- **边界**：非盲复核（已读 #12 初评）；SAD-I/II 也经 #13 复核；CST3492-B 仅有脱敏摘要、原文未上传；S04/S05 未做正式双评。便利样本、主观判定，不外推“多数/大多数”，不报告总体 95% 置信区间。正式指标由雍致鸣最终确认。
- **工作簿**：5 表结构保留，新增 S06；S01–S03、S06 状态“纳入”并填初评甲（雍）/初评乙（董）/复核结论；S04/S05 状态“补充”；公式汇总只计“纳入”，故正式公式为 1/4=25%。S04/S05 已由此前流程复现记录支撑（S05 仅 3 任务切片），不计入正式双评。

## 5. 限制

- 以上为模拟账号、隔离库、模拟任务链与 Playwright 浏览器检查，不代表真人试用、真实课程提交、整学期要求、已合并或已部署。
- 界面没有实现偏好自由文本、AI 解析、任务级/范围级偏好、跨作业复用、自动拆分剩余工时、主动推送延期或自动催报；这些不在本轮实现范围。
- 工作簿中 S04 的原始 PDF 在 authors 本机路径上，不在仓库内；S05 为课程级整学期材料，判定单元与截止日期仍待确认；CST3492-B 原文未上传。相关置信限制已在复核文档与工作簿中列明。
- 本机 CP_SAT 未验证；PR #12 的 290 回归仅为记录引用。
