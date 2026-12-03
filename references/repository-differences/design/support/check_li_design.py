"""Check design artifacts only; does not execute product code or a solver."""
from pathlib import Path
from datetime import datetime
import ast
import json
import re
import sys
import xml.etree.ElementTree as ET
from urllib.parse import unquote, urlsplit

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DESIGN = ROOT / 'design'
REPORT = DESIGN / 'support' / '李一芃_交付检查.md'
errors = []
checks = []


def require(condition, detail):
    if not condition:
        errors.append(detail)


def read(relative):
    return (DESIGN / relative).read_text(encoding='utf-8-sig')


def words(text):
    return len(re.findall(r"[A-Za-z][A-Za-z'-]*", text))


REPORT.parent.mkdir(exist_ok=True)
if not REPORT.exists():
    REPORT.write_text('# 交付检查\n', encoding='utf-8')
documents = [ROOT / 'README.md'] + sorted(DESIGN.rglob('*.md'))
link_count = 0
table_count = 0
for path in documents:
    raw = path.read_text(encoding='utf-8-sig')
    require(sum(line.startswith('```') for line in raw.splitlines()) % 2 == 0,
            f'{path.name}: fenced block is not closed')
    plain = re.sub(r'```.*?```', '', raw, flags=re.S)
    for target in re.findall(r'\[[^\]\n]*\]\(([^)\n]+)\)', plain):
        target = target.strip().strip('<>')
        if urlsplit(target).scheme or target.startswith('#'):
            continue
        local = unquote(target.split('#', 1)[0])
        require((path.parent / local).exists(), f'{path.name}: missing link {target}')
        link_count += 1
    for block in re.findall(r'(?:^\|.*\|[ \t]*\n?)+', plain, flags=re.M):
        rows = block.strip().splitlines()
        if not rows:
            continue
        widths = [len(re.split(r'(?<!\\)\|', row.strip())) - 2 for row in rows]
        require(len(set(widths)) == 1, f'{path.name}: uneven table columns {widths}')
        require(len(rows) >= 2 and bool(re.fullmatch(r'[|:\- \t]+', rows[1])),
                f'{path.name}: table without separator: {rows[0][:60]}')
        table_count += 1
checks.append(f'{len(documents)} 份Markdown：{link_count}个本地链接存在，{table_count}个表格列数和代码围栏检查。')

summary = read('设计摘要.md').split('## Draft (English)', 1)[1].split('\n---', 1)[0]
summary_words = words(summary)
require(450 <= summary_words <= 550, f'summary word count {summary_words}')
annotations = read('参考注释_AI编排与排程.md')
counts = {}
for key in ('R-AI1', 'R-SCH1'):
    body = annotations.split(f'### Annotation {key}', 1)[1].split('\n## ', 1)[0]
    counts[key] = words(body)
    require(200 <= counts[key] <= 300, f'{key} word count {counts[key]}')
checks.append(f'英文词数：摘要 {summary_words}；' + '、'.join(f'{k} {v}' for k, v in counts.items()) + '；符合目标范围。')

for file, pages in [('models/StudyFlow_UC06_UC09.drawio', 2),
                    ('ui/StudyFlow_界面原型.drawio', 10)]:
    tree = ET.parse(DESIGN / file)
    diagrams = tree.findall('diagram')
    require(len(diagrams) == pages, f'{file}: expected {pages} pages')
    for diagram in diagrams:
        model = diagram.find('mxGraphModel')
        cells = model.findall('.//mxCell')
        ids = [cell.get('id') for cell in cells]
        require(len(ids) == len(set(ids)), f'{file}: duplicate cell IDs')
        if file.startswith('models/'):
            width, height = float(model.get('pageWidth')), float(model.get('pageHeight'))
            for cell in cells:
                geo = cell.find('mxGeometry')
                if geo is None or cell.get('vertex') != '1':
                    continue
                x, y, w, h = (float(geo.get(key, '0')) for key in ('x', 'y', 'width', 'height'))
                require(x >= 0 and y >= 0 and x + w <= width and y + h <= height,
                        f'{file}: cell {cell.get("id")} outside page')
checks.append('drawio：交互模型2页、UI原型10页，XML可解析且页内ID唯一；新增交互图形位于画布内。')

for stem in ('uc06-planning', 'uc09-replanning'):
    ET.parse(DESIGN / 'models/assets' / (stem + '.svg'))
    with Image.open(DESIGN / 'models/assets' / (stem + '.png')) as im:
        require(im.size == (1800, 1660), f'{stem}: wrong image size')
        im.verify()
