from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import pytest
from psycopg.types.json import Jsonb
from backend.app.db import transaction
from backend.app.contracts import Confirm,DomainError
from backend.app.plans import confirm,deliver_once

def body(group='group-a',pid=None):return Confirm(proposalId=pid or group+'-proposal',expectedBasisToken='demo-basis',expectedBasePlanRevisionId=None)
def run(group='group-a',key='key',request=None,**kw):return confirm('yong' if group=='group-a' else 'dong',group,group+'-assignment',key,request or body(group),**kw)
def counts():
    with transaction() as c:return {t:c.execute('SELECT count(*) AS n FROM '+t).fetchone()['n'] for t in ['revision','reservation','plan_slot','outbox','notification']}
def attempt(barrier,group,request=None,key='key'):
    barrier.wait()
    try:return ('ok',run(group,key,request))
    except DomainError as e:return (e.code,None)

@pytest.mark.parametrize('round',range(10))
def test_cross_group_race(database,round):
    barrier=Barrier(2)
    with ThreadPoolExecutor(2) as pool:
        a=pool.submit(attempt,barrier,'group-a');b=pool.submit(attempt,barrier,'group-b')
        assert sorted([a.result()[0],b.result()[0]])==['SCHEDULE_CONFLICT','ok']
    assert counts()['revision']==counts()['reservation']==1

@pytest.mark.parametrize('round',range(10))
def test_same_assignment_race(database,round):
    with transaction() as c:c.execute("INSERT INTO proposal SELECT 'second',assignment_id,basis_token,input_version,base_revision_id,calendar_versions,blocks,boundary,status FROM proposal WHERE id='group-a-proposal'")
    barrier=Barrier(2)
    with ThreadPoolExecutor(2) as pool:
        a=pool.submit(attempt,barrier,'group-a',body(), 'one');b=pool.submit(attempt,barrier,'group-a',body(pid='second'),'two')
        assert sorted([a.result()[0],b.result()[0]])==['STALE_PROPOSAL','ok']
    assert counts()['revision']==1

@pytest.mark.parametrize('round',range(10))
@pytest.mark.parametrize('point',['after_reservation_delete','before_outbox','before_commit'])
def test_rollback_and_retry(database,round,point):
    def fault(stage):
        if stage==point:raise RuntimeError('injected transaction fault')
    with pytest.raises(RuntimeError):run(fault=fault)
    assert all(counts()[t]==0 for t in ['revision','reservation','plan_slot','outbox'])
    with transaction() as c:
        assert c.execute("SELECT status FROM proposal WHERE id='group-a-proposal'").fetchone()['status']=='PENDING'
        assert c.execute('SELECT receipt FROM confirmation').fetchone()['receipt'] is None
    run();assert counts()['revision']==1

def test_idempotency_and_revocation(database):
    receipt=run();assert run()==receipt;assert run()==receipt
    with pytest.raises(DomainError) as err:run(request=body().model_copy(update={'expectedBasisToken':'other'}))
    assert err.value.code=='IDEMPOTENCY_KEY_REUSED'
    with pytest.raises(DomainError) as err:run(key='new')
    assert err.value.code=='ALREADY_APPLIED'
    with transaction() as c:
        c.execute("SELECT id FROM workspace WHERE id='group-a' FOR UPDATE")
        c.execute("UPDATE membership SET role='MEMBER' WHERE workspace_id='group-a' AND person_id='yong'")
    with pytest.raises(DomainError) as err:run()
    assert err.value.code=='FORBIDDEN'
    assert counts()['revision']==1

def test_outbox_retry(database):
    run();assert counts()['notification']==0
    assert deliver_once()==1;assert deliver_once()==0
    with transaction() as c:c.execute('UPDATE outbox SET delivered_at=NULL')
    assert deliver_once()==1;assert counts()['notification']==3

def test_changed_input(database):
    with transaction() as c:c.execute("UPDATE assignment SET input_version=input_version+1 WHERE id='group-a-assignment'")
    with pytest.raises(DomainError) as err:run()
    assert err.value.code=='STALE_PROPOSAL';assert counts()['revision']==0

def test_bad_candidate(database):
    with transaction() as c:
        p=c.execute("SELECT blocks FROM proposal WHERE id='group-a-proposal'").fetchone()['blocks']
        p[0]['personId']='dong'
        c.execute("UPDATE proposal SET blocks=%s WHERE id='group-a-proposal'",(Jsonb(p),))
    with pytest.raises(DomainError) as err:run()
    assert err.value.code=='CONSTRAINT_VIOLATION';assert counts()['revision']==0


@pytest.mark.parametrize('round',range(10))
def test_failed_replan_retains_old_version(database,round):
    first=run()
    with transaction() as c:
        c.execute("INSERT INTO proposal SELECT 'replan',assignment_id,basis_token,input_version,%s,calendar_versions,blocks,boundary,'PENDING' FROM proposal WHERE id='group-a-proposal'",(first['revisionId'],))
    request=body(pid='replan').model_copy(update={'expectedBasePlanRevisionId':first['revisionId']})
    before=counts()
    def fault(stage):
        if stage=='before_commit':raise RuntimeError('injected precommit failure')
    with pytest.raises(RuntimeError):run(key='replan',request=request,fault=fault)
    assert counts()==before
    with transaction() as c:
        assert c.execute("SELECT current_revision_id FROM assignment WHERE id='group-a-assignment'").fetchone()['current_revision_id']==first['revisionId']
    second=run(key='replan',request=request)
    assert second['revisionNumber']==2 and counts()['reservation']==1

def test_adjacent_intervals_allowed(database):
    from datetime import timedelta
    from backend.app.contracts import interval
    run()
    with transaction() as c:
        blocks=c.execute("SELECT blocks FROM proposal WHERE id='group-b-proposal'").fetchone()['blocks']
        a,b=interval(blocks[0]);blocks[0]['startAt']=(a+timedelta(hours=1)).isoformat();blocks[0]['endAt']=(b+timedelta(hours=1)).isoformat()
        c.execute("UPDATE proposal SET blocks=%s WHERE id='group-b-proposal'",(Jsonb(blocks),))
    run('group-b');assert counts()['reservation']==2

def test_database_exclusion_is_final_guard(database):
    import psycopg
    run()
    with pytest.raises(psycopg.errors.ExclusionViolation):
        with transaction() as c:
            c.execute("INSERT INTO revision(id,assignment_id,number,proposal_id,confirmed_by,summary) VALUES('injected','group-b-assignment',1,'group-b-proposal','dong','{}')")
            c.execute("INSERT INTO plan_slot SELECT 'injected-slot','injected','group-b-task',person_id,start_at,end_at FROM reservation")
            c.execute("INSERT INTO reservation SELECT 'injected-slot','group-b-assignment',person_id,start_at,end_at FROM reservation")
    assert counts()['revision']==counts()['reservation']==1

def test_calendar_version_invalidates_proposal(database):
    with transaction() as c:c.execute("UPDATE calendar SET version=version+1 WHERE person_id='li'")
    with pytest.raises(DomainError) as err:run()
    assert err.value.code=='STALE_PROPOSAL'

def test_history_immutable(database):
    import psycopg
    run()
    with pytest.raises(psycopg.errors.RaiseException):
        with transaction() as c:c.execute("UPDATE revision SET summary='{}'")
