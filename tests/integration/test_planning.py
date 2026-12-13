import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone,timedelta
from threading import Barrier
import pytest
from psycopg.types.json import Jsonb
from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.db import transaction
from backend.app.contracts import Confirm,DomainError
from backend.app.plans import confirm
from backend.app.planning.contracts import PlanningRequest
from backend.app.planning import service
from backend.app.planning.worker import compute,execute


def request(**overrides):
    with transaction() as c:
        boundary=c.execute("SELECT boundary FROM proposal WHERE id='group-a-proposal'").fetchone()['boundary']
    data={'clientRequestId':str(uuid.uuid4()),'planningBoundary':boundary,'algorithm':'LIGHTWEIGHT'}
    data.update(overrides)
    return PlanningRequest(**data)


def start(**overrides):
    body=request(**overrides)
    return service.create('yong','group-a','group-a-assignment',body),body


def finish_sync(run):
    result,diagnostics=compute(run)
    return service.finish(run,result,diagnostics=diagnostics)


def test_real_generate_confirm_replan(database):
    queued,body=start()
    assert service.create('yong','group-a','group-a-assignment',body)['runId']==queued['runId']
    r=finish_sync(service.claim())
    assert r['status']=='COMPLETED' and r['outcome']['kind']=='FEASIBLE'
    p=service.proposals('li','group-a','group-a-assignment',r['proposalId'])
    with transaction() as c:assert c.execute('SELECT count(*) AS n FROM reservation').fetchone()['n']==0
    receipt=confirm('yong','group-a','group-a-assignment','generated',Confirm(proposalId=p['proposalId'],expectedBasisToken=p['basisToken'],expectedBasePlanRevisionId=None))
    with transaction() as c:
        c.execute("UPDATE task SET duration_seconds=7200 WHERE id='group-a-task'")
        c.execute("UPDATE assignment SET input_version=input_version+1 WHERE id='group-a-assignment'")
    start(operation='REPLAN',basePlanRevisionId=receipt['revisionId'])
    new=finish_sync(service.claim())
    assert new['outcome']['kind']=='FEASIBLE'
    with transaction() as c:
        assert c.execute("SELECT current_revision_id FROM assignment WHERE id='group-a-assignment'").fetchone()['current_revision_id']==receipt['revisionId']
        assert c.execute('SELECT count(*) AS n FROM reservation').fetchone()['n']==1
    newer=service.proposals('li','group-a','group-a-assignment',new['proposalId'])
    receipt2=confirm('yong','group-a','group-a-assignment','replan-generated',Confirm(proposalId=newer['proposalId'],expectedBasisToken=newer['basisToken'],expectedBasePlanRevisionId=receipt['revisionId']))
    assert receipt2['revisionNumber']==2


@pytest.mark.parametrize('fault',['cancel','timeout','input','calendar','role','token','state'])
def test_late_result_never_saved(database,fault):
    start();run=service.claim();result,diagnostics=compute(run)
    before=service.proposals('yong','group-a','group-a-assignment')['proposals']
    with transaction() as c:
        if fault=='cancel':c.execute("UPDATE planning_run SET status='CANCELLED' WHERE id=%s",(run['id'],))
        elif fault=='timeout':c.execute("UPDATE planning_run SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=%s",(run['id'],))
        elif fault=='input':c.execute("UPDATE assignment SET input_version=input_version+1 WHERE id='group-a-assignment'")
        elif fault=='calendar':c.execute("UPDATE calendar SET version=version+1 WHERE person_id='li'")
        elif fault=='role':c.execute("UPDATE membership SET role='MEMBER' WHERE person_id='yong' AND workspace_id='group-a'")
        elif fault=='state':c.execute("UPDATE task SET state='IN_PROGRESS' WHERE id='group-a-task'")
        else:c.execute("UPDATE planning_run SET claim_token='replaced' WHERE id=%s",(run['id'],))
    saved=service.finish(run,result,diagnostics=diagnostics)
    assert saved['proposalId'] is None
    with transaction() as c:assert c.execute('SELECT count(*) AS n FROM proposal').fetchone()['n']==len(before)+1 # other group's fixture


def test_worker_subprocess(database):
    start();run=service.claim()
    r=execute(run)
    assert r['status']=='COMPLETED' and r['proposalId']


def test_crash_recovery_no_requeue(database):
    start();run=service.claim()
    with transaction() as c:c.execute("UPDATE planning_run SET heartbeat_at=clock_timestamp()-interval '11 seconds' WHERE id=%s",(run['id'],))
    r=service.get_run('yong','group-a','group-a-assignment',run['id'])
    assert r['status']=='FAILED' and r['error']['code']=='RUN_INTERRUPTED'
    assert service.claim() is None


