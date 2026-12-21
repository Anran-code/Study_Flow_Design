"""StudyFlow local performance checks. Use a disposable PostgreSQL test database."""
import argparse
import asyncio
import hashlib
import json
import math
import os
import platform
import secrets
import socket
import statistics
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import psutil
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from backend.app.db import migrate, transaction
from backend.app.security import token_hash
from backend.app.contracts import Confirm, DomainError
from backend.app.plans import confirm

clock = time.perf_counter
N = 100
ROOT = Path(__file__).resolve().parents[1]
START = (datetime.now(timezone.utc) + timedelta(days=2)).replace(microsecond=0)
END = START + timedelta(days=14)
BOUND = dict(startAt=START.isoformat(), endAt=END.isoformat())
TOKENS = [secrets.token_hex(24) for _ in range(N)]
ROUTES = ['me', 'me/availability', 'me/notifications', 'tasks', 'requirements', 'plans', 'coverage']


def stats(values):
    ordered = sorted(values)
    if not ordered:
        return {'n': 0}
    def percentile(p):
        return round(ordered[math.ceil(len(values)*p/100)-1], 3)
    return dict(n=len(values), mean=round(statistics.mean(values), 3),
                p50=percentile(50), p95=percentile(95), p99=percentile(99), maximum=percentile(100))


@contextmanager
def isolated():
    base = os.environ['STUDYFLOW_TEST_DATABASE_URL']
    cfg = psycopg.conninfo.conninfo_to_dict(base)
    if cfg.get('host') not in ('127.0.0.1', 'localhost') or not cfg.get('dbname','').endswith('_test'):
        raise ValueError('Use a disposable local *_test database')
    name = 'sf_perf_' + uuid.uuid4().hex
    ident = sql.Identifier(name)
    with psycopg.connect(base, autocommit=True) as admin:
        admin.execute('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public')
        admin.execute(sql.SQL('CREATE SCHEMA {}').format(ident))
        try:
            os.environ['STUDYFLOW_DATABASE_URL'] = psycopg.conninfo.make_conninfo(
                base, options=f'-c search_path={name},public', application_name=name)
            os.environ['STUDYFLOW_AI_ENABLED'] = 'false'
            migrate()
            yield admin, name
        finally:
            admin.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(ident))


def setup():
    with transaction() as c:
        for g in range(20):
            c.execute("INSERT INTO workspace VALUES (%s,'GROUP')", (str(g),))
        for i in range(N):
            p, w = str(i), str(i//5)
            c.execute("INSERT INTO person VALUES (%s,%s,'disabled')", (p,p))
            c.execute("INSERT INTO session VALUES (%s,%s,%s,now()+interval '2 hours')",
                      (token_hash(TOKENS[i]),p,secrets.token_hex(16)))
            c.execute("INSERT INTO membership VALUES (%s,%s,'LEADER')", (w,p))
            c.execute("INSERT INTO calendar(person_id,windows,coverage) VALUES (%s,%s,%s)",
                      (p,Jsonb([BOUND]),Jsonb([BOUND])))
        for g in range(20):
            w = str(g)
            if g:
                c.execute("INSERT INTO membership VALUES (%s,'0','MEMBER')", (w,))
            for prefix in ('read','plan'):
                aid = prefix+w
                c.execute('INSERT INTO assignment(id,workspace_id) VALUES(%s,%s)',(aid,w))
                for j in range(20):
                    c.execute('INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline) VALUES(%s,%s,%s,900,%s)',
                              (f'{aid}-{j}',aid,str(g*5+j%5),END))


@contextmanager
def process(*args):
    proc = subprocess.Popen([sys.executable, '-m', *args], cwd=ROOT)
    try:
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=10)


async def requests(client, port, clients, rounds):
    async def lane(k):
        rows = []
        for r in range(rounds):
            for i in range(k,N,clients):
                for j in range(len(ROUTES)):
                    route = ROUTES[(i+j+r)%len(ROUTES)]
                    path = route if route.startswith('me') else f'workspaces/{i//5}/assignments/read{i//5}/{route}'
                    start = clock()
                    try:
                        res = await client.get(f'http://127.0.0.1:{port}/api/'+path,
                                               headers={'Cookie':'studyflow_session='+TOKENS[i]})
                        code = res.status_code
                        if code == 200 and route.startswith('me') and route != 'me/notifications':
                            if res.json()['personId'] != str(i):
                                code = 'identity_error'
                    except httpx.HTTPError as exc:
                        code = type(exc).__name__
                    rows.append([route,i,code,round((clock()-start)*1000,3)])
        return rows
    start = clock()
    groups = await asyncio.gather(*(lane(k) for k in range(clients)))
    elapsed = clock()-start
    rows = sum(groups,[])
    metrics = {}
    for route in ROUTES:
        subset = [x for x in rows if x[0]==route]
        metrics[route] = dict(**stats([x[3] for x in subset]),errors=sum(x[2]!=200 for x in subset))
    return dict(clients=clients, seconds=elapsed, rps=len(rows)/elapsed,
                errors=sum(x[2]!=200 for x in rows), endpoints_ms=metrics, rows=rows)


