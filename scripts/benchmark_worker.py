"""30 batches x 5 arrivals, 2 planning workers, isolated PostgreSQL schema.

Uses existing explicit TEST_DATABASE_URL. Never resets a development database.
"""
import json
import os
import time
import uuid
import platform
import hashlib
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone,timedelta
from pathlib import Path
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from backend.app.db import migrate,transaction
from backend.app.planning import service
from backend.app.planning.contracts import PlanningRequest
from backend.app.planning.worker import execute
from scripts.seed_demo import seed
from scripts.benchmark_scheduling import percentile


def main():
    source_hashes={str(p).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest()
                   for p in Path('backend/app').rglob('*.py')}
    source_hashes['scripts/benchmark_worker.py']=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    git_base=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
    base=os.environ['STUDYFLOW_TEST_DATABASE_URL']
    schema='sf_worker_'+uuid.uuid4().hex
    with psycopg.connect(base,autocommit=True) as c:
        c.execute('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public')
        c.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))
    prior=os.environ.get('STUDYFLOW_DATABASE_URL')
    os.environ['STUDYFLOW_DATABASE_URL']=psycopg.conninfo.make_conninfo(base,options=f'-c search_path={schema},public')
    rows=[]
    try:
        migrate();seed('Worker-benchmark-isolated-only')
        start=(datetime.now(timezone.utc)+timedelta(days=2)).replace(microsecond=0)
        end=start+timedelta(days=14)
        boundary={'startAt':start.isoformat(),'endAt':end.isoformat(),'source':'USER_LIMIT'}
        people=['yong','dong','li','p4','p5']
        with transaction() as c:
            for pid in people[3:]:
                c.execute("INSERT INTO person SELECT %s,%s,password_hash FROM person WHERE id='li'",(pid,pid))
                c.execute('INSERT INTO calendar(person_id) VALUES(%s)',(pid,))
                c.execute("INSERT INTO membership VALUES('group-a',%s,'MEMBER')",(pid,))
            windows=[{'startAt':(start+timedelta(days=d)).isoformat(),'endAt':(start+timedelta(days=d,hours=4)).isoformat()} for d in range(14)]
            c.execute('UPDATE calendar SET windows=%s,coverage=%s,version=version+1',(Jsonb(windows),Jsonb([boundary])))
            for i in range(20):
                aid=f'worker-{i}'
                c.execute("INSERT INTO assignment(id,workspace_id) VALUES(%s,'group-a')",(aid,))
                for n in range(20):
                    c.execute('INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline,predecessors) VALUES(%s,%s,%s,%s,%s,%s)',
                              (f'{aid}-{n}',aid,people[n%5],900+(n%4)*300,end,Jsonb([f'{aid}-{n-5}'] if n>=5 else [])))
        def drain():
            while (run:=service.claim()) is not None:execute(run)
        for batch in range(30):
            for i in range(5):
                service.create('yong','group-a',f'worker-{i}',PlanningRequest(clientRequestId=f'batch-{batch}',planningBoundary=boundary,algorithm='LIGHTWEIGHT'))
            with ThreadPoolExecutor(2) as pool:
                a=pool.submit(drain);b=pool.submit(drain);a.result();b.result()
            with transaction() as c:
                found=c.execute('SELECT id,status,accepted_at,started_at,finished_at,outcome,error FROM planning_run WHERE client_request_id=%s ORDER BY id',(f'batch-{batch}',)).fetchall()
            for r in found:
                rows.append({'batch':batch,'runId':r['id'],'status':r['status'],'kind':r['outcome']['kind'] if r['outcome'] else None,
                             'queueSeconds':(r['started_at']-r['accepted_at']).total_seconds(),
                             'totalSeconds':(r['finished_at']-r['accepted_at']).total_seconds(),'error':r['error']})
            if batch%5==0:print(f'Completed batch {batch+1}/30',flush=True)
        # Separate 20-request burst, no workers consuming until admission checked.
        from backend.app.contracts import DomainError
        burst=[]
        for i in range(20):
            try:
                r=service.create('yong','group-a',f'worker-{i}',PlanningRequest(clientRequestId='burst',planningBoundary=boundary,algorithm='LIGHTWEIGHT'))
                burst.append({'assignment':i,'accepted':True,'runId':r['runId']})
            except DomainError as exc:burst.append({'assignment':i,'accepted':False,'error':exc.code})
        output={'executedAt':datetime.now(timezone.utc).isoformat(),'gitBase':git_base,'sourceHashes':source_hashes,'environment':{'python':platform.python_version(),'platform':platform.platform(),'logicalCPUs':os.cpu_count(),
                'resourceLimits':'Host resources; NOT restricted to the proposed 2 CPU / 4 GiB reference environment.'},
                'scenario':{'batches':30,'arrivalsPerBatch':5,'workers':2,'tasksPerAssignment':20,'members':5,'days':14,'aiEnabled':False},
                'summary':{'count':len(rows),'feasible':sum(r['kind']=='FEASIBLE' for r in rows),'queueP95Seconds':percentile([r['queueSeconds'] for r in rows],.95),
                           'totalP95Seconds':percentile([r['totalSeconds'] for r in rows],.95)},'runs':rows,'burst':burst}
        path=Path('evidence/performance/planning-worker.json');path.parent.mkdir(exist_ok=True,parents=True)
        path.write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(output['summary'],indent=2))
    finally:
        if prior is None:os.environ.pop('STUDYFLOW_DATABASE_URL',None)
        else:os.environ['STUDYFLOW_DATABASE_URL']=prior
        with psycopg.connect(base,autocommit=True) as c:c.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))


if __name__=='__main__':main()
