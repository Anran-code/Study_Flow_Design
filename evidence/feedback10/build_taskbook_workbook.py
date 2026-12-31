# -*- coding: utf-8 -*-
"""Build the post-defense cross-course task-book evaluation workbook (v1.1, 2026-12-31)."""
import os
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule
from openpyxl.utils import get_column_letter

OUT = os.environ.get(
    'TASKBOOK_OUT',
    r'C:\Users\dzf20\Desktop\Study_Flow_Design\deliverables\答辩后改进\02_任务书样本登记表.xlsx',
)

wb = Workbook()
ws = wb.active
ws.title = '说明'

GREEN = '087965'; DARK = '143B35'; LIGHT = 'E5F6F0'; BLUE = 'EAF2F8'; GRAY = 'F1F4F6'; AMBER = 'FFF3DF'; ROSE = 'FFEDEB'
thin = Side(style='thin', color='D9E2E8')
border = Border(left=thin, right=thin, top=thin, bottom=thin)
wrap = Alignment(wrap_text=True, vertical='top', horizontal='left')
center = Alignment(wrap_text=True, vertical='center', horizontal='center')

def title(ws, text, ncols, sub=None):
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=ncols)
    c = ws.cell(row=1, column=1, value=text)
    c.font = Font(name='Microsoft YaHei', size=15, bold=True, color='FFFFFF')
    c.fill = PatternFill('solid', fgColor=DARK)
    c.alignment = Alignment(vertical='center', horizontal='left', wrap_text=True)
    ws.row_dimensions[1].height = 34
    if sub:
        ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=ncols)
        c2 = ws.cell(row=2, column=1, value=sub)
        c2.font = Font(name='Microsoft YaHei', size=10, color='5A6B76')
        c2.fill = PatternFill('solid', fgColor=GRAY)
        c2.alignment = Alignment(vertical='center', horizontal='left', wrap_text=True)
        ws.row_dimensions[2].height = 30

def header_row(ws, row, headers, widths=None, fills=None):
    for i, h in enumerate(headers, 1):
        c = ws.cell(row=row, column=i, value=h)
        c.font = Font(name='Microsoft YaHei', size=10, bold=True, color='FFFFFF')
        c.fill = PatternFill('solid', fgColor=(fills[i-1] if fills else GREEN))
        c.alignment = center
        c.border = border
    ws.row_dimensions[row].height = 42
    if widths:
        for i, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(i)].width = w

def section_title(ws, row, text, ncols, color='8A5A12', fill=AMBER):
    """A shaded section heading spanning columns B..ncols (column A stays blank)."""
    for col in range(2, ncols + 1):
        cc = ws.cell(row=row, column=col)
        cc.fill = PatternFill('solid', fgColor=fill)
        cc.border = border
    ws.merge_cells(start_row=row, start_column=2, end_row=row, end_column=ncols)
    c = ws.cell(row=row, column=2, value=text)
    c.font = Font(name='Microsoft YaHei', size=11, bold=True, color=color)
    c.alignment = wrap

def metric_header(ws, row):
    for col, h in ((2, '指标'), (3, '结果'), (4, '口径 / 说明')):
        c = ws.cell(row=row, column=col, value=h)
        c.font = Font(name='Microsoft YaHei', size=10, bold=True, color='FFFFFF')
        c.fill = PatternFill('solid', fgColor=GREEN)
        c.border = border