for name in ('UI-03_排程与计划确认.png', 'UI-03b_正常确认.png',
             'UI-03d_排程失败_未找到与不可行.png'):
    with Image.open(DESIGN / 'assets' / name) as im:
        require(im.size == (1440, 1000), f'{name}: wrong image size')
        im.verify()
checks.append('新增交互图：2张1800×1660 PNG及2张SVG；本轮修订UI：3张1440×1000 PNG可读取。')

handoff = read('李一芃_组内交接.md')
example = json.loads(re.search(r'```json\s*(.*?)```', handoff, re.S).group(1))
proposal = example['proposal']
run = example['runResult']
body = example['confirmationRequest']['body']
require(run['status'] == 'COMPLETED' and run['outcome']['kind'] == 'FEASIBLE', 'sample outcome')
require(run['proposalId'] == proposal['proposalId'] == body['proposalId'], 'proposal ID mismatch')
require(proposal['basisToken'] == body['expectedBasisToken'], 'basis token mismatch')
require(example['runRequest']['basePlanRevisionId'] == proposal['basePlanRevisionId']
        == body['expectedBasePlanRevisionId'], 'revision mismatch')
require(proposal['status'] == 'PENDING', 'sample proposal state')
require(example['runRequest']['clientRequestId'] !=
        example['confirmationRequest']['headers']['Idempotency-Key'], 'sample request identities reused')
design_text = read('AI代理与排程设计.md')
for name in ('get_assignment_requirements', 'get_team_availability',
             'validate_task_dependencies', 'simulate_schedule', 'create_plan_proposal'):
    require(f'| `{name}` |' in design_text, f'missing tool contract: {name}')
ui = read('ui/UI-03_状态与流程.md')
require('I -->|CONSTRAINT_VIOLATION| E' in ui and 'S3 修正输入' in ui, 'UI candidate-error mapping')
require('outcome.kind=NOT_FOUND' in ui and 'outcome.kind=INFEASIBLE' in ui, 'UI outcome mapping')
require('PENDING/APPLIED/STALE/WITHDRAWN' in ui, 'UI proposal state mismatch')
checks.append('交接JSON可解析；生成结果、草案及确认字段对应；五项工具齐全；UI关键结果映射一致。')

validation = read('未决问题与验证计划.md')
case_ids = re.findall(r'^\| (V2-[A-Z]\d{2}) \|', validation, re.M)
require(len(case_ids) == len(set(case_ids)) == 19, f'validation case groups: {len(case_ids)}')
for i in range(1, 6):
    require(len(list((DESIGN / 'decisions').glob(f'ADR-{i:03d}_*.md'))) == 1, f'ADR-{i:03d}')
changes = read('需求变更记录.md')
for i in range(11, 14):
    require(f'| C-{i:03d} |' in changes, f'missing C-{i:03d}')
for file in ('models/build_planning_models.py', 'ui/build_ui.py', 'support/check_li_design.py'):
    ast.parse(read(file), filename=file)
checks.append('19个V2验证组无重号；ADR-001～005及C-011～013存在；3个材料生成/检查脚本通过Python语法解析。')

status = '通过' if not errors else '未通过'
report = '# 李一芃设计交付静态检查\n\n'
report += f'检查时间：{datetime.now().astimezone().isoformat(timespec="seconds")}；结果：**{status}**。\n\n'
report += '脚本从仓库本地文件读取；本次设计基于远程基线 `4b8570c`。\n\n'
report += '\n'.join(f'- {item}' for item in checks) + '\n\n'
if errors:
    report += '失败项：\n\n' + '\n'.join(f'- {error}' for error in errors) + '\n\n'
report += ('检查范围仅限文件结构、图源格式、图片尺寸、词数及列明的示例一致性。'
           '不自动证明所有接口语义正确，不解析Mermaid语法，也不把图片可读取等同于视觉验收。'
           '图文布局另由本次会话查看导出图核对。\n\n'
           '未运行正式应用、OR-Tools、数据库并发/回滚或用户实验；'
           '这些验证仍按设计计划标为未执行。没有替三位成员填写评审签署、账单与实际工时。\n')
REPORT.write_text(report, encoding='utf-8')
print(f'{status}: {len(checks)} check groups; {len(errors)} errors')
for item in checks:
    print(item)
for error in errors:
    print('ERROR:', error)
sys.exit(bool(errors))
