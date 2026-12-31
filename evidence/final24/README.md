# 第 24 组答辩后整合验证

2026-12-31，雍致鸣。代码基线 5fea7b8 包含 5b1700b（范围、进度与接口）、9b7fee3（偏好与局部重排）、2509505（成员界面）、85bff8a（数据库精简）及 cdfd157（样本复核材料）。历史专题中“待复核”的状态以本记录更新。未改动演示数据库。

## 两项反馈

- 适用范围见[独立复核](../../docs/答辩后作业样本独立复核.md)。个人分工、连续工时、依赖交接和组长验收可由系统表达。两门课四份正式材料经非盲复核，完整支持 1 份，部分支持 3 份。另两份只作对照。全员同步、场地设备等仍需另行协调。便利样本不能代表高校总体。
- 负责人填[成员偏好](10_verify_preferences_saved.png)与进度，组长看[交接影响](15_verify_tasks_leader_impact.png)，复核[重排草案](scope-1440.png)后确认。另见[窄屏](scope-390.png)。图片来自隔离环境中的 Edge，数据为测试样例。此次未调用外部模型。

## 复测结论

1. 从仓库根目录以独立测试库运行 `python -m pytest tests -q`，316 项通过，0 跳过，1 条 Starlette 测试客户端依赖弃用警告。[逐项记录](pytest.xml)。前端目录的 `npm run typecheck`、`npm run build` 通过。
2. 在含 6affe96 历史对象的 Git 克隆中运行 `python -m scripts.replay_feedback11` 可复现[14 例对照](../feedback11/README.md)。整合后复算，旧版 13 例有方案、3 处违反现行约束。新版 11 例有方案、0 处违反，交接未知及需要扩大范围各 1 例，截止时间不足 1 例。相同 11 例两版总偏移为 255 和 135 分钟。此回放使用轻量算法，未重做历史压测或用户研究。
3. [浏览器记录](browser.txt)包含空库建组三人全流程、跨标签页找回与改密、20 MiB 附件与跨账号下载、偏好撤回及并发版本冲突、局部重排 v1 至 v2。两项偏好脚本分开运行，前者使用界面，后者通过 HTTP 写入成员偏好并从组长界面操作重排。

## 浏览器复现条件

在独立测试目录准备 Node.js、Playwright、Edge、项目 Python 环境和 PostgreSQL。每个脚本单独初始化空测试库，API 和 Vite 使用本机回环地址。不要启动持续运行的规划进程，验证脚本会按需运行一次。设置 STUDYFLOW_DATABASE_URL、STUDYFLOW_TEST_ORIGIN（前端）、STUDYFLOW_API_ORIGIN（后端）、STUDYFLOW_DEMO_PASSWORD（至少 12 位测试口令）、STUDYFLOW_TEST_PYTHON 以及指向 Edge 的 STUDYFLOW_CHROME 和 STUDYFLOW_CHROMIUM。

- 空库运行 `python -m backend.app.db` 后设置 STUDYFLOW_REGISTER_THREE=1，执行 `node scripts/verify_assignment_flow.cjs`。该模式会真实注册三个测试账号，只在隔离环境使用。
- 其他场景取消该变量，在各自测试库初始化后运行 `python -m scripts.seed_demo`。分别用 Node 运行 scripts 下的 verify_accounts.cjs、verify_file_upload.cjs、verify_feedback10.cjs、verify_feedback11.cjs。日常演示请参阅 [Windows 指南](../../docs/Windows-demo.md)。
