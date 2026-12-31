import json
import uuid
from datetime import datetime, timezone, timedelta
from psycopg.types.json import Jsonb
from ..db import transaction
from ..feedback import preferences_for
from ..contracts import DomainError
from ..security import scope
from ..scheduling.rules import instant

ACTIVE = ('QUEUED', 'RUNNING')
QUEUE_LOCK = 2454326


def jsonable(value):
    return json.loads(json.dumps(value, default=lambda x: x.isoformat()))


def reap(c):
    c.execute("UPDATE planning_run SET status='TIMED_OUT',finished_at=clock_timestamp(),error=%s WHERE status IN ('QUEUED','RUNNING') AND deadline_at<=clock_timestamp()",(Jsonb({'code':'DEADLINE_EXCEEDED'}),))
    c.execute("UPDATE planning_run SET status='FAILED',finished_at=clock_timestamp(),error=%s WHERE status='RUNNING' AND heartbeat_at<clock_timestamp()-interval '10 seconds'",(Jsonb({'code':'RUN_INTERRUPTED'}),))


def snapshot(c, assignment, request, now):
    aid, wid = assignment['id'], assignment['workspace_id']
    tasks = c.execute('SELECT * FROM task WHERE assignment_id=%s ORDER BY id', (aid,)).fetchall()
    if request.adjustTaskIds and (request.expectedInputVersion != assignment['input_version']
                                 or not set(request.adjustTaskIds) <= {t['id'] for t in tasks}):
        raise DomainError('TASK_LIST_CHANGED')
    # Compare under the assignment lock, after idempotent replay and before queueing.
    # A rename can change the meaning of a quoted title without changing any IDs.
    if request.algorithm == 'AI' and (
        request.expectedInputVersion != assignment['input_version']
        or request.expectedTaskIds != sorted(t['id'] for t in tasks)
    ):
        raise DomainError('TASK_LIST_CHANGED')
    people = sorted({t['person_id'] for t in tasks})
    calendars = {}
    for pid in people:
        cal = c.execute('SELECT * FROM calendar WHERE person_id=%s FOR UPDATE', (pid,)).fetchone()
        if cal and c.execute('SELECT 1 FROM membership WHERE workspace_id=%s AND person_id=%s', (wid,pid)).fetchone():
            calendars[pid] = cal
    old = [{'taskId': x['task_id'], 'personId': x['person_id'], 'startAt': x['start_at'], 'endAt': x['end_at']}
           for x in c.execute('SELECT * FROM plan_slot WHERE revision_id=%s ORDER BY task_id', (assignment['current_revision_id'],)).fetchall()]
    # Only anonymous busy intervals are captured; never other assignment titles.
    busy = [{'personId': x['person_id'], 'startAt': x['start_at'], 'endAt': x['end_at']}
            for x in c.execute('SELECT person_id,start_at,end_at FROM reservation WHERE person_id=ANY(%s) AND assignment_id<>%s AND start_at<%s AND end_at>%s',
                               (people,aid,request.planningBoundary.endAt,request.planningBoundary.startAt)).fetchall()]
    boundary = request.planningBoundary.model_dump(mode='json')
    if assignment.get('deadline'):
        boundary['endAt'] = min(instant(boundary['endAt']), assignment['deadline']).isoformat()
    requirements = c.execute('SELECT id,text,source,origin,confirmed FROM requirement WHERE assignment_id=%s ORDER BY id', (aid,)).fetchall()
    unconfirmed = [x['id'] for x in requirements if not x['confirmed']]
    requirements = [x for x in requirements if x['confirmed']]
    prefs = preferences_for(c, assignment)
    return jsonable({'tasks': tasks, 'calendars': calendars, 'oldBlocks': old, 'scheduleRemaining': True, 'busy': busy,
                     'boundary': boundary, 'now': now, 'keepTaskIds': request.keepTaskIds,
                     'adjustTaskIds': request.adjustTaskIds,
                     'requirements': requirements, 'unconfirmedRequirementIds': unconfirmed,
                     'memberPreferences': {p: prefs[p] for p in calendars if p in prefs},
                     'inputVersion': assignment['input_version'], 'basePlanRevisionId': assignment['current_revision_id']})


def run_view(r):
    return {'runId': r['id'], 'status': r['status'], 'outcome': r['outcome'], 'error': r['error'],
            'proposalId': r['proposal_id'], 'acceptedAt': r['accepted_at'], 'deadlineAt': r['deadline_at'],
            'startedAt': r['started_at'], 'finishedAt': r['finished_at'], 'diagnostics': r['diagnostics']}


