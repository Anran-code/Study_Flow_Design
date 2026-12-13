# StudyFlow — Part III 设计细化与实现

**2026-12-11本地实现更新**：李一芃的排程、规划运行、草案交接与实验已加入本工作分支，见[实现交接](docs/李一芃_实现交接.md)和[验证报告](evidence/scheduling/验证报告.md)。前端协作PR尚待修正和合并，真实模型、全链路浏览器和用户实验未完成。下文12/03状态为原迁移记录。

第 24 组｜组长：雍致鸣（2452016）｜成员：董泽福（2451201）、李一芃（2454326）

StudyFlow 面向高校课程小组作业，把要求条目、任务及依赖、成员可用时间、排程草案、人工确认的正式计划和交付证据连接起来。本阶段将已有需求与设计做成可运行原型，通过实验判断关键设计是否成立。

**当前状态：2026-12-03 已完成资料迁移及雍致鸣负责的后端首版实现，运行方式见[后端README](backend/README.md)，功能与验证边界见[个人交接](docs/雍致鸣_实现交接.md)。** 历史图源生成脚本只用于生成文档，不能当作已完成的系统。本文及 docs/ 是 Part III 的当前计划；design/ 是从 Part II 最终整合包复制的可继续编辑的设计起点。

## 从这里开始

**2026-12-04教师反馈已纳入**：[落实方案](docs/教师反馈落实方案.md)补内部流程、模型/Worker边界与成本恢复规则，优先探索轻量排程和减少重复工作；新增算法/性能/用户实验尚待验证。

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
| backend/、frontend/、tests/、infra/、scripts/ | 代码、测试、部署与复现实验目录；后端已有实现，前端待董泽福接入 |
| evidence/、presentation/、deliverables/ | 待产生的实验原始证据、本次演示资料、最终提交物 |

## 作业与时间

正式名称是 **Assignment 3 / Part III: Design Refinement and Implementation**，占 30%。旧项目把 Assignment 2 称作“第三次作业”，为避免混淆，本目录统一使用 Part III / Assignment 3。

- 第 15 或第 16 周汇报，具体组别场次以 Canvas 为准，三人到场。
- 每组 12 分钟含问答；按约 10 分钟展示、2 分钟问答准备。
- 开讲前上传幻灯片和演示视频；最终材料于 **2027-01-01 19:00（北京时间）** 提交 Canvas。
- 本阶段需实际使用 AI coding；产品中的可选 AI 功能与开发时使用 AI 是两个不同概念。Harness engineering 是选做项。

九项交付与负责人见 [提交与答辩清单](docs/提交与答辩清单.md)。项目仓库：[Anran-code/Study_Flow_Design](https://github.com/Anran-code/Study_Flow_Design)（公开仓库，默认分支 main）。后端启动与测试步骤见[运行说明](backend/README.md)，前端与排程模块仍待接入。旧项目目录和 Git 历史保留，本目录单独建立 Git 历史；账号密钥不入库。
