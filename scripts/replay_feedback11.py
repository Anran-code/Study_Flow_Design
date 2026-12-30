"""Replay #11 on matching inputs. Requires the 6affe96 git object, no network or DB."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from shutil import copyfile
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from backend.app.agent.ai_scheduler import catalog
from backend.app.scheduling.rules import seconds, validate_candidate
from backend.app.scheduling.solver import prepare, solve
from tests.solver.cases import at, basis, task, window


BASE = '6affe969db5bf2f4b11b9b4d8915d5bd6e4464cd'
LOCAL = timezone(timedelta(hours=8))


def hm(value):
    return datetime.fromisoformat(value).astimezone(LOCAL).strftime('%H:%M')


def fixture(state='DONE', minutes=25, deadline=13):
    b = basis([task(), task('Y','B',1,['X'],deadline)])
    b['tasks'][0]['state'] = state
    b.update(now=at(9+minutes/60),scheduleRemaining=True,
             oldBlocks=[dict(window(9,10),taskId='X',personId='A'),
                        dict(window(10,11),taskId='Y',personId='B')])
    return b


def preference(*windows, allow=True, notice=0):
    return dict(windows=[dict(window(a,z), kind='PREFER', priority=p) for a,z,p in windows],
                allowEarlier=allow, noticeMinutes=notice)


def examples():
    keep, early = 'KEEP_CURRENT', 'EARLY_FINISH'
    yield '01 保留原安排', fixture(), keep, 'Y', '10:00'
    yield '02 提前验收', fixture(), early, 'Y', '09:30'
    yield '03 等待验收', fixture('REVIEW'), early, 'Y', '10:00'
    yield '04 超时未报', fixture('IN_PROGRESS',70), keep, 'Y', 'HANDOFF_UNKNOWN'
    yield '05 晚交已验收', fixture(minutes=100), keep, 'Y', '10:45'
    yield '06 截止前缺 15 分钟', fixture(minutes=100,deadline=11.5), keep, 'Y', 'INFEASIBLE'
    half = preference((9.5,10.5,'IMPORTANT'))
    yield '07 半点偏好', dict(basis(),memberPreferences={'A':half}), early, 'X', '09:30'
    yield '08 拒绝提前', dict(fixture(),memberPreferences={'B':preference(allow=False)}), early, 'Y', '10:00'
    yield '09 提前通知 15 分钟', dict(fixture(),memberPreferences={'B':preference(notice=15)}), early, 'Y', '09:45'
    fair = basis([task(),task('Y','B',1,['X'])])
    fair['memberPreferences'] = {'A':preference((10,11,'IMPORTANT'),(9,12,'NORMAL')),
                                 'B':preference((10,11,'IMPORTANT'))}
    yield '10 偏好冲突', fair, early, 'Y', '10:00'
    b = fixture(minutes=100)
    b['tasks'].append(task('W','A'))
    b['oldBlocks'].append(dict(window(12,13),taskId='W',personId='A'))
    b['adjustTaskIds'] = ['X']
    yield '11 局部晚交', b, early, 'W', '12:00'
    delayed = fixture('IN_PROGRESS')
    delayed['tasks'][0]['progress_report'] = dict(remainingMinutes=20,expectedHandoffAt=at(9.9))
    yield '12 原时段内有余量', delayed, keep, 'Y', '10:00'
    busy = dict(basis(),memberPreferences={'A':half},busy=[dict(window(9,10.5),personId='A')])
    yield '13 跨组占用优先', busy, early, 'X', '10:30'
    b = basis([task(deadline=11),task('W','A')])
    b.update(now=at(9+25/60),adjustTaskIds=['X'],
             oldBlocks=[dict(window(9,10),taskId='X',personId='A'),
                        dict(window(10,11),taskId='W',personId='A')])
    yield '14 范围不足不自动扩大', b, early, 'X', 'LOCAL_SCOPE'


def evaluate(data):
    rows = []
    for name, b, mode, _, _ in data:
        result = solve(b, preference=mode)
        result.pop('diagnostics',None)
        if name.startswith('07'):
            options, _ = catalog(b,prepare(b)[0],'')
            result['candidateStarts'] = [hm(x['startAt']) for x in options['T1'].values()]
        rows.append(result)
    return rows


def baseline(data):
    # Only import archived backend modules in the child, never in the current process.
    with TemporaryDirectory() as temp:
        archive = Path(temp)/'base.zip'
        subprocess.run(['git','archive',BASE,'--format=zip','-o',str(archive),'backend',
                        'tests/__init__.py','tests/solver/__init__.py','tests/solver/cases.py'],check=True)
        with ZipFile(archive) as z:
            z.extractall(temp)
        copyfile(__file__, Path(temp)/'replay.py')
        return json.loads(subprocess.check_output([sys.executable,'-X','utf8','replay.py','--solve-input'],
                                                 cwd=temp,input=json.dumps(data).encode()))


def measure(b, r, target):
    from backend.app.scheduling.preferences import satisfaction

    blocks = r.get('candidateBlocks',[])
    first = {x['taskId']:hm(x['startAt']) for x in blocks}
    scores = satisfaction(b,blocks)
    deadlines = {t['id']:seconds(t['deadline']) for t in b['tasks']}
    failures = r.get('violations') or [{}]
    return dict(kind=r['kind'], observed=first.get(target) or failures[0].get('code') or r.get('reason') or r['kind'],
                starts=first, ends={x['taskId']:hm(x['endAt']) for x in blocks},
                scores={k:str(v) for k,v in scores.items()},
                minimum=str(min(scores.values())) if scores else None,
                mean=str(sum(scores.values())/len(scores)) if scores else None,
                moved=r.get('diff',{}).get('movedTaskCount'),
                shiftMinutes=r.get('diff',{}).get('totalShiftSeconds',0)/60 if blocks else None,
                late=sum(seconds(x['endAt'])>deadlines[x['taskId']] for x in blocks) if blocks else None,
                violations=validate_candidate(b,blocks) if blocks else None,
                **{key:r[key] for key in ('proof','candidateStarts') if key in r},
                blockedBy=r.get('violations',[]))


def replay():
    examples_list = list(examples())
    before, after = baseline(examples_list), evaluate(examples_list)
    rows = []
    for (name, b, mode, tid, expect), old, new in zip(examples_list,before,after,strict=True):
        left, right = measure(b,old,tid), measure(b,new,tid)
        assert right['observed'] == expect and not right['violations'] and not right['late'], name
        if name.startswith(('04', '14')):
            assert right['kind'] == 'NEEDS_INPUT' and not right['starts']
        rows.append(dict(case=name, basis=b, preference=mode, target=tid, expected=expect,
                         before=left,after=right))
    assert [row['before']['observed'] for row in rows[:6]] == [
        '10:00','09:30','10:00','10:15','10:45','INFEASIBLE']
    assert rows[6]['before']['candidateStarts'] == ['09:00','10:00','11:00','12:00']
    assert '09:30' in rows[6]['after']['candidateStarts']
    assert rows[10]['after']['moved'] == 1 and rows[10]['after']['shiftMinutes'] == 45
    assert rows[9]['after']['minimum']=='1/3' and rows[9]['after']['mean']=='2/3'
    totals = {}
    for side in ['before','after']:
        plans = [row[side] for row in rows if row[side]['kind']=='FEASIBLE']
        totals[side] = dict(feasible=len(plans), moved=sum(p['moved'] for p in plans),
                            shiftMinutes=sum(p['shiftMinutes'] for p in plans),
                            late=sum(p['late'] for p in plans),
                            violations=sum(len(p['violations']) for p in plans))
    return dict(baseline=BASE, reviewer='雍致鸣（待复核）', mode='offline LIGHTWEIGHT, no model or publication',
                totals=totals, cases=rows)


if __name__ == '__main__':
    if sys.argv[1:] == ['--solve-input']:
        print(json.dumps(evaluate(json.load(sys.stdin))))
        sys.exit()
    data = replay()
    output = Path('evidence/feedback11/replay.json')
    output.parent.mkdir(exist_ok=True, parents=True)
    output.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    for row in data['cases']:
        print(row['case'],row['before']['observed'],'->',row['after']['observed'])
