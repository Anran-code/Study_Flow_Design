"""Reproducible algorithm comparison. Writes all cases, candidates and failures."""
import argparse
import hashlib
import json
import platform
import statistics
import subprocess
import time
from datetime import datetime,timezone,timedelta
from pathlib import Path
from importlib.metadata import version
from backend.app.scheduling.solver import solve
from backend.app.scheduling.rules import validate_candidate
from tests.solver.cases import cases


def scaled(size,round):
    now=datetime(2026,10,26,0,tzinfo=timezone.utc)
    lower=now+timedelta(hours=1)
    upper=lower+timedelta(days=14)
    windows=[{'startAt':(lower+timedelta(days=d)).isoformat(),'endAt':(lower+timedelta(days=d,hours=4)).isoformat()} for d in range(14)]
    tasks=[]
    for i in range(size):
        tasks.append({'id':f'T{i:03}','person_id':f'P{i%5}','duration_seconds':900+((i+round)%4)*300,
                      'deadline':upper.isoformat(),'predecessors':[f'T{i-5:03}'] if i>=5 else [],'state':'TODO'})
    return {'now':now.isoformat(),'boundary':{'startAt':lower.isoformat(),'endAt':upper.isoformat(),'source':'USER_LIMIT'},
            'tasks':tasks,'calendars':{f'P{i}':{'version':1,'windows':windows,'coverage':[{'startAt':lower.isoformat(),'endAt':upper.isoformat()}]} for i in range(5)},
            'oldBlocks':[],'busy':[],'keepTaskIds':[]}


def percentile(values,p):
    return sorted(values)[max(0,__import__('math').ceil(len(values)*p)-1)]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--output',default='evidence/scheduling/comparison.json')
    args=parser.parse_args()
    rows=[]
    inputs={name:x['basis'] for name,x in cases().items()}
    for size in (20,50,100):
        for r in range(30):inputs[f'SCALE-{size}-{r:02}']=scaled(size,r)
    for name,basis in inputs.items():
        for algorithm in ('LIGHTWEIGHT','CP_SAT'):
            began=time.perf_counter()
            result=solve(basis,algorithm,budget=2 if algorithm=='LIGHTWEIGHT' else 30)
            elapsed=time.perf_counter()-began
            errors=validate_candidate(basis,result['candidateBlocks']) if result['kind']=='FEASIBLE' else None
            expected=cases()[name]['expected'] if name in cases() else 'FEASIBLE'
            rows.append({'caseId':name,'algorithm':algorithm,'expected':expected,'elapsedSeconds':elapsed,
                         'passed':result['kind']==expected and not errors,'violations':errors,'result':result})
    # Ten documented single-point duration changes; KEEP_CURRENT vs full recomputation.
    replan=[]
    for r in range(10):
        b=scaled(20,r)
        original=solve(b,'LIGHTWEIGHT')['candidateBlocks']
        # A valid existing plan with slack: full earliest recomputation moves it,
        # whereas KEEP_CURRENT should retain unaffected arrangements.
        for item in original:
            for key in ('startAt','endAt'):
                item[key]=(datetime.fromisoformat(item[key])+timedelta(hours=1)).isoformat()
        b['oldBlocks']=original
        b['tasks'][r]['duration_seconds']+=300
        for pref in ('KEEP_CURRENT','EARLY_FINISH'):
            began=time.perf_counter();result=solve(b,'LIGHTWEIGHT',pref)
            replan.append({'caseId':f'REPLAN-{r:02}','changedTaskId':b['tasks'][r]['id'],'preference':pref,
                           'input':b,'result':result,'elapsedSeconds':time.perf_counter()-began})
    summary={}
    for algorithm in ('LIGHTWEIGHT','CP_SAT'):
        selected=[x for x in rows if x['algorithm']==algorithm]
        summary[algorithm]={'passed':sum(x['passed'] for x in selected),'total':len(selected),
                            'p50Seconds':statistics.median(x['elapsedSeconds'] for x in selected),
                            'p95Seconds':percentile([x['elapsedSeconds'] for x in selected],.95)}
    source={str(p).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest() for folder in ('backend/app','scripts','tests/solver') for p in Path(folder).rglob('*.py')}
    output={'executedAt':datetime.now(timezone.utc).isoformat(),'gitBase':subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip(),
            'workingTreeSourceHashes':source,'environment':{'python':platform.python_version(),'platform':platform.platform(),'processor':platform.processor(),'ortools':version('ortools')},
            'limits':'Synthetic single-process algorithm timings; not API latency, user effort, or constrained 2 CPU/4 GiB worker evidence.',
            'summary':summary,'inputs':inputs,'results':rows,'replan':replan}
    target=Path(args.output);target.parent.mkdir(parents=True,exist_ok=True)
    target.write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2))


if __name__=='__main__':main()
