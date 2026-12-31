# StudyFlow — Part III 设计细化与实现

**答辩后整合版 · 2026-12-31**　[三人联调与复现](evidence/final24/README.md) · [适用范围](docs/答辩后作业样本独立复核.md) · [成员偏好与局部重排](docs/答辩后偏好选时与局部重排.md)

建议在新目录检出 `codex/final-group24`。成员先填写可用时间，在“我的排程偏好”中设置期望时段与提前限制。任务进展有变化时由负责人补报，组长核对影响后在计划页选择局部重排，确认后才替换正式计划。此流程无需模型密钥。下文与各专题的历史实验按原版本记录。

**Windows 演示**　[启动与交接指南](docs/Windows-demo.md) · [启动系统](Start-StudyFlow.cmd) · [清空本机演示库](Clear-StudyFlow.cmd)

下载完整分支后双击 Start-StudyFlow.cmd。已有账号直接登录，新库请注册。清空脚本会删除全部账号和附件，日常启动无需运行它。

**2026-12-22 合并验收**　[九项交付索引](deliverables/README.md) · [功能联调](evidence/integration/2bf08d9/README.md) · [性能复测](evidence/performance/2bf08d9/README.md)

管理者可以在计划页首次排程、重新排程、比较变化并恢复中断的请求。可选用 DeepSeek 解析偏好，默认关闭。独立 Worker 生成的草案需要人工确认才会生效。请参阅[实现交接及本地联调](docs/李一芃_实现交接.md)、[联调记录](evidence/agent/联调记录.md)和[算法验证报告](evidence/scheduling/验证报告.md)。

第 24 组｜组长：雍致鸣（2452016）｜成员：董泽福（2451201）、李一芃（2454326）

StudyFlow 面向高校课程小组作业，把要求条目、任务及依赖、成员可用时间、排程草案、人工确认的正式计划和交付证据连接起来。本阶段将已有需求与设计做成可运行原型，通过实验判断关键设计是否成立。

运行方式见[后端 README](backend/README.md)与[前端 README](frontend/README.md)。协作模块的原始交接见[董泽福实现交接](docs/董泽福_实现交接.md)。已完成两项小样本用户实验。真实模型仅验证单次接通，模型质量和受限资源容量待测。

## 从这里开始

**2026-12-04教师反馈已纳入**：[落实方案](docs/教师反馈落实方案.md)补内部流程、模型/Worker边界与成本恢复规则，优先探索轻量排程和减少重复工作；实验结论和局限见[交付索引](deliverables/README.md)。

1. 阅读 [项目分工](项目分工.md)，找到本人工作包、交接和验收条件。
2. 阅读 [进度与迁移说明](进度与迁移说明.md)，了解已完成的设计和未验证的假设。
3. 三人按 [接口与协作约定](docs/接口与协作约定.md) 统一字段，再开始各自实现。
4. 按 [实施范围与验收](docs/实施范围与验收.md) 打通演示闭环；按 [验证与证据计划](docs/验证与证据计划.md) 记录实际结果。

| 路径 | 用途 |
|---|---|
| [design/](design/README.md) | 当前设计工作副本，后续随代码和实验修订 |
| [references/part1/](references/part1/第24组_StudyFlow_SRS.md) | Part I SRS、概念、图源、原型、25 个排程案例和用户实验材料 |
| [references/part2/](references/part2/提交索引.md) | Part II 整合包原样展开的历史快照；保留旧期限与旧分工作为历史 |
| [references/part2/presentation-latest/](references/part2/presentation-latest/) | 后来更新的 11 页 PPT 和两份讲稿；快照根目录中的旧 PPTX 是较早版本 |
| [references/assignment/](references/assignment/) | Assignment 1、2、3 正式要求 |
| [references/repository-differences/](references/repository-differences/README.md) | 旧仓库正文与整合包不同的 14 个文件，供追溯 |
| [docs/](docs/) | 本阶段实施、依赖、验证、提交和开发记录 |
| backend/、frontend/、tests/、infra/、scripts/ | 前后端、排程及可选偏好解析已接入 |
| evidence/、presentation/、deliverables/ | 实验记录、演示初稿与提交核对材料 |

## 作业与时间

正式名称是 **Assignment 3 / Part III: Design Refinement and Implementation**，占 30%。旧项目把 Assignment 2 称作“第三次作业”，为避免混淆，本目录统一使用 Part III / Assignment 3。

- 第 15 或第 16 周汇报，具体组别场次以 Canvas 为准，三人到场。
- 每组 12 分钟含问答；按约 10 分钟展示、2 分钟问答准备。
- 开讲前上传幻灯片和演示视频；最终材料于 **2027-01-01 19:00（北京时间）** 提交 Canvas。
- 本阶段需实际使用 AI coding；产品中的可选 AI 功能与开发时使用 AI 是两个不同概念。Harness engineering 是选做项。

九项交付与负责人见 [提交与答辩清单](docs/提交与答辩清单.md)。项目仓库：[Anran-code/Study_Flow_Design](https://github.com/Anran-code/Study_Flow_Design)（公开仓库，默认分支 main）。后端启动与测试步骤见[运行说明](backend/README.md)，规划进程启动见[规划交接](docs/李一芃_实现交接.md)。旧项目目录和 Git 历史保留，本目录单独建立 Git 历史；账号密钥不入库。