def planning(k, stop, rows):
    from backend.app.planning import service
    from backend.app.planning.contracts import PlanningRequest
    from backend.app.planning.worker import execute
    while not stop.is_set():
        g = k*5
        started = clock()
        service.create(str(g),str(k),'plan'+str(k),PlanningRequest(
            clientRequestId=uuid.uuid4().hex,algorithm='LIGHTWEIGHT',planningBoundary=BOUND))
        run = service.claim()
        if not run:
            raise RuntimeError('Planning queue unavailable')
        result = execute(run)
        rows.append([k,round(clock()-started,4),result['status'],(result.get('outcome') or {}).get('kind')])


async def api(mixed):
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port = s.getsockname()[1]
    with process('uvicorn','backend.app.main:app','--host','127.0.0.1','--port',str(port),
                 '--log-level','warning','--no-access-log') as proc:
        async with httpx.AsyncClient(trust_env=False,timeout=15) as client:
            for _ in range(100):
                try:
                    if (await client.get(f'http://127.0.0.1:{port}/health/ready')).status_code==200:
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(.1)
            else:
                raise RuntimeError('API not ready')
            await requests(client,port,20,1)
            results = {}
            for label,clients in ([('baseline',20),('mixed',20)] if mixed else [('low',5),('baseline',20)]):
                plans, samples, stop = [], [], threading.Event()
                # Windows virtual environments can launch a stub before the real interpreter.
                root = psutil.Process(proc.pid)
                servers = [root, *root.children(recursive=True)]
                async def monitor():
                    for server in servers:
                        server.cpu_percent()
                    while not stop.is_set():
                        await asyncio.sleep(.25)
                        cpu = sum(server.cpu_percent() for server in servers)
                        rss = sum(server.memory_info().rss for server in servers)
                        samples.append([round(cpu,2),round(rss/1048576,2)])
                with ThreadPoolExecutor(2) as pool:
                    jobs = [pool.submit(planning,k,stop,plans) for k in range(2)] if label=='mixed' else []
                    monitor_task = asyncio.create_task(monitor())
                    try:
                        data = await requests(client,port,clients,2)
                    finally:
                        stop.set()
                        await monitor_task
                    for job in jobs:
                        job.result()
                data.update(planning=plans, api_cpu_pct_rss_mib=samples, api_processes=len(servers))
                results[label] = data
                print(label, data['errors'], 'errors',round(data['rps'],2),'req/s',len(plans),'plans',flush=True)
            return results


def fixture(c, key, group, person, hour):
    a = START+timedelta(hours=hour)
    block = dict(taskId=key,personId=person,startAt=a.isoformat(),endAt=(a+timedelta(hours=1)).isoformat())
    c.execute('INSERT INTO assignment(id,workspace_id) VALUES(%s,%s)',(key,group))
    c.execute('INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline) VALUES(%s,%s,%s,3600,%s)',
              (key,key,person,END))
    c.execute("""INSERT INTO proposal(id,assignment_id,basis_token,input_version,calendar_versions,blocks,boundary)
                 VALUES(%s,%s,'perf',1,%s,%s,%s)""",(key,key,Jsonb({person:0}),Jsonb([block]),Jsonb(BOUND)))


def apply_plan(key, group):
    return confirm(str(group*5),str(group),key,key,Confirm(
        proposalId=key,expectedBasisToken='perf',expectedBasePlanRevisionId=None))


