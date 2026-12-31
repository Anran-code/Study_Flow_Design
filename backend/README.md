# 雍致鸣负责的后端

> 2026-12-11：李一芃已接入规划、草案查询、轻量/CP-SAT和独立Worker，见[规划交接](../docs/李一芃_实现交接.md)。完整对照依赖为requirements-planning.lock.txt。下文保留雍的基础模块说明，种子草案仍不是算法输出。

这是可运行的后端实现，包含会话/CSRF/当前角色、可用时间、正式计划确认、历史查询与站内通知。没有提供排程求解器或作业协作页面；这两项分别由李一芃和董泽福接入。演示草案由显式种子脚本建立，不能将其声称为算法生成。

## 运行（从仓库根目录）

从旧版升级前，请先阅读[九张业务表的设计、备份与回退说明](../docs/数据库精简与回归核对.md)。直接运行迁移命令前需备份原数据库。

本机实际验证环境：Windows、Python 3.13.15（项目虚拟环境）、PostgreSQL 17.12。库版本固定在 requirements.lock.txt。本机默认python曾报告不同版本，以虚拟环境解释器输出为准。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.lock.txt
```

准备PostgreSQL，可用已有数据库，也可从[官方Windows下载入口](https://www.postgresql.org/download/windows/)链接的[EDB二进制包](https://www.enterprisedb.com/download-postgresql-binaries)解压。运行时不放入Git。此电脑已提取到`.data/runtime/pgsql`。

```powershell
# 首次仅创建本项目数据库，后续复用；不覆盖已有数据。
.\scripts\Start-Database.ps1
# 其他机器可传 -PgBin 'C:\path\pgsql\bin'
. .\.data\database-env.ps1
.\.venv\Scripts\python.exe -m backend.app.db
```

若使用自己的PostgreSQL，设置STUDYFLOW_DATABASE_URL，然后执行迁移。迁移账号需有建表及btree_gist扩展权限。开发脚本中的本地账号有数据库管理权限，不代表生产环境最小权限方案已经完成。

```powershell
# 仅首次演示初始化时指定一个本地口令，避免提交到仓库。
$env:STUDYFLOW_DEMO_PASSWORD = Read-Host '设置演示账号口令（至少12字符）'
.\.venv\Scripts\python.exe -m scripts.seed_demo
Remove-Item Env:STUDYFLOW_DEMO_PASSWORD
# 启动API，访问 http://127.0.0.1:8000/docs
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
```

种子账号yong/dong/li使用刚设置的同一演示口令。yong是group-a负责人，dong是group-b负责人，li同时参加两组；种子脚本只接受空数据库，不提供自动清空。数据库连接口令保存在被忽略的.data/database-env.ps1，不要上传该文件。Read-Host普通输入适用于本机演示，录屏时不要展示口令输入过程。

另开终端运行通知Worker：

```powershell
. .\.data\database-env.ps1
.\.venv\Scripts\python.exe -m backend.app.worker
# 单批处理：末尾加 --once
```

使用完毕Ctrl+C停止API/Worker；`scripts/Stop-Database.ps1`停止本项目数据库，数据保留。Start-Database只绑定127.0.0.1。默认会话Cookie带Secure；本机HTTP演示脚本设为false，HTTPS部署应恢复true。应用不自动加载.env，请用进程环境变量或自己的部署配置注入。

## 最小演示

1. POST /api/auth/login，用yong登录。浏览器保存HttpOnly会话Cookie；响应中的csrfToken作为所有后续写请求的X-CSRF-Token。
2. GET /api/me、GET /api/me/availability；调用预览并检查结果，再PUT保存。preview响应中的requiresConfirmation是提示字段，提交PUT前移除，其他三个字段直接沿用。
3. 使用种子草案group-a-proposal，向`/api/workspaces/group-a/assignments/group-a-assignment/plan-confirmations`提交下列请求，另带Idempotency-Key。
4. GET .../plans查看当前版本，再GET .../plans/{revisionId}查看完整快照；相同键与请求体重试返回原回执。
5. 用dong登录确认group-b-proposal（路径对应group-b），同一人的重叠时段应返回SCHEDULE_CONFLICT。
6. 运行Worker，查询/api/me/notifications；再运行不会重复产生通知。

```json
{"proposalId":"group-a-proposal","expectedBasisToken":"demo-basis","expectedBasePlanRevisionId":null}
```

种子里的时间相对初始化日生成。不要先修改li的可用版本再期望旧草案确认成功：版本变化后应返回STALE_PROPOSAL；正式重算由李一芃模块接入。Swagger可浏览字段，但带Cookie/CSRF的请求建议前端请求层或HTTP客户端统一设置。

## 验证与接口导出

```powershell
. .\.data\database-env.ps1
.\.venv\Scripts\python.exe -m pytest -q --junitxml=evidence/consistency/junit.xml
.\.venv\Scripts\python.exe -m scripts.export_openapi
```

测试要求STUDYFLOW_TEST_DATABASE_URL，缺失时数据库测试会明确跳过；不能将跳过计为通过。测试在指定测试库创建随机sf_test_开头的schema，完成后只清理该schema。不要指向生产库。并发测试使用独立连接和线程屏障；schema清理仅为测试夹具，与产品删除功能无关。

[OpenAPI](../docs/openapi.json) · [个人交接](../docs/雍致鸣_实现交接.md) · [验证报告](../evidence/consistency/验证报告.md)

## 本地成果文件

已有环境升级时，加载目标数据库环境变量后在项目根目录运行 python -m backend.app.db，再重启 API。007_evidence_files.sql 新增附件表，保留原链接和账号。无需重新初始化演示数据。

- 在作业的 evidence 路径下 POST /files，二进制请求体使用 application/octet-stream，查询参数提供 filename、可选 label 以及 taskId、requirementId、replace 三者之一。taskId 从服务端读取关联要求，限任务负责人和管理者提交。直接补交要求或替换现有成果仅限管理者。
- 文件大小为 1 到 20,971,520 字节。PostgreSQL 在一次事务中保存成果、关联关系及文件内容。列表只读取元数据。GET /{eid}/file 按当前会话和小组成员身份下载。归档后仍允许下载。替换或移除成果会清除旧文件，变更记录保留旧文件名。
- 文件由当前后端服务保存。组员需要连接同一服务和数据库才能互相下载。Git 拉取只同步程序。演示版不提供在线预览、内容扫描或版本恢复。
