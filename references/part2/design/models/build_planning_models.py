"""Render design diagrams only; does not implement or exercise StudyFlow."""
from pathlib import Path
import html
import math
import xml.etree.ElementTree as ET
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
W, H = 1800, 1660
INK, MUTED, LINE = '#18354b', '#536b7c', '#9bb0bc'
FONT = 'C:/Windows/Fonts/msyh.ttc'
BOLD = 'C:/Windows/Fonts/msyhbd.ttc'
XS = [170, 535, 900, 1265, 1630]
ACTORS = ['Web UI\n作业管理者', '规划与计划', 'AI 编排与工具网关', '确定性排程与校验', 'PostgreSQL']

DIAGRAMS = [
    {
        'id': 'uc06-planning', 'file': 'UC-06_生成排程草案交互.md',
        'title': 'UC-06 生成排程草案',
        'subtitle': '同一输入快照 · 有界求解 · 校验通过后保存',
        'events': [
            ('message', 0, 1, '发起生成'),
            ('message', 1, 4, '记录运行与一致输入快照'),
            ('return', 1, 0, 'runId · 生成中'),
            ('message', 2, 4, '领取运行'),
            ('message', 2, 1, '授权读取要求与可用时间'),
            ('return', 1, 2, '同一依据快照'),
            ('note', '可选一次 AI 解析偏好；五项工具由编排器按固定顺序调用'),
            ('message', 2, 3, '校验输入并求解'),
            ('return', 3, 2, '候选、校验与差异'),
            ('branch', '无合法候选：结束为待补 / 未找到 / 有证据不可行；以下仅通过时继续'),
            ('message', 2, 1, '保存已校验候选'),
            ('message', 1, 4, '条件写入草案与运行终态'),
            ('message', 0, 1, '查询运行与草案'),
            ('return', 1, 0, 'PENDING · 未生效'),
            ('message', 0, 1, '审阅后进入 UC-08'),
        ],
        'footer': ['输入已变化：返回过期提示，由用户重新发起。',
                   '取消或超时先完成：迟到结果不得新保存草案。',
                   '生成过程不改变正式版本和占用。'],
        'description': '五项工具与字段以正文第4节为准；AI可关闭，手工候选跳过求解，仍走同一校验和保存路径。主图集中展示成功交接及主要返回点，执行故障不会变成不可行结论。',
        'cases': 'V2-S01～04、V2-A01～05；沿用 V-06A～J。',
    },
    {
        'id': 'uc09-replanning', 'file': 'UC-09_调整计划交互.md',
        'title': 'UC-09 变化后调整计划',
        'subtitle': '保留正式版本 · 模拟重排 · 完整候选交给确认',
        'events': [
            ('note', '输入已由 UC-02 / UC-04 / UC-05 保存；直接影响与潜在后继分别展示'),
            ('message', 0, 1, '主动请求调整'),
            ('message', 1, 4, '快照：当前版本与新输入'),
            ('return', 1, 0, 'runId · 旧计划保留'),
            ('message', 2, 4, '领取运行'),
            ('message', 2, 1, '授权读取事实与保留范围'),
            ('return', 1, 2, '固定块、可移动任务、忙闲'),
            ('branch', '固定安排冲突或信息缺失：提示先处理；不自动改工时、窗口或固定块'),
            ('message', 2, 3, '副本内替换旧块并重排'),
            ('return', 3, 2, '完整候选、校验与实际差异'),
            ('message', 2, 1, '保存新草案'),
            ('message', 1, 4, '核对输入版本并保存'),
            ('message', 0, 1, '查看候选与当前版本'),
            ('return', 1, 0, '变化项与保持不变项'),
            ('message', 0, 1, '人工确认 → UC-08'),
        ],
        'footer': ['输入/当前版本变化 → STALE_PROPOSAL；用户主动重算。',
                   '确认时占用抢占 → SCHEDULE_CONFLICT；交 UC-08 处理。',
                   '仅合法候选可保存；失败或取消保留旧计划与占用，新输入不回滚。'],
        'description': '生成服务合并固定/历史块和新安排，向 UC-08 交付完整候选版本；差异只列实际变化。重排复用UC-06的待补、未找到和有证据不可行分支，只有合法候选才继续保存。重排期间不删除数据库中的旧占用，执行故障、超时或取消均保留当前版本并提示待重排。',
        'cases': 'V2-R01～03、V2-C01～04；沿用 V-09A～H。',
    },
]