def notifications():
    results = {}
    for hour, label in enumerate(('normal','recovery')):
        prefix = label+'-'
        with transaction() as c:
            for i in range(N):
                fixture(c,prefix+str(i),str(i//5),str(i),hour)
        released, seen = {}, {}
        def send(i):
            key = prefix+str(i)
            apply_plan(key,i//5)
            released[key] = clock()
        if label=='recovery':
            with ThreadPoolExecutor(5) as pool:
                list(pool.map(send,range(N)))
        started = clock()
        with process('backend.app.worker') as worker, psycopg.connect(
                os.environ['STUDYFLOW_DATABASE_URL'],autocommit=True) as observer:
            with ThreadPoolExecutor(1) as pool:
                def feed():
                    for i in range(N):
                        send(i)
                        time.sleep(.1)
                producer = pool.submit(feed) if label=='normal' else None
                while len(seen)<N and clock()-started<60:
                    if worker.poll() is not None:
                        raise RuntimeError('Worker exited')
                    for key, in observer.execute("""SELECT r.assignment_id FROM outbox o JOIN revision r
                        ON r.id=o.revision_id WHERE o.delivered_at IS NOT NULL AND r.assignment_id LIKE %s""",(prefix+'%',)):
                        if key in released:
                            seen.setdefault(key,clock())
                    time.sleep(.025)
                if producer:
                    producer.result()
        elapsed = max(seen.values())-started if len(seen)==N else None
        with transaction() as c:
            expected = c.execute("""SELECT o.id, jsonb_array_elements_text(o.recipients) AS pid,o.revision_id
                FROM outbox o JOIN revision r ON r.id=o.revision_id WHERE r.assignment_id LIKE %s""",(prefix+'%',)).fetchall()
            actual = c.execute("""SELECT o.id,n.person_id AS pid,n.revision_id FROM notification n
                JOIN outbox o ON o.id=n.event_id JOIN revision r ON r.id=o.revision_id
                WHERE r.assignment_id LIKE %s""",(prefix+'%',)).fetchall()
        pairs = lambda rows: {tuple(row.values()) for row in rows}
        durations = {key:round((t-released[key])*1000,3) for key,t in seen.items()}
        results[label] = dict(delivered=len(seen),elapsed_s=elapsed,latency_ms=stats(list(durations.values())),
            expected=len(expected),actual=len(actual),missing=len(pairs(expected)-pairs(actual)),
            extra=len(pairs(actual)-pairs(expected)),duplicates=len(actual)-len(pairs(actual)),rows_ms=durations)
        print(label, len(seen), elapsed, results[label]['latency_ms'],flush=True)
    return results


def contention(admin,name):
    results = []
    for n in (2,5,10,20):
        for trial in range(5):
            prefix = f'race-{n}-{trial}-'
            with transaction() as c:
                for g in range(n):
                    fixture(c,prefix+str(g),str(g),'0',10+len(results))
            barrier = threading.Barrier(n)
            def attempt(g):
                barrier.wait(timeout=10)
                start = clock()
                try:
                    apply_plan(prefix+str(g),g)
                    outcome = 'OK'
                except DomainError as exc:
                    outcome = exc.code
                return [outcome,round((clock()-start)*1000,3)]
            waits = {}
            with ThreadPoolExecutor(n) as pool:
                jobs = [pool.submit(attempt,g) for g in range(n)]
                while not all(j.done() for j in jobs):
                    for pid,begin,ms in admin.execute("""SELECT l.pid,l.waitstart,
                        extract(epoch FROM clock_timestamp()-l.waitstart)*1000
                        FROM pg_locks l JOIN pg_stat_activity a USING(pid)
                        WHERE NOT granted AND waitstart IS NOT NULL AND a.application_name=%s""",(name,)):
                        waits[pid,begin] = float(ms)
                    time.sleep(.002)
                rows = [j.result() for j in jobs]
            with transaction() as c:
                counts = {}
                for table in ('revision','reservation','assignment','confirmation'):
                    field = 'id' if table=='assignment' else 'assignment_id'
                    cond = {'assignment':' AND current_revision_id IS NOT NULL',
                            'confirmation':' AND receipt IS NOT NULL'}.get(table,'')
                    counts[table] = c.execute(f'SELECT count(*) n FROM {table} WHERE {field} LIKE %s'+cond,
                                              (prefix+'%',)).fetchone()['n']
                counts['outbox'] = c.execute('SELECT count(*) n FROM outbox o JOIN revision r ON r.id=o.revision_id WHERE r.assignment_id LIKE %s',(prefix+'%',)).fetchone()['n']
            ok = sorted(x[0] for x in rows)==['OK']+['SCHEDULE_CONFLICT']*(n-1) and set(counts.values())=={1}
            results.append(dict(n=n,trial=trial,valid=ok,counts=counts,rows=rows,observed_wait_ms=list(waits.values())))
        print('race',n,sum(x['valid'] for x in results[-5:]),flush=True)
    return results


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--mixed',action='store_true')
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--api-only',action='store_true')
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    info = dict(time=datetime.now(timezone.utc).isoformat(), python=platform.python_version(),
                cpu_count=os.cpu_count(), os=platform.system(), mixed=args.mixed,
                script_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                backend_sha256={str(p.relative_to(ROOT).as_posix()):hashlib.sha256(p.read_bytes()).hexdigest()
                                for p in sorted((ROOT/'backend/app').rglob('*.py'))})
    def save():
        args.output.write_text(json.dumps(info,ensure_ascii=False,indent=1),encoding='utf8')
    with isolated() as (admin,name):
        info['postgres'] = admin.info.server_version
        setup()
        info['api'] = asyncio.run(api(args.mixed))
        save()
        if not args.mixed and not args.api_only:
            info['notifications'] = notifications()
            save()
            info['races'] = contention(admin,name)
            save()


if __name__=='__main__':
    main()