# ---------------- 说明 ----------------
ws.column_dimensions['A'].width = 4
ws.column_dimensions['B'].width = 24
ws.column_dimensions['C'].width = 96
title(ws, 'StudyFlow 答辩后改进 · 跨课程任务书试评：说明与口径（v1.1，2026-12-31）', 3)
notes = [
    ('用途', '汇总三人各自提供的本学期小组任务书样本，回答“哪些作业能从要求登记一直走到验收、哪些必须另用工具”。本工作簿是董泽福（前端与调研）负责的“样本表 + 独立复核”交付；2026-12-31 完成 v1.1 复核更新。'),
    ('判定单位', '一份作业。评价范围是小组内部如何分工、排时间和验收成果；学生仍在专业工具中写代码、制图或剪辑，并按课程规定自行提交。课程级整学期要求（如 S05）应先拆成增量/迭代，或作为课程级样本单列，不直接当成一份作业。'),
    ('四项条件', '① 交付明确：能否列出交付物、截止时间或规划上限，以及验收标准？② 任务可拆：每项工作能否指定一名负责人，估计连续工时并排出无环依赖？③ 时间可排：成员能否提供可用时间？关键工作能否在个人时间窗内完成？④ 交接可查：能否通过文件或链接提交成果，指定人员确认计划并验收？'),
    ('判定规则', '完整支持：四项均满足，代表性流程跑通，关键协调无需其他排程工具。部分支持：部分流程可用，至少一项关键协调需要线下补足。不适用：核心交付过程无法用现有任务和时间约束表达。待核实：缺少必要原文、工时或复现证据，暂不判定。'),
    ('判定口径（重要）', '以任务书原文为准，不要把团队自选流程（例如自选访谈）当成任务书要求；外部协调点要区分“必须全员同步”与“可选/志愿”。同步汇报、答辩、现场演示、真人访谈、正式评审、设备/场地联合排班等，若为必须且需要共同时间，应记为“时间可排=部分”或说明为外部协调点。'),
    ('独立判定流程（原定）', '每份样本由两位未提供该样本的成员独立判定四项条件并给出判定与原文位置；分歧由第三人复核。样本提供人只负责填“提交人/来源/交付物/截止/流程证据/外部协调点”等描述列，不填初评列。'),
    ('本轮实际（2026-12-31）', '受时间限制，正式 4 份采用“雍致鸣在 #12 的初评 + 董泽福本次复核”；董已读 #12 初评、也读了 #13，李一芃在 #13 已复核 SAD-I/SAD-II，因此本次是非盲复核，不是两名互不知情的独立评审，也不是新增独立样本。S04/S05 为补充样本，仅整理结论，不计入正式双评。'),
    ('双评列', '“初评甲”填雍致鸣（#12 初评），“初评乙”填董泽福（本次复核）；“复核结论”与初评一致，无分歧。S01–S03、S06 已完成；S04/S05 的初评甲/乙留空，仅在“复核结论”记录整理结论（部分支持/待核实），状态为“补充”，不计入正式统计。'),
    ('流程证据', '2026-12-31 本机在 worktree 复跑：tests/integration/test_feedback.py 为 8 passed（含 SAD-I/II/III、CST3492-B 四条模拟任务链）；与 tests/solver/test_handoff_limits.py 合跑并排除 CP_SAT 为 13 passed、5 deselected（5 个 CP_SAT 因缺 ortools 失败，属环境限制）。S04/S05 代表性 UI 流程已于 2026-12-30 复现（各 4 段 PASS；S05 仅 3 任务切片）。模拟链不代表真实课程提交。'),
    ('报告公式', '完整支持占比 = 完整支持份数 ÷ 正式双评作业总数。待核实计入分母；四类分别报数。正式口径只计 4 份双评；扩展 6 份仅对照，不写“覆盖率”。'),
    ('何时可说“多数”', '先界定学校、学期和课程，再从作业清单分层随机抽样；按入样概率倒数加权，考虑同课程聚集效应；建议仅在完整支持率的 95% 置信区间下限超过 50% 时，才对该范围使用“多数”。本表是便利样本，不计算/不报告总体 95% CI，也不据此说“多数”。'),
    ('样本覆盖目标', '方案原定每人两份、争取覆盖至少 3 门课、6 份作业（不含本课程三份）；同题去重，缺失单列。本课程 I/II/III 三份只算 1 门课。本轮未达原目标：正式双评 4 份/2 门课，扩展 6 份/4 门课。'),
    ('本轮决定（2026-12-31）', '不再补样。正式双评 4 份/2 门课：SAD-I 完整支持；SAD-II、SAD-III、CST3492-B 部分支持；不适用 0、待核实 0；完整支持占比 1/4=25%。扩展 6 份/4 门课（加 S04 编译原理、S05 软件工程课程设计）：完整 1、部分 4、待核实 1；1/6≈16.7%，仅对照。报告建议采用正式 4 份的 25%，最终由雍致鸣确认。'),
    ('非盲与材料限制', '董泽福已读 PR #12 的初评；李一芃在 #13 已复核 SAD-I/SAD-II；本次非盲、非新增独立样本。SAD-I 志愿展示非必选；SAD-II/III 全员到场汇报/答辩属外部协调；CST3492-B 仅有脱敏摘要、原文未上传，现场展示/问答/部署演示环境无法由系统核验，置信有限。'),
    ('隐私', '去掉个人信息（姓名、学号、教师姓名、联系方式等）；课程名称可保留到“课程类别”粒度。样本仅组内用于课程作业，不外传。'),
    ('时间', '2026-12-31 完成正式 4 份复核、扩展 2 份整理与工作簿 v1.1；报告正式口径由雍致鸣最终确认。'),
    ('文件对应', '预填来自 references/assignment/ 的 Assignment 1–3 与本机 S04/S05 材料；初评来自 #12（雍致鸣），SAD-I/II 另经 #13（李一芃）复核；本次复核见 docs/答辩后作业样本独立复核.md。S04/S05 已确认可用（2026-12-30）；代表性 UI 流程已复现（S05 仅 3 任务切片）；S05 仍为课程级、待核实。'),
    ('版本', 'v1.1（2026-12-31）· 董泽福（前端与调研）· 基于 v1.0（2026-12-30）；新增 S06（CST3492-B）、正式 4 份/扩展 6 份口径与独立复核说明。'),
]
r = 4
for k, v in notes:
    ws.cell(row=r, column=2, value=k).font = Font(name='Microsoft YaHei', size=10, bold=True, color='114E48')
    ws.cell(row=r, column=2).alignment = wrap
    ws.cell(row=r, column=2).fill = PatternFill('solid', fgColor=LIGHT)
    ws.cell(row=r, column=2).border = border
    c = ws.cell(row=r, column=3, value=v)
    c.font = Font(name='Microsoft YaHei', size=10)
    c.alignment = wrap
    c.border = border
    ws.row_dimensions[r].height = max(30, 16 * (len(v) // 42 + 1))
    r += 1
ws.freeze_panes = 'A4'

# ---------------- 样本登记 ----------------
ws2 = wb.create_sheet('样本登记')
headers = [
    '样本编号', '提交人', '纳入状态', '课程类别', '作业/任务书名称', '材料来源与页码', '关键交付物',
    '截止时间/规划上限', '流程证据（测试账号复现）', '外部协调点',
    '预填—交付明确', '预填—任务可拆', '预填—时间可排', '预填—交接可查', '预填参考判定', '预填理由/原文依据',
    '初评甲姓名', '初评甲—交付明确', '初评甲—任务可拆', '初评甲—时间可排', '初评甲—交接可查', '初评甲—判定', '初评甲—理由/原文位置',
    '初评乙姓名', '初评乙—交付明确', '初评乙—任务可拆', '初评乙—时间可排', '初评乙—交接可查', '初评乙—判定', '初评乙—理由/原文位置',
    '复核结论', '复核人/分歧处理', '备注'
]
widths = [8, 14, 12, 20, 26, 34, 40, 30, 26, 38, 11, 11, 11, 11, 13, 48, 10, 11, 11, 11, 11, 13, 34, 10, 11, 11, 11, 11, 13, 34, 13, 22, 34]
fills = []
for i in range(1, len(headers) + 1):
    if 11 <= i <= 16: fills.append('6B7C88')
    elif 17 <= i <= 23: fills.append('365FBE')
    elif 24 <= i <= 30: fills.append('5A7D3A')
    elif 31 <= i <= 33: fills.append('8A5A12')
    else: fills.append(GREEN)
title(ws2, '跨课程任务书样本登记表（每行一份作业；正式双评 4 份 + 扩展对照 2 份）', len(headers),
      sub='正式双评（状态“纳入”）：S01–S03（SAD-I/II/III）与 S06（CST3492-B）；补充样本（状态“补充”）：S04 编译原理、S05 软件工程课程设计，仅进入扩展对照。初评甲=雍致鸣（#12）；初评乙/复核=董泽福（本次，非盲）。')
header_row(ws2, 3, headers, widths, fills)

rows = [
    # S01 SAD-I
    ['S01', '董泽福（本课程）', '纳入', '系统分析与设计', 'Assignment 1 · Part I：Ideate & Requirements Analysis',
     'references/assignment/System Analysis & Design Assignment_1.pdf，p.1–3',
     '项目构想（idea submission）；SRS；用例与业务流程模型；敏捷需求制品（personas/journey maps/user stories）；UI mockups；AI tools reflection',
     '构想：2026-10-12 13:30；SRS：2026-10-23 19:00（Canvas）',
     '已复现 2026-12-31（worktree test_course_chain：需求条目→用例和流程图→规格核对；模拟账号 3 任务链；test_feedback 8 passed）',
     '可选：志愿团队课堂构想展示（约 8 分钟 + Q&A，全员到场）；非志愿团队只收书面反馈。必须的 Canvas 提交为异步。',
     '是', '是', '是', '是', '完整支持（预填参考）',
     'p.1 列明交付物与 AI Tools Policy；p.2 构想截止 10/12 13:30、志愿展示；p.3 SRS 截止 10/23 19:00、11 节结构。无强制全员同步环节（课堂展示仅志愿团队，p.2）。可拆分 SRS 各节/模型/原型/贡献与反思；Canvas 提交文档与建模文件，可附链接。',
     '雍致鸣', '是', '是', '是', '是', '完整支持',
     'p.2 构想截止 10/12 13:30，仅志愿团队课堂展示（约 8 分钟、全员到场；非志愿队只收书面反馈）；p.3 SRS/模型截止 10/23 19:00，Canvas 提交。常规异步流程完整支持。',
     '董泽福', '是', '是', '是', '是', '完整支持',
     '复核：同意完整支持。核对原文 p.2–3：课堂展示仅志愿团队、非必选；Canvas 提交异步；3 任务模拟链通过。限制：建模/写作在外部工具，系统只协调与验收。',
     '完整支持', '董泽福复核，同意雍初评，无分歧（非盲：已读 #12）', '正式双评；志愿展示=可选，非必选；模拟链 3 任务，非真实提交。'],
    # S02 SAD-II
    ['S02', '董泽福（本课程）', '纳入', '系统分析与设计', 'Assignment 2 · Part II：Design',
     'references/assignment/System Analysis & Design Assignment_2.pdf，p.1–3',
     'Design Summary（约 500 词）；架构与关键决策；设计模型；更新需求与变更记录；UI/UX；未决问题与风险；AI 工具反思；注释参考；成员贡献',
     '2026-11-20 19:00（Canvas，Week 10 末）；课堂汇报 Week 9 或 Week 10，6 分钟/组',
     '已复现 2026-12-31（worktree test_course_chain：逻辑架构→部署与技术视图→设计复核；模拟账号 3 任务链；test_feedback 8 passed）',
     '必须：课堂 6 分钟汇报，全员到场（p.1）；现场汇报共同时间需另行确定。Canvas 提交为异步。',
     '是', '是', '部分', '是', '部分支持（预填参考）',
     'p.1 交付物与 11/20 截止；p.2 九项 artifact 清单；p.1 明确 “Presentation In class, Week 9 or Week 10; 6 min per team, all members present”。汇报需全员同步，是关键外部协调点；其余设计工作可拆分异步完成。',
     '雍致鸣', '是', '是', '部分', '是', '部分支持',
     'p.1 课堂汇报 Week 9/10、6 分钟/组、全员到场；p.1 设计交付 11/20 19:00；p.2 九项 artifact。文档工作可排，但全员到场需外部协调。',
     '董泽福', '是', '是', '部分', '是', '部分支持',
     '复核：同意部分支持。核对原文 p.1：6 分钟全员到场汇报为必须外部协调；其余设计工作可拆异步；3 任务模拟链通过。',
     '部分支持', '董泽福复核，同意雍初评，无分歧（非盲：已读 #12）', '正式双评；全员到场汇报=外部协调点；模拟链 3 任务。'],
    # S03 SAD-III
    ['S03', '董泽福（本课程）', '纳入', '系统分析与设计', 'Assignment 3 · Part III：Design Refinement and Implementation',
     'references/assignment/System Analysis & Design Assignment_3.pdf，p.1–2',
     'Summary（约 500 词）；Refined Design；Prototype and PoC；PoC Evaluation；Progress toward Production；Agentic Development Reflection；Open Issues & Risks；AI Tools Reflection；成员贡献',
     '2027-01-01 19:00（Canvas，Week 16 末）；课堂汇报 Week 15 或 16，12 分钟/组（含 Q&A）',
     '已复现 2026-12-31（worktree test_course_chain：原型→实验汇总→报告复核；模拟账号 3 任务链；test_feedback 8 passed）',
     '必须：课堂 12 分钟汇报与演示，全员到场（p.1）；演示视频须在汇报开始前上传；Canvas 最终提交为异步。',
     '是', '是', '部分', '是', '部分支持（预填参考）',
     'p.1 交付边界与 2027/01/01 19:00 截止、课堂 12 分钟全员到场；p.2 九项 artifact 清单。汇报/演示需全员同步，是关键外部协调点；其余实现、实验、文档、视频可拆分。注意：计划页把依据写成“第 1 页”，实际 artifact 清单跨 p.1–2。',
     '雍致鸣', '是', '是', '部分', '是', '部分支持',
     'p.1 课堂汇报 Week 15/16、12 分钟/组（含 Q&A）、全员到场，视频须提前上传；p.1 最终提交 2027/01/01 19:00；p.2 九项 artifact。现场汇报/演示需外部协调。',
     '董泽福', '是', '是', '部分', '是', '部分支持',
     '复核：同意部分支持。核对原文 p.1：12 分钟全员到场汇报/演示、视频先传、现场 Q&A；系统不能核验现场；3 任务模拟链通过。',
     '部分支持', '董泽福复核，同意雍初评，无分歧（非盲：已读 #12）', '正式双评；全员到场汇报/演示=外部协调点；模拟链 3 任务。'],
    # S04 编译原理（补充，非正式双评）
    ['S04', '董泽福（外部样本）', '补充', '编译原理', '编译原理-期末项目(2026)：mini-C 语言的编译器实现',
     '本机 Desktop/项目/mini-c-compiler/编译原理-期末项目(2026).pdf，p.1–3（另 p.4–6 为附录文法）',
     '源代码；《程序设计文档》（Word/PDF）；答辩 PPT；GitHub/Gitee 仓库链接与过程管理佐证（contributors、commit、issues/看板、PR/评审截图）',
     '答辩周周三 23:59 前上传 Canvas“期末项目”；现场答辩 15 分钟（演讲 10 + 问答 5）；团队 4 人',
     '已复现 2026-12-30（代表性 UI 流程，4 段 PASS；截图 S04_01–03）；获准使用已确认', '必须：现场答辩 15 分钟，全员参与、现场演示（p.3）；共同参与/分工协作（p.2）；Canvas 与 GitHub 过程证据为外部系统。',
     '是', '是', '部分', '是', '部分支持（预填参考）',
     'p.1 任务（词法/语法、中间代码、可选优化）与团队 4 人；p.2 提交内容、评分标准、GitHub 过程佐证；p.3 答辩 15 分钟、现场演示、答辩周周三 23:59 截止。核心开发可拆分异步；现场答辩/演示是同步外部协调点。GenAI 规范与“核心算法须本人理解”属课程规则，不影响四项条件，但需在备注说明。',
     '', '', '', '', '', '', '', '', '', '', '', '', '', '',
     '部分支持', '董泽福整理；补充样本（非正式双评）；已做代表性 UI 流程复现（2026-12-30，4 段 PASS）；未做正式双评。',
     '获准使用已确认（2026-12-30）；截图 S04_01–03、日志 S04_复现日志.txt；仅计入扩展对照，不进入正式 4 份统计。'],
    # S05 软件工程课程设计（补充，待核实）
    ['S05', '董泽福（外部样本）', '补充', '软件工程课程设计（实践必修）', '软件工程课程设计 项目实践要求（版本1，2026-10）',
     '本机 WeChat 文件：软件工程课程设计要求-版本1(1).pdf，p.1–6',
     '项目章程；需求规约与变更记录；需求分析模型包；设计规约与评审单；代码仓库（CI/评审）；测试计划与报告；迭代计划与回顾；部署系统与演示脚本；AI 使用报告；组内贡献度互评表（共 10 项）',
     '本文件未列明确截止日期/规划上限；仅见第 1–2 周工作坊、每两周至少推送一次（p.6）——需课程通知补证',
     '已复现 2026-12-30（仅 3 任务切片，4 段 PASS；截图 S05_01–03）；获准使用已确认；整学期未全量复现', '必须/较多：真人干系人访谈、正式评审、两轮“计划-构造-测试-评审”迭代、结对/评审对象交换、现场演示与随机点名答辩（p.2–3、p.6）；GitHub Issues/PR/CI/Release 强制留痕（p.3–4）。',
     '部分', '是', '部分', '是', '待核实（预填参考）',
     'p.2–3 八个知识单元与关键交付物、4–5 人角色；p.3–4 GitHub 全流程留痕；p.4–5 AI 原则与 AI 使用报告；p.6 交付物清单、评分与答辩红线。交付物与验收明确，但本文件未给截止/规划上限；同步访谈/评审/演示多；单元是整学期课程设计而非“一份作业”，需拆增量或单列。',
     '', '', '', '', '', '', '', '', '', '', '', '', '', '',
     '待核实', '董泽福整理；补充样本（非正式双评）；已确认可用并做 3 任务切片 UI 流程复现（2026-12-30，4 段 PASS）；课程级判定单元与截止日期待确认；未做正式双评。',
     '获准使用已确认（2026-12-30）；整学期课程级，判定单元待确认；切片截图 S05_01–03、日志 S05_复现日志.txt；仅计入扩展对照（待核实）。'],
    # S06 CST3492-B（正式双评，新增）
    ['S06', '雍致鸣（外部样本·脱敏摘要）', '纳入', 'CST3492（外部课程；课程名称脱敏）', 'CST3492 Assignment B（多层应用、工程证据、英文报告与幻灯片）',
     '雍致鸣脱敏摘要（#12 文档）；原文 p.1–2，未上传外部课程材料',
     '多层应用；工程证据；英文报告与幻灯片',
     '项目展示与问答需协调；构建部署与演示环境需外部工具（摘要未列具体日期，以原文为准）',
     '已复现 2026-12-31（worktree test_course_chain：服务端接口→客户端集成→英文报告与操作说明；模拟账号 3 任务链；test_feedback 8 passed）',
     '项目展示与问答；构建部署、服务部署与现场演示环境需外部工具/另行协调，系统无法核验',
     '是', '是', '部分', '是', '部分支持（预填参考）',
     '脱敏摘要（#12）p.1–2：多层应用、工程证据、英文报告与幻灯片可列清单；服务端接口、客户端集成、英文说明可分工；项目展示/问答需协调，构建部署与演示环境需外部工具。原文未上传，日期不详。',
     '雍致鸣', '是', '是', '部分', '是', '部分支持',
     '脱敏摘要 p.1–2：交付物可列清单、可拆服务端接口/客户端集成/英文说明；项目展示与问答需协调，构建部署与演示环境需外部工具；仅能按清单核对链接/文档，无法核验部署与现场。',
     '董泽福', '是', '是', '部分', '是', '部分支持',
     '复核：同意部分支持。仅脱敏摘要、原文未上传；展示/问答与部署演示环境需外部工具，系统无法核验；置信有限。',
     '部分支持', '董泽福复核，同意雍初评，无分歧（非盲：已读 #12）；材料仅脱敏摘要。',
     '正式双评；仅脱敏摘要、原文未上传；现场展示/问答/部署演示环境无法由系统核验，置信有限。'],
]
start = 4
for ri, row in enumerate(rows, start):
    assert len(row) == len(headers), (ri, len(row))
    for ci, val in enumerate(row, 1):
        c = ws2.cell(row=ri, column=ci, value=val)
        c.font = Font(name='Microsoft YaHei', size=9)
        c.alignment = wrap
        c.border = border
    ws2.row_dimensions[ri].height = 124

# blank template rows S07–S15
blank_start = start + len(rows)
for n in range(7, 16):
    ri = blank_start + (n - 7)
    c = ws2.cell(row=ri, column=1, value=f'S{n:02d}')
    c.font = Font(name='Microsoft YaHei', size=9, color='8A99A4')
    c.alignment = center; c.border = border
    for ci in range(2, len(headers) + 1):
        c = ws2.cell(row=ri, column=ci, value='')
        c.font = Font(name='Microsoft YaHei', size=9)
        c.alignment = wrap; c.border = border
    ws2.row_dimensions[ri].height = 44

last = blank_start + 8  # S15 row
ws2.freeze_panes = 'C4'
ws2.auto_filter.ref = f'A3:AG{last}'

# validations
def dv(ws, formula, cell_range):
    d = DataValidation(type='list', formula1=formula, allow_blank=True, showDropDown=False)
    d.error = '请从下拉列表选择'; d.errorTitle = '取值不在范围内'
    ws.add_data_validation(d); d.add(cell_range)
dv(ws2, '"是,部分,否,待核实"', f'K4:N{last}')
dv(ws2, '"完整支持,部分支持,不适用,待核实"', f'O4:O{last}')
dv(ws2, '"是,部分,否,待核实"', f'R4:U{last}')
dv(ws2, '"完整支持,部分支持,不适用,待核实"', f'V4:V{last}')
dv(ws2, '"是,部分,否,待核实"', f'Y4:AB{last}')
dv(ws2, '"完整支持,部分支持,不适用,待核实"', f'AC4:AC{last}')
dv(ws2, '"完整支持,部分支持,不适用,待核实"', f'AE4:AE{last}')
dv(ws2, '"纳入,补充,候选待确认,重复,排除"', f'C4:C{last}')

# conditional formatting
green_fill = PatternFill('solid', fgColor='D4EFE3'); green_font = Font(color='086752', bold=True)
amber_fill = PatternFill('solid', fgColor='FFF3DF'); amber_font = Font(color='905411', bold=True)
red_fill = PatternFill('solid', fgColor='FFEDEB'); red_font = Font(color='B33434', bold=True)
gray_fill = PatternFill('solid', fgColor='EEF2F5'); gray_font = Font(color='516370', bold=True)
for col in ('O', 'V', 'AC', 'AE'):
    rng = f'{col}4:{col}{last}'
    ws2.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"完整支持"'], fill=green_fill, font=green_font))
    ws2.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"部分支持"'], fill=amber_fill, font=amber_font))
    ws2.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"不适用"'], fill=red_fill, font=red_font))
    ws2.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"待核实"'], fill=gray_fill, font=gray_font))

# ---------------- 判定汇总 ----------------
ws3 = wb.create_sheet('判定汇总')
ws3.column_dimensions['A'].width = 4
ws3.column_dimensions['B'].width = 38
ws3.column_dimensions['C'].width = 26
ws3.column_dimensions['D'].width = 76
title(ws3, '判定汇总：正式双评（4 份/2 门课）+ 扩展对照（6 份/4 门课，非正式双评）', 4)
ws3['B3'] = '正式统计（4 份双评；初评雍 #12 + 复核董 2026-12-31；非盲，由雍最终确认）'
ws3['B3'].font = Font(name='Microsoft YaHei', size=11, bold=True, color='114E48')
ws3['B3'].fill = PatternFill('solid', fgColor=LIGHT)
ws3['B3'].border = border
metric_header(ws3, 5)

formal = [
    ('纳入的正式双评作业总数', '=COUNTIF(样本登记!$C$4:$C$100,"纳入")', '仅计入状态“纳入”的 4 份：SAD-I、SAD-II、SAD-III、CST3492-B；S04/S05 状态为“补充”，不计入。'),
    ('完整支持', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"完整支持")', 'SAD-I（1 份）：四项均满足，常规异步流程可跑通，关键协调无需其他排程工具。'),
    ('部分支持', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"部分支持")', 'SAD-II、SAD-III、CST3492-B（3 份）：至少一项关键协调需线下补足。'),
    ('不适用', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"不适用")', '0 份。'),
    ('待核实', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"待核实")', '0 份；正式 4 份均已完成初评与复核，无待核实。'),
    ('已判定数', '=SUM(C7:C10)', '四类之和（1+3+0+0=4）。'),
    ('待复核数', '=C6-C11', '纳入但复核结论为空；应为 0。'),
    ('完整支持占比', '=IF(C6=0,"",IF(C12>0,"待复核（完成后计算）",C7/C6))', '完整支持 ÷ 正式双评总数 = 1/4 = 25.0%；待核实计入分母；四类分别报数；不使用“覆盖率”。'),
    ('双评一致数', '=SUMPRODUCT((样本登记!$C$4:$C$100="纳入")*(样本登记!$V$4:$V$100<>"")*(样本登记!$AC$4:$AC$100<>"")*(样本登记!$V$4:$V$100=样本登记!$AC$4:$AC$100))', '初评甲（雍）与初评乙（董）判定相同且均已填写的正式样本数（4）。'),
    ('双评分歧数', '=SUMPRODUCT((样本登记!$C$4:$C$100="纳入")*(样本登记!$V$4:$V$100<>"")*(样本登记!$AC$4:$AC$100<>"")*(样本登记!$V$4:$V$100<>样本登记!$AC$4:$AC$100))', '正式样本中两人判定不一致数（0）；无分歧需处理。'),
]
for i, (label, formula, desc) in enumerate(formal):
    rr = 6 + i
    a = ws3.cell(row=rr, column=2, value=label); a.font = Font(name='Microsoft YaHei', size=10, bold=(i in (0, 7))); a.border = border; a.alignment = wrap
    b = ws3.cell(row=rr, column=3, value=formula); b.font = Font(name='Microsoft YaHei', size=11, bold=True, color='114E48'); b.border = border; b.alignment = Alignment(horizontal='center', vertical='center')
    if i == 7:
        b.number_format = '0.0%'
    c = ws3.cell(row=rr, column=4, value=desc); c.font = Font(name='Microsoft YaHei', size=9); c.border = border; c.alignment = wrap
    ws3.row_dimensions[rr].height = 30
# rows: 6 total, 7 complete, 8 partial, 9 n/a, 10 pending, 11 judged, 12 pending-review, 13 rate, 14 agree, 15 diverge
ws3['C11'] = '=SUM(C7:C10)'
ws3['C12'] = '=C6-C11'
ws3['C13'] = '=IF(C6=0,"",IF(C12>0,"待复核（完成后计算）",C7/C6))'
ws3['C13'].number_format = '0.0%'
ws3['C14'] = '=SUMPRODUCT((样本登记!$C$4:$C$100="纳入")*(样本登记!$V$4:$V$100<>"")*(样本登记!$AC$4:$AC$100<>"")*(样本登记!$V$4:$V$100=样本登记!$AC$4:$AC$100))'
ws3['C15'] = '=SUMPRODUCT((样本登记!$C$4:$C$100="纳入")*(样本登记!$V$4:$V$100<>"")*(样本登记!$AC$4:$AC$100<>"")*(样本登记!$V$4:$V$100<>样本登记!$AC$4:$AC$100))'

# extended caliber block
section_title(ws3, 17, '扩展口径（6 份/4 门课；含 S04/S05，非正式双评，仅对照，不作报告正式指标）', 4)
metric_header(ws3, 18)
ext = [
    ('扩展样本数（纳入+补充）', '=COUNTIF(样本登记!$C$4:$C$100,"纳入")+COUNTIF(样本登记!$C$4:$C$100,"补充")', '4 份正式双评 + 2 份补充（S04、S05）。'),
    ('完整支持', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"完整支持")+COUNTIFS(样本登记!$C$4:$C$100,"补充",样本登记!$AE$4:$AE$100,"完整支持")', 'SAD-I（1 份）。'),
    ('部分支持', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"部分支持")+COUNTIFS(样本登记!$C$4:$C$100,"补充",样本登记!$AE$4:$AE$100,"部分支持")', 'SAD-II、SAD-III、CST3492-B、S04（4 份）。'),
    ('不适用', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"不适用")+COUNTIFS(样本登记!$C$4:$C$100,"补充",样本登记!$AE$4:$AE$100,"不适用")', '0 份。'),
    ('待核实', '=COUNTIFS(样本登记!$C$4:$C$100,"纳入",样本登记!$AE$4:$AE$100,"待核实")+COUNTIFS(样本登记!$C$4:$C$100,"补充",样本登记!$AE$4:$AE$100,"待核实")', 'S05（1 份，课程级）。'),
    ('完整支持占比', '=IF(C19=0,"",C20/C19)', '1/6 ≈ 16.7%；仅作对照，不替代正式 25%。'),
]
for i, (label, formula, desc) in enumerate(ext):
    rr = 19 + i
    a = ws3.cell(row=rr, column=2, value=label); a.font = Font(name='Microsoft YaHei', size=10, bold=(i in (0, 5))); a.border = border; a.alignment = wrap
    b = ws3.cell(row=rr, column=3, value=formula); b.font = Font(name='Microsoft YaHei', size=11, bold=True, color='8A5A12'); b.border = border; b.alignment = Alignment(horizontal='center', vertical='center')
    if i == 5:
        b.number_format = '0.0%'
    c = ws3.cell(row=rr, column=4, value=desc); c.font = Font(name='Microsoft YaHei', size=9); c.border = border; c.alignment = wrap
    ws3.row_dimensions[rr].height = 30
for col in range(2, 5):
    cc = ws3.cell(row=25, column=col)
    cc.fill = PatternFill('solid', fgColor='FFF9EE'); cc.border = border
ws3.merge_cells(start_row=25, start_column=2, end_row=25, end_column=4)
c = ws3.cell(row=25, column=2, value='S04 编译原理（部分支持，未做正式双评）；S05 软件工程课程设计（待核实，课程级，仅 3 任务切片）。扩展口径不是正式双评；报告正式指标建议采用 4 份双评的 25%，最终由雍致鸣确认；不得混入正式统计。')
c.font = Font(name='Microsoft YaHei', size=9); c.alignment = wrap
ws3.row_dimensions[25].height = 34

# prefill reference block (kept for traceability; not formal)
section_title(ws3, 27, '预填参考（非正式，仅内部预览；正式复核已完成，保留供追溯）', 4)
metric_header(ws3, 28)
pref = [
    ('预填—完整支持', '=COUNTIF(样本登记!$O$4:$O$100,"完整支持（预填*")+COUNTIF(样本登记!$O$4:$O$100,"完整支持")'),
    ('预填—部分支持', '=COUNTIF(样本登记!$O$4:$O$100,"部分支持（预填*")+COUNTIF(样本登记!$O$4:$O$100,"部分支持")'),
    ('预填—不适用', '=COUNTIF(样本登记!$O$4:$O$100,"不适用")'),
    ('预填—待核实', '=COUNTIF(样本登记!$O$4:$O$100,"待核实*")'),
]
for i, (label, formula) in enumerate(pref):
    rr = 29 + i
    a = ws3.cell(row=rr, column=2, value=label); a.font = Font(name='Microsoft YaHei', size=10); a.border = border; a.alignment = wrap
    b = ws3.cell(row=rr, column=3, value=formula); b.font = Font(name='Microsoft YaHei', size=11, bold=True, color='8A5A12'); b.border = border; b.alignment = Alignment(horizontal='center', vertical='center')
    c = ws3.cell(row=rr, column=4, value='仅内部预览；预填来自 v1.0 与 #12 初评，正式统计以上方“复核结论”为准。'); c.font = Font(name='Microsoft YaHei', size=9); c.alignment = wrap; c.border = border
    ws3.row_dimensions[rr].height = 30

# coverage & limitations (manual)
section_title(ws3, 34, '样本覆盖与限制（人工核对）', 4, color='114E48', fill=LIGHT)
cov = [
    ('正式双评', '4 份 / 2 门课：SAD-I、SAD-II、SAD-III（同属系统分析与设计）与 CST3492-B（外部课程，仅脱敏摘要）；完整 1、部分 3、不适用 0、待核实 0；完整支持占比 25.0%。'),
    ('补充样本', 'S04 编译原理（部分支持，已做代表性 UI 流程复现）；S05 软件工程课程设计（待核实，课程级，仅 3 任务切片）。扩展合计 6 份 / 4 门课：完整 1、部分 4、待核实 1，完整支持占比 1/6≈16.7%，非正式双评，仅对照。'),
    ('不再补样', '组内决定（2026-12-30）：现有样本够用，不再补样；原定 ≥3 门课/6 份（不含本课程）未达。正式双评 2 门课，扩展 4 门课，均属便利样本。'),
    ('非盲与材料限制', '董泽福已读 #12 初评、#13；李一芃 #13 已复核 SAD-I/II；本次非盲、非新增独立样本。CST3492-B 原文未上传，现场展示/问答/部署演示环境无法由系统核验，置信有限。'),
    ('外部协调点', 'SAD-I 志愿展示非必选；SAD-II/III 全员到场汇报/答辩属外部协调；S04 现场答辩、S05 访谈/评审/演示等属外部协调或课程规则。'),
    ('待核实 / 未决', 'S05 判定单元与截止日期/规划上限待确认；CST3492-B 原文与日期待补；本机 CP_SAT 因缺 ortools 未验证；PR #12 的 290 回归为记录引用、非本次复跑。'),
    ('报告限制', '便利样本，只说明这些案例，不外推；不写“多数/大多数”；正式指标建议用 4 份双评的 25%，由雍致鸣最终确认；不计算/不报告总体 95% CI。'),
]
for i, (k, v) in enumerate(cov):
    rr = 35 + i
    ws3.cell(row=rr, column=2, value=k).font = Font(name='Microsoft YaHei', size=10, bold=True); ws3.cell(row=rr, column=2).alignment = wrap; ws3.cell(row=rr, column=2).border = border
    ws3.merge_cells(start_row=rr, start_column=3, end_row=rr, end_column=4)
    c = ws3.cell(row=rr, column=3, value=v); c.font = Font(name='Microsoft YaHei', size=9); c.alignment = wrap; c.border = border
    ws3.row_dimensions[rr].height = 34
ws3.freeze_panes = 'A6'

# ---------------- 本课程三份任务书 ----------------
ws4 = wb.create_sheet('本课程三份任务书')
h4 = ['材料', '页码', '交付物 / 要求（摘要）', '截止与同步要求', '交付明确', '任务可拆', '时间可排', '交接可查', '预填判定', '外部协调点 / 限制', '原文依据']
w4 = [14, 10, 44, 34, 10, 10, 10, 10, 20, 40, 56]
title(ws4, '本课程三份任务书对照（同属系统分析与设计；只算 1 门课）', len(h4),
      sub='依据：references/assignment/Assignment_1–3.pdf。判定以任务书原文为准；本表保留预填参考，正式双评结论见“样本登记”与“判定汇总”（SAD-I 完整支持；SAD-II、SAD-III 部分支持；2026-12-31）。')
header_row(ws4, 3, h4, w4)
rows4 = [
    ['Assignment 1\nPart I', 'p.1–3',
     '项目构想（idea submission）；SRS；用例/业务流程模型；敏捷需求制品（可选）；SRS 11 节含 UI mockups、贡献、AI tools reflection',
     '构想 2026-10-12 13:30；SRS 2026-10-23 19:00；Canvas 提交。课堂构想展示仅志愿团队（约 8 分钟，全员到场）。',
     '是', '是', '是', '是', '完整支持（预填参考）',
     '仅志愿团队有可选同步展示；非志愿团队只收书面反馈。无强制全员同步。',
     'p.1 列交付物与 AI Tools Policy；p.2 构想截止 10/12 13:30、志愿展示；p.3 SRS 截止 10/23 19:00、11 节结构。'],
    ['Assignment 2\nPart II', 'p.1–3',
     'Design Summary（约 500 词）；架构与关键决策；设计模型；更新需求与变更记录；UI/UX；未决问题与风险；AI 工具反思；注释参考；成员贡献',
     '2026-11-20 19:00（Canvas）；课堂汇报 Week 9 或 Week 10，6 分钟/组，全员到场。',
     '是', '是', '部分', '是', '部分支持（预填参考）',
     '必须全员到场的课堂汇报，共同时间需另行确定；其余可异步。',
     'p.1 交付与截止、6 分钟全员到场；p.2 九项 artifact 清单。'],
    ['Assignment 3\nPart III', 'p.1–2',
     'Summary；Refined Design；Prototype and PoC；PoC Evaluation；Progress toward Production；Agentic Development Reflection；Open Issues & Risks；AI Tools Reflection；成员贡献',
     '2027-01-01 19:00（Canvas）；课堂汇报 Week 15/16，12 分钟/组（含 Q&A），全员到场；演示视频须在汇报开始前上传。',
     '是', '是', '部分', '是', '部分支持（预填参考）',
     '必须全员到场的课堂汇报与演示；共同时间/设备/现场演示需另行协调；Canvas 与视频上传为外部系统。',
     'p.1 交付边界与 2027/01/01 19:00、12 分钟全员到场；p.2 九项 artifact 清单。'],
]
for ri, row in enumerate(rows4, 4):
    for ci, val in enumerate(row, 1):
        c = ws4.cell(row=ri, column=ci, value=val)
        c.font = Font(name='Microsoft YaHei', size=9); c.alignment = wrap; c.border = border
    ws4.row_dimensions[ri].height = 92
ws4.freeze_panes = 'A4'
ws4.conditional_formatting.add('E4:H6', CellIsRule(operator='equal', formula=['"是"'], fill=PatternFill('solid', fgColor='D4EFE3'), font=Font(color='086752', bold=True)))
ws4.conditional_formatting.add('E4:H6', CellIsRule(operator='equal', formula=['"部分"'], fill=PatternFill('solid', fgColor='FFF3DF'), font=Font(color='905411', bold=True)))
ws4.conditional_formatting.add('I4:I6', CellIsRule(operator='equal', formula=['"完整支持（预填参考）"'], fill=PatternFill('solid', fgColor='D4EFE3'), font=Font(color='086752', bold=True)))
ws4.conditional_formatting.add('I4:I6', CellIsRule(operator='equal', formula=['"部分支持（预填参考）"'], fill=PatternFill('solid', fgColor='FFF3DF'), font=Font(color='905411', bold=True)))

# ---------------- 缺口与待核实 ----------------
ws5 = wb.create_sheet('缺口与待核实')
h5 = ['编号', '事项', '影响', '负责人', '截止', '状态']
w5 = [8, 42, 44, 14, 16, 14]
title(ws5, '缺口与待核实清单（随样本回收与复核更新；2026-12-31 v1.1）', len(h5))
header_row(ws5, 3, h5, w5)
gaps = [
    ['G01', '不再补样（2026-12-30 决定）；正式双评仅 4 份/2 门课（SAD-I/II/III + CST3492-B）；扩展 6 份/4 门课（加 S04/S05）', '覆盖有限、属便利样本；原定 ≥3 门课/6 份未达；报告不写“多数”，不混用两套口径', '董泽福/组内', '2026-12-31', '已决定'],
    ['G02', 'S05 为课程级整学期任务书，判定单元（整学期/拆增量）与截止日期、规划上限待确认；仅 3 任务切片复现', 'S05 只作扩展口径“待核实”，不计入正式 4 份；不能代表整学期 8 单元/10 交付物', '董泽福', '2026-12-31', '待确认'],
    ['G03', 'CST3492-B 仅有脱敏摘要，原文未上传；现场展示/问答、构建部署与演示环境无法由系统核验', '正式双评判“部分支持”但置信有限；不能独立核对原文全文与具体日期', '雍致鸣/董泽福', '2026-12-31', '待补证'],
    ['G04', '正式 4 份双评完成：SAD-I 完整支持；SAD-II、SAD-III、CST3492-B 部分支持；不适用 0、待核实 0；完整支持 1/4=25%。非盲：董已读 #12；李一芃 #13 已复核 SAD-I/II；非新增独立样本', '正式统计可用；需在报告注明非盲与小样本限制', '董泽福', '2026-12-31', '已完成'],
    ['G05', '报告正式口径与数字（建议用正式 4 份的 25%；扩展 6 份 16.7% 仅对照）待雍致鸣最终确认', '确认前不把扩展口径写入正式指标；不写“覆盖率”', '雍致鸣', '2026-12-31', '待确认'],
    ['G06', '流程证据：本机 2026-12-31 复跑 test_feedback 8 passed；合并非 CP_SAT 13 passed、5 deselected；CP_SAT 5 项因缺 ortools 失败（环境）；#12 evidence 记 290/0/0（非本次复跑）', '只证明代表性模拟链可运行；不能据此推算支持率；CP_SAT 与 290 回归未在本机复跑', '董泽福', '2026-12-31', '部分完成'],
    ['G07', 'S04/S05 为补充样本，未做正式双评：S04 部分支持（代表性 UI 流程已复现）；S05 待核实（仅 3 任务切片）', '只计入扩展对照；若报告引用，须声明“非正式双评”', '董泽福', '2026-12-31', '已完成'],
    ['G08', '主仓库其他交付物（01/03/04/07/08 等）若仍写旧“5 份”口径，本轮未修改', '提交前需由整合人统一为“正式 4 份 / 扩展 6 份”，避免报告前后矛盾', '董泽福/整合人', '2026-12-31', '待做'],
]
for ri, row in enumerate(gaps, 4):
    for ci, val in enumerate(row, 1):
        c = ws5.cell(row=ri, column=ci, value=val)
        c.font = Font(name='Microsoft YaHei', size=9); c.alignment = wrap; c.border = border
    ws5.row_dimensions[ri].height = 48
ws5.freeze_panes = 'A4'
dv(ws5, '"待补,待确认,待做,待补证,待复核,部分完成,已完成,已决定"', 'F4:F20')

wb.save(OUT)
print('saved', OUT)
print('sheets', wb.sheetnames)