class Canvas:
    def __init__(self, spec, mxfile):
        self.im = Image.new('RGB', (W, H), 'white')
        self.draw = ImageDraw.Draw(self.im)
        self.svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">', '<rect width="100%" height="100%" fill="white"/>']
        diagram = ET.SubElement(mxfile, 'diagram', id=spec['id'], name=spec['title'])
        model = ET.SubElement(diagram, 'mxGraphModel', page='1', pageWidth=str(W), pageHeight=str(H))
        self.cells = ET.SubElement(model, 'root')
        ET.SubElement(self.cells, 'mxCell', id='0')
        ET.SubElement(self.cells, 'mxCell', id='1', parent='0')
        self.count = 1

    def cell(self, style, value='', **attrs):
        self.count += 1
        return ET.SubElement(self.cells, 'mxCell', id=str(self.count), parent='1', value=value, style=style, **attrs)

    def box(self, x, y, w, h, fill):
        self.draw.rounded_rectangle((x, y, x+w, y+h), radius=10, fill=fill, outline=LINE, width=1)
        self.svg.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{fill}" stroke="{LINE}"/>')
        c = self.cell(f'rounded=1;arcSize=10;fillColor={fill};strokeColor={LINE};', vertex='1')
        ET.SubElement(c, 'mxGeometry', x=str(x), y=str(y), width=str(w), height=str(h), **{'as':'geometry'})

    def text(self, value, x, y, w, h, size=24, bold=False, align='center', color=INK):
        font = ImageFont.truetype(BOLD if bold else FONT, size)
        rows = []
        for paragraph in value.split('\n'):
            row = ''
            for char in paragraph:
                if row and self.draw.textlength(row + char, font=font) > w-16:
                    rows.append(row)
                    row = ''
                row += char
            rows.append(row)
        lh = int(size * 1.45)
        assert len(rows)*lh <= h, (value, rows, h)
        yy = y + (h-len(rows)*lh)/2
        for row in rows:
            tw = self.draw.textlength(row, font=font)
            xx = x+(w-tw)/2 if align == 'center' else x+8
            self.draw.text((xx, yy), row, font=font, fill=color, anchor='lt')
            self.svg.append(f'<text x="{xx}" y="{yy+size}" font-family="Microsoft YaHei,sans-serif" font-size="{size}" font-weight="{700 if bold else 400}" fill="{color}">{html.escape(row)}</text>')
            yy += lh
        c = self.cell(f'text;html=1;whiteSpace=wrap;strokeColor=none;fillColor=none;align={align};verticalAlign=middle;fontFamily=Microsoft YaHei;fontSize={size};fontColor={color};fontStyle={1 if bold else 0};', html.escape(value).replace('\n','<br>'), vertex='1')
        ET.SubElement(c, 'mxGeometry', x=str(x), y=str(y), width=str(w), height=str(h), **{'as':'geometry'})

    def line(self, x1, y1, x2, y2, arrow=False, dashed=False):
        color = INK if arrow else LINE
        if dashed:
            length = math.dist((x1,y1),(x2,y2))
            for start in range(0, int(length), 14):
                end = min(start+7, length)
                self.draw.line((x1+(x2-x1)*start/length, y1+(y2-y1)*start/length,
                                x1+(x2-x1)*end/length, y1+(y2-y1)*end/length), fill=color, width=2)
        else:
            self.draw.line((x1,y1,x2,y2), fill=color, width=2)
        dash = ' stroke-dasharray="7 7"' if dashed else ''
        self.svg.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="2"{dash}/>')
        if arrow:
            direction = 1 if x2>x1 else -1
            pts = [(x2,y2),(x2-12*direction,y2-6),(x2-12*direction,y2+6)]
            self.draw.polygon(pts, fill=color)
            self.svg.append('<polygon points="'+' '.join(f'{x},{y}' for x,y in pts)+f'" fill="{color}"/>')
        c = self.cell(f'edgeStyle=none;strokeColor={color};strokeWidth=2;dashed={int(dashed)};endArrow={"classic" if arrow else "none"};', edge='1')
        geo = ET.SubElement(c, 'mxGeometry', relative='1', **{'as':'geometry'})
        for x,y,key in [(x1,y1,'sourcePoint'),(x2,y2,'targetPoint')]:
            ET.SubElement(geo,'mxPoint',x=str(x),y=str(y),**{'as':key})