def create(actor, wid, aid, body):
    payload = body.model_dump(mode='json')
    with transaction() as c:
        reap(c)
    with transaction() as c:
        assignment = scope(c, actor, wid, aid, manager=True, lock=True)
        previous = c.execute('SELECT * FROM planning_run WHERE actor_id=%s AND workspace_id=%s AND assignment_id=%s AND client_request_id=%s', (actor,wid,aid,body.clientRequestId)).fetchone()
        if previous:
            if previous['request'] != payload:
                raise DomainError('REQUEST_ID_REUSED')
            return run_view(previous)
        now = datetime.now(timezone.utc)
        if body.planningBoundary.endAt <= max(now,body.planningBoundary.startAt):
            raise DomainError('CONSTRAINT_VIOLATION',422,{'violations':['INVALID_BOUNDARY']})
        if body.basePlanRevisionId != assignment['current_revision_id']:
            raise DomainError('STALE_PROPOSAL')
        if (body.operation == 'REPLAN') != bool(assignment['current_revision_id']):
            raise DomainError('CONSTRAINT_VIOLATION',422,{'violations':['INVALID_OPERATION']})
        # One short admission lock makes queue/concurrency limits exact across processes.
        c.execute('SELECT pg_advisory_xact_lock(%s)', (QUEUE_LOCK,))
        if c.execute("SELECT 1 FROM planning_run WHERE actor_id=%s AND assignment_id=%s AND status IN ('QUEUED','RUNNING')", (actor,aid)).fetchone():
            raise DomainError('PLANNING_ALREADY_ACTIVE')
        if c.execute("SELECT count(*) AS n FROM planning_run WHERE status='QUEUED'").fetchone()['n'] >= 10:
            raise DomainError('PLANNING_BUSY',429,{'retryAfterSeconds':2})
        basis = snapshot(c,assignment,body,now)
        rid, token = str(uuid.uuid4()), str(uuid.uuid4())
        row = c.execute("INSERT INTO planning_run(id,actor_id,workspace_id,assignment_id,client_request_id,request,basis,basis_token,status,accepted_at,deadline_at) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'QUEUED',%s,%s) RETURNING *",
                        (rid,actor,wid,aid,body.clientRequestId,Jsonb(payload),Jsonb(basis),token,now,now+timedelta(seconds=60))).fetchone()
        return run_view(row)


def get_run(actor,wid,aid,rid,cancel=False):
    with transaction() as c:
        reap(c)
    with transaction() as c:
        scope(c,actor,wid,aid,manager=True,lock=cancel)
        r = c.execute('SELECT * FROM planning_run WHERE id=%s AND assignment_id=%s FOR UPDATE', (rid,aid)).fetchone()
        if not r:
            raise DomainError('NOT_FOUND',404)
        if cancel and r['status'] in ACTIVE:
            r = c.execute("UPDATE planning_run SET status='CANCELLED',finished_at=clock_timestamp() WHERE id=%s RETURNING *", (rid,)).fetchone()
        return run_view(r)


def claim():
    with transaction() as c:
        c.execute('SELECT pg_advisory_xact_lock(%s)',(QUEUE_LOCK,))
        reap(c)
        if c.execute("SELECT count(*) AS n FROM planning_run WHERE status='RUNNING'").fetchone()['n'] >= 2:
            return None
        row = c.execute("SELECT id FROM planning_run WHERE status='QUEUED' ORDER BY accepted_at,id FOR UPDATE SKIP LOCKED LIMIT 1").fetchone()
        if not row:
            return None
        return c.execute("UPDATE planning_run SET status='RUNNING',claim_token=%s,started_at=clock_timestamp(),heartbeat_at=clock_timestamp() WHERE id=%s RETURNING *", (str(uuid.uuid4()),row['id'])).fetchone()


def guard(run, tool):
    """One shared authorization boundary per fixed tool; not a model-controlled gateway."""
    with transaction() as c:
        scope(c,run['actor_id'],run['workspace_id'],run['assignment_id'],manager=True)
        r = c.execute('SELECT status,claim_token,deadline_at FROM planning_run WHERE id=%s',(run['id'],)).fetchone()
        if r['status'] != 'RUNNING' or r['claim_token'] != run['claim_token'] or r['deadline_at'] <= datetime.now(timezone.utc):
            raise DomainError('RUN_NOT_ACTIVE')


def heartbeat(run):
    with transaction() as c:
        reap(c)
        return bool(c.execute("UPDATE planning_run SET heartbeat_at=clock_timestamp() WHERE id=%s AND claim_token=%s AND status='RUNNING' AND deadline_at>clock_timestamp() RETURNING id", (run['id'],run['claim_token'])).fetchone())


