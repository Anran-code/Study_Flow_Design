"""Build the human-readable report from recorded evidence, never preset results."""
import hashlib
import json
import statistics
import subprocess
import xml.etree.ElementTree as ET
from datetime import datetime,timezone
from pathlib import Path
from scripts.benchmark_scheduling import percentile


def read(path):return json.loads(Path(path).read_text(encoding='utf-8'))


def main():
    comparison=read('evidence/scheduling/comparison.json')
    worker=read('evidence/performance/planning-worker.json')
    junit_paths=['evidence/agent/full-suite.xml','evidence/agent/final-planning-tests.xml']
    cases={}
    executions=[]
    for path in junit_paths:
        suites=ET.parse(path).getroot()
        items=list(suites.iter('testcase'))
        executions.append((path,len(items),sum(x.find('failure') is not None or x.find('error') is not None for x in items),sum(x.find('skipped') is not None for x in items)))
        for x in items:cases[(x.get('classname'),x.get('name'))]=x
    failed=sum(x.find('failure') is not None or x.find('error') is not None for x in cases.values())
    lines=['# 李一芃：排程与规划PoC验证报告','',
           '2026-12-11。本文件从原始JSON/XML生成。实际运行时间、输入、候选、证明和源码摘要保留在对应记录中。','',
           '## 正确性与回归','',
           '| 执行记录 | 用例数 | 失败/错误 | 跳过 |','|---|---:|---:|---:|']
    for path,n,f,s in executions:lines.append(f'| [{Path(path).name}](../agent/{Path(path).name}) | {n} | {f} | {s} |')
    lines.extend(['',f'合并相同测试标识、以后续回归覆盖早期结果后，共 **{len(cases)} 个唯一定义的用例，{failed} 个失败/错误**。这是全量执行与后续专项的联合覆盖，不冒称单次执行了全部用例。原后端75项也包含在全量记录中。','',
                  '覆盖生成→确认→重排、原计划保留、请求重放、取消/超时/旧领取标识、任务/日历/角色变化、草案不可变、队列限额、子进程、模型故障与预算并发。小规模穷举独立检查了80组输入，不能将其另算成80个pytest用例。','',
                  '## 同输入算法对照','',
                  '固定案例时钟为2026-10-26 08:00 +08:00，保留原25例的日期和输入。两种算法用同一任务/窗口/占用，并通过独立校验。正常运行与Worker实验使用真实时钟。','',
                  '| 算法 | 原25例通过 | 规模案例通过 | 合成样本P50 | 合成样本P95 |','|---|---:|---:|---:|---:|'])
    for algorithm in ('LIGHTWEIGHT','CP_SAT'):
        rows=[r for r in comparison['results'] if r['algorithm']==algorithm]
        original=[r for r in rows if not r['caseId'].startswith('SCALE-')]
        scale=[r for r in rows if r['caseId'].startswith('SCALE-')]
        times=[r['elapsedSeconds'] for r in scale]
        lines.append(f'| {algorithm} | {sum(r["passed"] for r in original)}/{len(original)} | {sum(r["passed"] for r in scale)}/{len(scale)} | {statistics.median(times)*1000:.2f} ms | {percentile(times,.95)*1000:.2f} ms |')
    lines.extend(['','规模为20/50/100任务，每档30次，5名成员和14天范围；生成规则与全部输入见[comparison.json](comparison.json)及scripts/benchmark_scheduling.py。量化的是算法调用时间，不是HTTP/API/浏览器耗时。固定案例首个CP-SAT调用的冷启动仍保留在原始记录中，未删失败或超时样本。','',
                  '不可行案例中两条路径都可先使用相同的可证明容量/关键链界限；因此这些结果不表示每个不可行例都实际启动了CP-SAT搜索。轻量未找到一般实例时仍只能返回NOT_FOUND。','',
                  '## 少移动重排','',
                  '| 偏好 | 合法候选 | 变化任务总数 | 总起点偏移 |','|---|---:|---:|---:|'])
    for preference in ('KEEP_CURRENT','EARLY_FINISH'):
        rows=[r for r in comparison['replan'] if r['preference']==preference]
        feasible=[r for r in rows if r['result']['kind']=='FEASIBLE']
        moves=sum(r['result']['diff']['movedTaskCount'] for r in feasible)
        shift=sum(r['result']['diff']['totalShiftSeconds'] for r in feasible)
        lines.append(f'| {preference} | {len(feasible)}/{len(rows)} | {moves} | {shift} 秒 |')
    lines.extend(['','10个预设单点工时增加案例，原合法计划相对最早安排保留1小时余量。变化任务数包含开始/结束或负责人变化，偏移只统计起点；不声称任意实际作业都能减少同样比例，也不把移动数当用户耗时。','',
                  '## 规划Worker与队列',''])
    w=worker['summary']
    accepted=sum(r['accepted'] for r in worker['burst'])
    lines.extend([f'30批，每批5次到达、2个Worker、每作业20任务/5成员/14天、AI关闭。**{w["feasible"]}/{w["count"]}次返回合法草案**；排队P95 **{w["queueP95Seconds"]:.3f}秒**，端到端P95 **{w["totalP95Seconds"]:.3f}秒**。',
                  f'独立20请求突发：受理{accepted}、拒绝{len(worker["burst"])-accepted}；拒绝为可重试忙碌，不预扣模型预算。',
                  '',f'原始数据见[planning-worker.json](../performance/planning-worker.json)。本机逻辑CPU数{worker["environment"]["logicalCPUs"]}，没有限制成2CPU/4GiB；这是主机PoC，不代表参考资源环境达标，也没有执行100账号/20并发普通API混合压测。','',
                  '## 模型、异常与未执行项','',
                  '真实模型供应商未配置，外部请求数为0。模型测试使用明确故障替身，覆盖合法偏好、总超时、429、5xx、坏JSON、越权字段、未知usage、同运行不重复调用和原子预算预留；不报告真实解析准确率、token费用或供应商延迟。','',
                  'Worker中断测试通过过期心跳模拟失联，并测试真实计算子进程；没有把它写成真实主机断电或所有孤儿进程恢复场景。数据库进程崩溃、跨主机故障、完整浏览器与真实用户实验仍待团队完成。','',
                  '## 发现、决策与复现','',
                  '初轮失败保留：[时区差异](initial-lightweight.xml)、[CP-SAT冷启动预算](initial-cpsat.xml)。另发现隔离schema扩展生命周期冲突，修复为public扩展。后续加总调用时限和独立规划503错误，并完成专项回归。',
                  '', '结论：这些场景支持轻量建议优先试用，保留显式CP-SAT增强；不证明贪心完备。默认算法仍待团队结合受限资源和用户负担证据评审。实现/接口/运行命令见[李一芃交接](../../docs/李一芃_实现交接.md)，选择依据见[ADR-008](../../design/decisions/ADR-008_规划实现与算法对照.md)。','',
                  '环境：'+json.dumps(comparison['environment'],ensure_ascii=False)+'。PostgreSQL 17.12，实际依赖见backend/requirements-planning.lock.txt。','',
                  '算法记录与Worker记录含执行时源码摘要；最终交付文件摘要见[manifest.json](../agent/manifest.json)。Git基线是工作分支父提交，未提交代码以文件摘要定位，不冒充已推送版本。',
                  '', '2026-12-13提交前补验：针对协作分支54654a3的003及004_fix_cycle_guard迁移，规划已安装后的表结构交接通过，见[最新记录](../agent/collaboration-handoff-latest.json)。此次不增加pytest用例计数，也不代表两分支的前端/API已完成全量联调。'])
    Path('evidence/scheduling/验证报告.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    manifest={'createdAt':datetime.now(timezone.utc).isoformat(),'baseCommit':subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip(),
              'testExecutions':executions,'uniqueTests':len(cases),'failures':failed,
              'files':{str(p).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest()
                       for folder in ('backend','tests','scripts','docs','design','evidence') for p in Path(folder).rglob('*')
                       if p.is_file() and p.suffix in ('.py','.sql','.md','.json','.xml','.txt','.in') and '__pycache__' not in p.parts and p.name!='manifest.json'}}
    Path('evidence/agent/manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    print(f'Report generated: {len(cases)} unique tests, {failed} failures; {w["feasible"]}/{w["count"]} worker runs feasible')


if __name__=='__main__':main()