def test_http_and_manual_candidate(database):
    with TestClient(app) as client:
        token=client.post('/api/auth/login',json={'login':'yong','password':'Only-for-isolated-tests-2026'}).json()['csrfToken']
        base='/api/workspaces/group-a/assignments/group-a-assignment'
        body=request(inputMode='MANUAL',candidateBlocks=[])
        response=client.post(base+'/planning-runs',json=body.model_dump(mode='json'),headers={'X-CSRF-Token':token})
        assert response.status_code==202,response.text
        result=finish_sync(service.claim())
        assert result['outcome']['kind']=='NEEDS_INPUT'
        assert client.get(base+'/planning-runs/'+result['runId']).json()['status']=='COMPLETED'
        assert len(client.get(base+'/plan-proposals').json()['proposals'])==1


def test_duplicate_and_active_request(database):
    _,body=start()
    with pytest.raises(DomainError) as e:
        service.create('yong','group-a','group-a-assignment',body.model_copy(update={'assistantEnabled':True}))
    assert e.value.code=='REQUEST_ID_REUSED'
    with pytest.raises(DomainError) as e:start()
    assert e.value.code=='PLANNING_ALREADY_ACTIVE'


def test_competing_workers_only_one_claim(database):
    start();barrier=Barrier(2)
    def claim():
        barrier.wait();return service.claim()
    with ThreadPoolExecutor(2) as pool:
        a=pool.submit(claim);b=pool.submit(claim)
        assert sum(x is not None for x in (a.result(),b.result()))==1


def test_withdraw_and_member_scope(database):
    start();r=finish_sync(service.claim())
    with pytest.raises(DomainError) as e:service.proposals('li','group-a','group-a-assignment',r['proposalId'],withdraw=True)
    assert e.value.code=='FORBIDDEN'
    assert service.proposals('yong','group-a','group-a-assignment',r['proposalId'],withdraw=True)['status']=='WITHDRAWN'
    with pytest.raises(DomainError):service.get_run('li','group-a','group-a-assignment',r['runId'])


def test_generated_proposal_is_immutable(database):
    import psycopg
    start();r=finish_sync(service.claim())
    with pytest.raises(psycopg.errors.CheckViolation):
        with transaction() as c:c.execute("UPDATE proposal SET blocks='[]' WHERE id=%s",(r['proposalId'],))


def test_completed_cancel_returns_original_draft(database):
    start();run=service.claim();r=finish_sync(run)
    replay=service.finish(run,r['outcome'])
    assert replay['proposalId']==r['proposalId']
    canceled=service.get_run('yong','group-a','group-a-assignment',r['runId'],cancel=True)
    assert canceled['status']=='COMPLETED' and canceled['proposalId']==r['proposalId']


def test_cross_group_busy_is_seen_by_generator(database):
    from .test_confirmation import run as confirm_fixture
    confirm_fixture('group-b')
    start();r=finish_sync(service.claim())
    assert r['outcome']['kind']=='FEASIBLE'
    with transaction() as c:
        busy=c.execute('SELECT end_at FROM reservation').fetchone()['end_at']
    candidate=r['outcome']['candidateBlocks'][0]
    assert datetime.fromisoformat(candidate['startAt'])>=busy


def test_queue_and_two_worker_limit(database):
    # Multiple empty assignments are valid requests, but eventually NEEDS_INPUT.
    with transaction() as c:
        for i in range(12):c.execute("INSERT INTO assignment(id,workspace_id) VALUES(%s,'group-a')",(f'queue-{i}',))
    body=request()
    for i in range(10):service.create('yong','group-a',f'queue-{i}',body)
    with pytest.raises(DomainError) as e:service.create('yong','group-a','queue-10',body)
    assert e.value.code=='PLANNING_BUSY'
    assert service.claim() is not None
    assert service.claim() is not None
    assert service.claim() is None


def test_queued_deadline_includes_wait(database):
    queued,_=start()
    with transaction() as c:c.execute("UPDATE planning_run SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=%s",(queued['runId'],))
    assert service.claim() is None
    assert service.get_run('yong','group-a','group-a-assignment',queued['runId'])['status']=='TIMED_OUT'


def test_planning_database_failure_is_retryable_with_original_request(database,monkeypatch):
    import psycopg
    with TestClient(app) as client:
        csrf=client.post('/api/auth/login',json={'login':'yong','password':'Only-for-isolated-tests-2026'}).json()['csrfToken']
        body=request().model_dump(mode='json')
        def unavailable(*args):raise psycopg.OperationalError('injected connection loss')
        monkeypatch.setattr(service,'create',unavailable)
        response=client.post('/api/workspaces/group-a/assignments/group-a-assignment/planning-runs',json=body,headers={'X-CSRF-Token':csrf})
        assert response.status_code==503
        assert response.json()['error']['code']=='PLANNING_RETRYABLE'