def finish(run, result=None, error=None, diagnostics=None):
    with transaction() as c:
        try:
            a = scope(c,run['actor_id'],run['workspace_id'],run['assignment_id'],manager=True,lock=True)
        except DomainError:
            a = None
            error = {'code':'FORBIDDEN'}
        basis = run['basis']
        if a and not error:
            stale = a['input_version'] != basis['inputVersion'] or a['current_revision_id'] != basis['basePlanRevisionId']
            # Detect out-of-band state writes that bypass the collaboration API.
            if not stale:
                current_states = {x['id']:x['state'] for x in c.execute('SELECT id,state FROM task WHERE assignment_id=%s',(run['assignment_id'],)).fetchall()}
                stale = current_states != {x['id']:x['state'] for x in basis['tasks']}
            for pid,cal in sorted(basis['calendars'].items()):
                current = c.execute('SELECT version FROM calendar WHERE person_id=%s FOR UPDATE',(pid,)).fetchone()
                member = c.execute('SELECT 1 FROM membership WHERE person_id=%s AND workspace_id=%s',(pid,run['workspace_id'])).fetchone()
                stale |= not current or current['version'] != cal['version'] or not member
            if stale:
                error = {'code':'STALE_PROPOSAL'}
        r = c.execute('SELECT * FROM planning_run WHERE id=%s FOR UPDATE',(run['id'],)).fetchone()
        if r['status'] != 'RUNNING' or r['claim_token'] != run['claim_token']:
            return run_view(r)
        if c.execute('SELECT clock_timestamp()>= %s AS expired',(r['deadline_at'],)).fetchone()['expired']:
            c.execute("UPDATE planning_run SET status='TIMED_OUT',finished_at=clock_timestamp() WHERE id=%s",(run['id'],))
            return run_view(c.execute('SELECT * FROM planning_run WHERE id=%s',(run['id'],)).fetchone())
        # Store the draft blocks once. The run projection adds them back for API clients.
        outcome = {} if error else dict(result)
        draft = outcome.get('kind') == 'FEASIBLE'
        blocks = outcome.pop('candidateBlocks') if draft else None
        versions = {p: x['version'] for p, x in basis['calendars'].items()}
        saved = c.execute("""
            UPDATE plan SET run_status=%s, outcome=%s, error=%s, diagnostics=%s,
              proposal_id=%s, input_version=%s, base_revision_id=%s, calendar_versions=%s,
              blocks=%s, boundary=%s, finished_at=clock_timestamp()
            WHERE run_id=%s AND deadline_at>clock_timestamp() RETURNING run_id
        """, ('FAILED' if error else 'COMPLETED', None if error else Jsonb(outcome),
              Jsonb(error) if error else None, Jsonb(diagnostics or {}),
              str(uuid.uuid4()) if draft else None, basis['inputVersion'] if draft else None,
              basis['basePlanRevisionId'] if draft else None, Jsonb(versions) if draft else None,
              Jsonb(blocks) if draft else None, Jsonb(basis['boundary']) if draft else None,
              run['id'])).fetchone()
        if not saved:
            raise DomainError('RUN_NOT_ACTIVE')
        return run_view(c.execute('SELECT * FROM planning_run WHERE id=%s', (run['id'],)).fetchone())


def proposal_view(c,p,assignment):
    reasons = []
    confirm_by = None
    if p['status'] in ('PENDING', 'STALE'):
        if p['input_version'] != assignment['input_version']:
            reasons.append('INPUT_CHANGED')
        if p['base_revision_id'] != assignment['current_revision_id']:
            reasons.append('PLAN_CHANGED')
        versions = p['calendar_versions']
        calendars = c.execute('SELECT person_id,version FROM calendar WHERE person_id=ANY(%s)',
                              (list(versions),)).fetchall()
        if {row['person_id']: row['version'] for row in calendars} != versions:
            reasons.append('AVAILABILITY_CHANGED')
        # Fixed and historical slots may already have started. Only new work expires.
        confirm_by = min((instant(b['startAt']) for b in p['blocks'] if not b.get('fixed')), default=None)
        if confirm_by and confirm_by < datetime.now(timezone.utc):
            reasons.append('START_TIME_PASSED')
    r = c.execute("""SELECT id, outcome, request->>'algorithm' AS requested,
                     diagnostics->'model'->>'reasonCode' AS reason
                     FROM planning_run WHERE proposal_id=%s""",(p['id'],)).fetchone()
    return {'proposalId':p['id'],'basisToken':p['basis_token'],'basePlanRevisionId':p['base_revision_id'],
            'status':'STALE' if reasons else p['status'], 'staleReasons':reasons, 'blocks':p['blocks'],
            'confirmBy':confirm_by.isoformat() if confirm_by else None,
            'planningBoundary':p['boundary'],'runId':r['id'] if r else None,
            'aiResult': r['reason'] if r and r['requested'] == 'AI' else None,
            'diff':r['outcome'].get('diff') if r else None,'currentPlanRevisionId':assignment['current_revision_id']}


def proposals(actor,wid,aid,pid=None,withdraw=False):
    with transaction() as c:
        a = scope(c,actor,wid,aid,manager=withdraw,lock=withdraw)
        if pid:
            p = c.execute('SELECT * FROM proposal WHERE assignment_id=%s AND id=%s',(aid,pid)).fetchone()
            if not p:
                raise DomainError('NOT_FOUND',404)
            if withdraw:
                if p['status']=='APPLIED':
                    raise DomainError('ALREADY_APPLIED')
                p = c.execute("UPDATE proposal SET status='WITHDRAWN' WHERE id=%s RETURNING *",(pid,)).fetchone()
            return proposal_view(c,p,a)
        rows = c.execute('SELECT p.* FROM proposal p LEFT JOIN planning_run r ON r.proposal_id=p.id WHERE p.assignment_id=%s ORDER BY r.accepted_at DESC NULLS LAST,p.id LIMIT 100',(aid,)).fetchall()
        return {'proposals':[proposal_view(c,p,a) for p in rows]}