def main():
    assets = ROOT / 'assets'
    assets.mkdir(exist_ok=True)
    mxfile = ET.Element('mxfile', host='app.diagrams.net', type='device')
    for spec in DIAGRAMS:
        c = Canvas(spec, mxfile)
        c.text(spec['title'],55,30,1690,65,42,True,'left')
        c.text(spec['subtitle'],55,100,1690,45,24,False,'left',MUTED)
        for x, label in zip(XS,ACTORS):
            c.line(x,245,x,1395,dashed=True)
            c.box(x-145,170,290,75,'#e8f1f7' if x==XS[0] else '#e9f4ed')
            c.text(label,x-140,173,280,70,24,True)
        mermaid = ['sequenceDiagram']
        for i,label in enumerate(ACTORS):
            mermaid.append(f'    participant P{i} as {label.replace(chr(10), " / ")}')
        for n,event in enumerate(spec['events']):
            y = 305+n*73
            if event[0] in ('note','branch'):
                fill = '#fff1da' if event[0]=='branch' else '#f0f5f8'
                c.box(65,y-45,1670,58,fill)
                c.text(event[1],80,y-44,1640,56,23)
                mermaid.append(f'    Note over P0,P4: {event[1]}')
            else:
                kind,src,dst,label = event
                x1,x2 = XS[src],XS[dst]
                c.line(x1,y,x2,y,True,kind=='return')
                width=abs(x2-x1)-25
                c.text(label,min(x1,x2)+12,y-62,width,59,22)
                mermaid.append(f'    P{src}{"-->>" if kind=="return" else "->>"}P{dst}: {label}')
        c.box(55,1435,1690,165,'#f3f6f8')
        for i,label in enumerate(spec['footer']):
            c.text(label,75,1445+i*48,1650,44,24,False,'left')
            mermaid.append(f'    Note over P0,P4: {label}')
        c.svg.append('</svg>')
        c.im.save(assets / (spec['id']+'.png'))
        (assets / (spec['id']+'.svg')).write_text('\n'.join(c.svg)+'\n',encoding='utf-8')
        md = f"# {spec['title']}交互模型\n\n李一芃 2454326 · 2026-11-13\n\n"
        md += '[设计正文](../AI代理与排程设计.md) · [可编辑模型](StudyFlow_UC06_UC09.drawio) · [矢量图](assets/'+spec['id']+'.svg)\n\n'
        md += spec['description']+'\n\n'
        md += '!['+spec['title']+'](assets/'+spec['id']+'.png)\n\n'
        md += '## 可编辑交互源\n\n```mermaid\n'+'\n'.join(mermaid)+'\n```\n\n'
        md += '## 交接与验证\n\n草案统一交付 `proposalId`、`basisToken`、`basePlanRevisionId`、`status`；正式生效只进入[UC-08](UC-08_计划确认时序.md)。\n\n'
        md += '对应 '+spec['cases']+' 结果尚待产品PoC验证。\n\n图源数据和导出逻辑见 [build_planning_models.py](build_planning_models.py)。\n'
        (ROOT/spec['file']).write_text(md,encoding='utf-8')
    ET.indent(mxfile,space='  ')
    ET.ElementTree(mxfile).write(ROOT/'StudyFlow_UC06_UC09.drawio',encoding='utf-8',xml_declaration=True)
    print('Generated 2 interaction models: Markdown, 2-page drawio, SVG and PNG.')


if __name__ == '__main__':
    main()
