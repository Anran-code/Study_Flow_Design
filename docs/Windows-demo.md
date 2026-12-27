# StudyFlow Windows 演示交接

从仓库根目录双击脚本。两个入口使用同一份本地数据库配置，适用于 Windows 本机演示。无需复制其他同学的 .data 或 .venv 目录。

## 1. 获取版本

**复测 [PR #7](https://github.com/Anran-code/Study_Flow_Design/pull/7) 时**，下方命令里的分支名都使用 `codex/li-ai-scheduling`。如果页面没有“AI 智能排程”入口，请先核对分支并重启本目录的服务。

先保存自己的改动。在已有仓库的终端执行以下命令。

```powershell
git fetch origin
git switch codex/yong-workbench-fixes
git pull --ff-only origin codex/yong-workbench-fixes
```

首次获取也可以直接克隆分支。

```powershell
git clone --branch codex/yong-workbench-fixes https://github.com/Anran-code/Study_Flow_Design.git
cd Study_Flow_Design
```

## 2. 启动

建议使用 Python 3.13、Node.js 24（含 npm）、PostgreSQL 17（含 pg_ctl、initdb、pg_dump、pg_restore）。确保 python、node、npm 在 PATH 中。脚本会查找 PostgreSQL 17 默认安装目录、项目的 .data/runtime/pgsql/bin 和系统 PATH。自定义位置可在同一 PowerShell 窗口中指定。

```powershell
$env:STUDYFLOW_PG_BIN = 'D:\PostgreSQL\17\bin'
.\Start-StudyFlow.cmd
```

- 双击根目录 [Start-StudyFlow.cmd](../Start-StudyFlow.cmd)。首次联网准备虚拟环境和前端依赖，调用 Start-Database.ps1 初始化独立数据库，应用迁移，然后启动 API、排程进程、通知进程和前端。默认关闭外部 AI。若 PowerShell 不允许运行项目脚本，按本机策略处理，启动器不会修改系统策略。
- 打开 [工作台](http://127.0.0.1:5174/workbench)，优先使用 Edge。首次进入空库请注册，保存恢复码。组长创建作业和小组，侧栏“另开账号”可注册另外两人。**不会自动生成预置账号。**
- 已有数据库会沿用配置并执行增量迁移。更新代码前请退出旧服务，避免复用旧进程。默认前端 5174、API 8001，新建数据库用 15465，已有项目沿用本目录 .data/database-env.ps1 配置的端口。端口冲突时先检查占用，日志在 .data/start-*.log 和 .data/postgres.log。
- 可在“任务与依赖 → 添加成果 → 本地文件”上传[模拟记录表](图书馆座位记录样例.csv)，单个文件上限 20 MB。用组长账号下载、核验。任务全部验收、要求全部确认且关联成果都核验后，返回工作台结束作业并归档。
- 每人自行启动时，账号、作业和附件仅属于各自电脑。想演示同一小组请在同一台电脑上使用多个标签页。推送代码不会同步本地数据。

## 3. 在网页中启用 DeepSeek（可选）

默认启动器给排程进程设置了 `STUDYFLOW_AI_ENABLED=false`。仅在别的窗口设置密钥，或运行一次 `Test-DeepSeek.ps1 -Live`，都不会改变这个进程。以下操作只替换本机的排程进程，保留 API、网页、通知服务和数据库。

### 切换排程进程

**第一步，找到默认排程进程。** 按第 2 节正常启动。等现有排程结束，在仓库根目录打开 PowerShell。下面的命令只列出当前目录的排程进程编号，不会输出密钥。

```powershell
$check = @'
from pathlib import Path
import psutil
workers = [p.pid for p in psutil.process_iter(['cwd', 'cmdline'])
           if 'backend.app.planning.worker' in (p.info['cmdline'] or [])
           and p.info['cwd'] and Path(p.info['cwd']).resolve() == Path.cwd()]
print(workers)
'@
.\.venv\Scripts\python.exe -X utf8 -c $check
```

如果是前台排程进程，在它的窗口按 Ctrl+C。对于启动器创建的后台进程，在任务管理器的“详细信息”中按上一步列出的 PID 核对并结束对应的排程进程。再次运行列表命令，确认返回 `[]`。不要同时运行两个排程进程，否则请求可能被离线进程取走。

**第二步，启动 AI 排程进程。** 在同一仓库根目录运行以下命令，等提示出现后再粘贴自己的 DeepSeek API Key，按回车。输入不会回显。密钥只给本次排程进程及其计算子进程使用，不需要编辑配置文件。

```powershell
. .\.data\database-env.ps1
$startAI = @'
import getpass, os, sys
import subprocess
if not sys.stdin.isatty():
    sys.exit('Use an interactive PowerShell window')
key = getpass.getpass('DeepSeek API Key: ').strip()
if not key:
    sys.exit('Missing key')
os.environ.update(STUDYFLOW_AI_ENABLED='true', STUDYFLOW_AI_PROVIDER='deepseek', DEEPSEEK_API_KEY=key)
print('Starting AI worker...', flush=True)
subprocess.run([sys.executable, '-m', 'backend.app.planning.worker'], check=True)
'@
.\.venv\Scripts\python.exe -X utf8 -c $startAI
```

出现 `Starting AI worker...` 后保持窗口开启。如果窗口没有报错并一直在等待，说明排程进程正在运行，首次生成草案时才会验证密钥并可能产生费用。不要把密钥写进命令、聊天、截图或 Git。结束体验时，等排程完成再按 Ctrl+C，重新运行 `.\Start-StudyFlow.cmd` 即可恢复离线排程。

### 判断是否使用了 AI

用组长账号打开[排程与计划确认](http://127.0.0.1:5174/plans)，选择“AI 智能排程”，点选任务插入编号，填写例如“T1 尽量排在晚上，周三留空”，点击“生成 AI 草案”。模型会收到输入的文字、编号、工时、依赖和候选时段，请使用演示数据。常规排程里的“AI 解析偏好”仅用于选择预设偏好。

优先点选任务编号。要明确引用唯一的任务名，可以写 `「整理资料」优先`。例如第二项任务名是 `1`，请用 `T2` 或 `「1」` 引用它，`T1 安排在 19:00` 中的数字会保持原样。重名时只能用编号区分。

| 当前草案上方的提示 | 如何处理 |
|---|---|
| “AI 智能排程” | 模型选择的时段已通过校验。核对偏好后再决定是否确认。 |
| “轻量排程”并显示“已自动改用轻量排程” | 系统已降级。按提示检查是否有离线进程、密钥是否有效、可调整任务是否超过 12 项。解决原因后重新生成草案。 |
| “作业要求或任务已变化”或名称有歧义 | 本次未调用模型。刷新并重新核对任务编号，删除歧义名称后点选对应任务。 |

任务改名、增删或要求更新后，请核对最新任务列表再填写偏好。即使任务编号没变，旧名称也可能已经指向另一项任务。

检查本次生成的草案，不要把旧草案的标签当作本次结果。只做复测时无需点击“确认”，未确认的草案不会占用时间。

## 4. 清空本地演示数据（可选）

**只在需要从注册重新开始时执行，正常启动和升级无需清库。**

1. 等排程结束并关闭所有 StudyFlow 标签页，避免浏览器保存的草稿影响下一轮演示。
2. 双击根目录 [Clear-StudyFlow.cmd](../Clear-StudyFlow.cmd)，核对数据库路径、端口及数量。直接回车取消。只看范围可在 PowerShell 运行 `.\Clear-StudyFlow.cmd --check`。
3. 大写输入 `RESET` 并回车。脚本锁定业务表，先备份并验证文件可读取，随后在事务中清空并检查结果。备份或校验失败时不会提交清空操作。
4. 这会删除全部账号、恢复码、会话、小组、邀请、作业（含归档）、要求、任务、附件、日历、排程、通知和变更记录。保留结构、迁移记录、配置和备份。不会处理 studyflow_test、其他目录的数据库、Git 仓库或原始上传文件。
5. 成功后重新打开启动脚本并注册。登录页列出的演示账号仅在另行初始化种子数据后存在。

备份在本仓库 .data/backups 下，包含账号数据和附件，不包含登录会话。请勿分享或提交该目录。需要恢复时先用 pg_restore 将指定 .dump 文件还原到单独的空数据库，核对内容后再决定是否切换。旧的 scripts/reset_demo.py 会重建样例数据，和本清空脚本用途不同。

## 5. 本轮验证

Windows 本机启动及重复启动检查通过。隔离集群中实测取消保留数据、确认后清空、数据库停止时自动启动、备份恢复。还原后核对了 3 个账号和模拟附件的原始字节。当前版本清理 26 张业务表，保留 schema_migration；表清单不匹配时停止。
