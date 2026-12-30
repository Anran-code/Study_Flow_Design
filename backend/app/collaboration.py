"""D-01 collaboration module: requirements, tasks, dependencies, evidence, coverage.

Owned by 董泽福. Reuses the foundation from Yong's modules:
  - security.scope() for every read and write (never a second role system)
  - db.transaction() for the same lock/timeout settings
  - DomainError for the shared {error:{code,details}} envelope

Rules implemented here (see 项目分工.md D-01 and SRS BR-02/03/07/09/11):
  - Only confirmed requirements are formal planning input.
  - Dependencies must stay inside one assignment and remain acyclic.
  - Every planning-relevant edit bumps assignment.input_version so old
    proposals become STALE instead of silently confirmable.
  - Task state moves TODO -> IN_PROGRESS -> REVIEW -> DONE; reopening to
    IN_PROGRESS requires a recorded reason. Only a manager may accept (DONE).
  - Evidence links never imply the content is acceptable.
"""
from datetime import datetime, timezone
from psycopg.types.json import Jsonb
from .contracts import DomainError
from .security import scope
from .feedback import impact

MANAGER_ROLES = ('OWNER', 'LEADER')
TASK_STATES = ('TODO', 'IN_PROGRESS', 'REVIEW', 'DONE')


def _now():
    return datetime.now(timezone.utc)


def _bump_input_version(c, aid):
    """Planning-relevant change: invalidate proposals built on the old inputs."""
    c.execute('UPDATE assignment SET input_version=input_version+1 WHERE id=%s', (aid,))


def _row(row):
    return dict(row) if row is not None else None


def _iso(value):
    return value.isoformat() if value is not None else None


def _require_manager(c, actor, wid):
    """Manager check that reads the role under the workspace lock.

    Callers must already hold the workspace lock (scope(..., lock=True)).
    Checking before taking the lock lets a role revocation that commits while
    this transaction waits for the lock go unnoticed, so the role is re-read
    here rather than accepted from an earlier lookup.
    """
    m = c.execute('SELECT role FROM membership WHERE workspace_id=%s AND person_id=%s', (wid, actor)).fetchone()
    if not m or m['role'] not in MANAGER_ROLES:
        raise DomainError('FORBIDDEN', 403)
    return m['role']


def _require_member(c, actor, wid, pid):
    if not c.execute('SELECT 1 FROM membership WHERE workspace_id=%s AND person_id=%s', (wid, pid)).fetchone():
        raise DomainError('INVALID_REQUEST', 422, [{'field': 'personId', 'type': 'not_a_member'}])


def _role(c, actor, wid):
    m = c.execute('SELECT role FROM membership WHERE workspace_id=%s AND person_id=%s', (wid, actor)).fetchone()
    return m['role'] if m else None


def _require_task_authority(c, actor, wid, task_row, action='modify'):
    """A member may only act on their own task; a manager may act on any.

    This is the rule from 用户角色与权限口径: 普通成员只能更新本人任务允许的字段.
    Callers must hold the assignment lock so the role cannot change underneath.
    """
    role = _role(c, actor, wid)
    if role in MANAGER_ROLES:
        return
    if task_row['person_id'] != actor:
        raise DomainError('FORBIDDEN', 403, {'hint': f'Only the assignee or a manager may {action} this task'})


# ------------------------------------------------------------------ assignment --

def list_assignments(c, actor, wid):
    scope(c, actor, wid)
    rows = c.execute(
        'SELECT * FROM assignment WHERE workspace_id=%s ORDER BY created_at, id', (wid,)
    ).fetchall()
    return {'assignments': [_assignment(r) for r in rows]}


def get_assignment(c, actor, wid, aid):
    a = scope(c, actor, wid, aid)
    return _assignment(a)


def _assignment(a):
    return {
        'id': a['id'],
        'workspaceId': a['workspace_id'],
        'title': a['title'],
        'description': a['description'],
        'deadline': _iso(a['deadline']),
        'lifecycle': a['lifecycle'], 'completedBy': a['completed_by'], 'completedAt': _iso(a['completed_at']),
        'inputVersion': a['input_version'],
        'currentRevisionId': a['current_revision_id'],
    }


def update_assignment(c, actor, wid, aid, body):
    a = scope(c, actor, wid, aid, lock=True)
    _require_manager(c, actor, wid)
    if body.title is not None and not body.title.strip():
        raise DomainError('INVALID_ASSIGNMENT',422)
    if body.deadline and body.deadline != a['deadline']:
        affected = c.execute('SELECT id FROM task WHERE assignment_id=%s AND deadline>%s',
                             (aid,body.deadline)).fetchall()
        if affected:
            raise DomainError('TASK_DEADLINE_CONFLICT',409,affected)
    # Title/description are not planning input; a deadline change is.
    planning_changed = body.deadline is not None and body.deadline != a['deadline']
    c.execute(
        'UPDATE assignment SET title=COALESCE(%s,title), description=COALESCE(%s,description), '
        'deadline=COALESCE(%s,deadline) WHERE id=%s',
        (body.title, body.description, body.deadline, aid),
    )
    if planning_changed:
        _bump_input_version(c, aid)
    return get_assignment(c, actor, wid, aid)


# --------------------------------------------------------------- requirements --

def list_requirements(c, actor, wid, aid):
    scope(c, actor, wid, aid)
    rows = c.execute(
        'SELECT * FROM requirement WHERE assignment_id=%s ORDER BY created_at, id', (aid,)
    ).fetchall()
    return {'requirements': [_requirement(r) for r in rows], 'inputVersion': _assignment(
        c.execute('SELECT * FROM assignment WHERE id=%s', (aid,)).fetchone())['inputVersion']}


def _requirement(r):
    return {
        'id': r['id'],
        'assignmentId': r['assignment_id'],
        'text': r['text'],
        'source': r['source'],
        'origin': r['origin'],
        'confirmed': r['confirmed'],
        'confirmedBy': r['confirmed_by'],
        'confirmedAt': _iso(r['confirmed_at']),
        'createdAt': _iso(r['created_at']),
    }


def create_requirement(c, actor, wid, aid, body, rid):
    scope(c, actor, wid, aid, lock=True)
    # Any member may record a candidate requirement, but it stays unconfirmed
    # until someone with authority confirms it (BR-02).
    if body.source == 'ORIGINAL' and not body.origin:
        raise DomainError('INVALID_REQUEST', 422, [{'field': 'origin', 'type': 'required_for_original'}])
    c.execute(
        'INSERT INTO requirement(id,assignment_id,text,source,origin) VALUES(%s,%s,%s,%s,%s)',
        (rid, aid, body.text.strip(), body.source, body.origin),
    )
    # An unconfirmed requirement blocks planning, including drafts already in flight.
    _bump_input_version(c, aid)
    return _requirement(c.execute('SELECT * FROM requirement WHERE id=%s', (rid,)).fetchone())


def update_requirement(c, actor, wid, aid, rid, body):
    scope(c, actor, wid, aid, lock=True)
    row = c.execute('SELECT * FROM requirement WHERE id=%s AND assignment_id=%s', (rid, aid)).fetchone()
    if not row:
        raise DomainError('NOT_FOUND', 404)
    if row['confirmed']:
        # Editing a confirmed requirement invalidates the basis other people rely on.
        raise DomainError('REQUIREMENT_CONFIRMED', 409, {'hint': 'Create a new requirement version or unconfirm first'})
    c.execute(
        'UPDATE requirement SET text=COALESCE(%s,text), origin=COALESCE(%s,origin) WHERE id=%s',
        (body.text.strip() if body.text else None, body.origin, rid),
    )
    _bump_input_version(c, aid)
    return _requirement(c.execute('SELECT * FROM requirement WHERE id=%s', (rid,)).fetchone())


def confirm_requirement(c, actor, wid, aid, rid, confirmed):
    scope(c, actor, wid, aid, lock=True)
    _require_manager(c, actor, wid)
    row = c.execute('SELECT * FROM requirement WHERE id=%s AND assignment_id=%s', (rid, aid)).fetchone()
    if not row:
        raise DomainError('NOT_FOUND', 404)
    if confirmed:
        c.execute(
            'UPDATE requirement SET confirmed=true, confirmed_by=%s, confirmed_at=now() WHERE id=%s',
            (actor, rid),
        )
    else:
        c.execute(
            'UPDATE requirement SET confirmed=false, confirmed_by=NULL, confirmed_at=NULL WHERE id=%s', (rid,)
        )
    # Confirming changes which requirements are formal planning input.
    _bump_input_version(c, aid)
    return _requirement(c.execute('SELECT * FROM requirement WHERE id=%s', (rid,)).fetchone())


def delete_requirement(c, actor, wid, aid, rid):
    scope(c, actor, wid, aid, lock=True)
    _require_manager(c, actor, wid)
    if c.execute('SELECT 1 FROM requirement WHERE id=%s AND assignment_id=%s AND confirmed',(rid,aid)).fetchone():
        raise DomainError('REQUIREMENT_CONFIRMED',409)
    if c.execute('SELECT 1 FROM task_requirement WHERE requirement_id=%s', (rid,)).fetchone():
        raise DomainError('REQUIREMENT_IN_USE', 409)
    if c.execute('SELECT 1 FROM evidence_requirement WHERE requirement_id=%s',(rid,)).fetchone():
        raise DomainError('REQUIREMENT_IN_USE',409)
    deleted = c.execute('DELETE FROM requirement WHERE id=%s AND assignment_id=%s', (rid, aid)).rowcount
    if not deleted:
        raise DomainError('NOT_FOUND', 404)
    _bump_input_version(c, aid)
    return {'deleted': True}


# ---------------------------------------------------------------------- task --

def list_tasks(c, actor, wid, aid):
    # Read the version first so concurrent edits can only make this snapshot stale.
    assignment = scope(c, actor, wid, aid)
    # Newest first: a long list is easier to scan when recent edits are on top.
    rows = c.execute(
        'SELECT * FROM task WHERE assignment_id=%s ORDER BY created_at DESC, id', (aid,)
    ).fetchall()
    links = c.execute('SELECT task_id, requirement_id FROM task_requirement WHERE assignment_id=%s', (aid,)).fetchall()
    by_task = {}
    for link in links:
        by_task.setdefault(link['task_id'], []).append(link['requirement_id'])
    return {'tasks': [_task(r, by_task.get(r['id'], [])) for r in rows],
            'inputVersion': assignment['input_version']}


def _task(r, requirement_ids):
    return {
        'id': r['id'],
        'assignmentId': r['assignment_id'],
        'title': r['title'],
        'personId': r['person_id'],
        'durationSeconds': r['duration_seconds'],
        'deadline': _iso(r['deadline']),
        'state': r['state'],
        'predecessors': r['predecessors'],
        'requirementIds': requirement_ids,
        'blocked': r['blocked'],
        'blockedReason': r['blocked_reason'],
    }


def _validate_dependency_graph(c, aid, task_id, predecessors):
    """Application-level check that gives a useful error before the DB trigger fires."""
    if len(set(predecessors)) != len(predecessors):
        raise DomainError('DEPENDENCY_DUPLICATE', 422, {'taskId': task_id})
    if task_id in predecessors:
        raise DomainError('DEPENDENCY_CYCLE', 422, {'taskId': task_id})
    rows = c.execute('SELECT id, predecessors FROM task WHERE assignment_id=%s', (aid,)).fetchall()
    graph = {r['id']: list(r['predecessors']) for r in rows}
    graph[task_id] = list(predecessors)

    for dep in predecessors:
        if dep not in graph:
            # Either it does not exist at all, or it lives in another assignment.
            other = c.execute('SELECT assignment_id FROM task WHERE id=%s', (dep,)).fetchone()
            if other:
                raise DomainError('CROSS_ASSIGNMENT_DEPENDENCY', 422, {'taskId': task_id, 'predecessor': dep})
            raise DomainError('NOT_FOUND', 404, {'predecessor': dep})

    # Cycle check over the prospective graph.
    visiting, done = set(), set()

    def visit(node):
        if node in done:
            return False
        if node in visiting:
            return True
        visiting.add(node)
        for dep in graph.get(node, []):
            if visit(dep):
                return True
        visiting.discard(node)
        done.add(node)
        return False

    for node in graph:
        if visit(node):
            raise DomainError('DEPENDENCY_CYCLE', 422, {'taskId': task_id})


def create_task(c, actor, wid, aid, body, tid):
    scope(c, actor, wid, aid, lock=True)
    _require_member(c, actor, wid, body.personId)
    if body.title is not None and not body.title.strip():
        raise DomainError('INVALID_REQUEST',422)
    if body.personId and body.personId != actor:
        _require_manager(c,actor,wid)
    for rid in body.requirementIds:
        if not c.execute('SELECT 1 FROM requirement WHERE assignment_id=%s AND id=%s', (aid, rid)).fetchone():
            raise DomainError('NOT_FOUND', 404, {'requirement': rid})
    _validate_dependency_graph(c, aid, tid, body.predecessors)
    c.execute(
        'INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline,title,predecessors) '
        'VALUES(%s,%s,%s,%s,%s,%s,%s)',
        (tid, aid, body.personId, body.durationSeconds, body.deadline, body.title.strip(), Jsonb(body.predecessors)),
    )
    for rid in body.requirementIds:
        c.execute('INSERT INTO task_requirement VALUES(%s,%s,%s)', (tid, rid, aid))
    _bump_input_version(c, aid)
    return _load_task(c, aid, tid)


def update_task(c, actor, wid, aid, tid, body):
    scope(c, actor, wid, aid, lock=True)
    row = c.execute('SELECT * FROM task WHERE id=%s AND assignment_id=%s', (tid, aid)).fetchone()
    if not row:
        raise DomainError('NOT_FOUND', 404)
    # A member may only edit their own task; managers may edit any (BR-01).
    _require_task_authority(c, actor, wid, row, 'modify')
    if row['state'] != 'TODO' and (body.model_fields_set - {'durationSeconds'} or row['state'] != 'IN_PROGRESS'
            or c.execute('SELECT 1 FROM plan_slot WHERE task_id=%s',(tid,)).fetchone()):
        raise DomainError('TASK_STARTED',409)
    if body.personId is not None:
        _require_member(c, actor, wid, body.personId)
    if body.title is not None and not body.title.strip():
        raise DomainError('INVALID_REQUEST',422)
    if body.personId and body.personId != actor:
        _require_manager(c,actor,wid)
    predecessors = row['predecessors'] if body.predecessors is None else body.predecessors
    if body.predecessors is not None:
        _validate_dependency_graph(c, aid, tid, predecessors)
    for rid in body.requirementIds or []:
        if not c.execute('SELECT 1 FROM requirement WHERE assignment_id=%s AND id=%s', (aid, rid)).fetchone():
            raise DomainError('NOT_FOUND', 404, {'requirement': rid})

    planning_changed = any(
        [
            body.personId is not None and body.personId != row['person_id'],
            body.durationSeconds is not None and body.durationSeconds != row['duration_seconds'],
            body.deadline is not None and body.deadline != row['deadline'],
            body.predecessors is not None and body.predecessors != row['predecessors'],
        ]
    )
    c.execute(
        'UPDATE task SET title=COALESCE(%s,title), person_id=COALESCE(%s,person_id), '
        'duration_seconds=COALESCE(%s,duration_seconds), deadline=COALESCE(%s,deadline), '
        'predecessors=COALESCE(%s,predecessors), updated_at=now() WHERE id=%s',
        (
            body.title.strip() if body.title else None,
            body.personId,
            body.durationSeconds,
            body.deadline,
            Jsonb(predecessors) if body.predecessors is not None else None,
            tid,
        ),
    )
    if body.requirementIds is not None:
        c.execute('DELETE FROM task_requirement WHERE task_id=%s', (tid,))
        for rid in body.requirementIds:
            c.execute('INSERT INTO task_requirement VALUES(%s,%s,%s)', (tid, rid, aid))
    if planning_changed or body.requirementIds is not None or body.title is not None:
        _bump_input_version(c, aid)
    return _load_task(c, aid, tid)


def _load_task(c, aid, tid):
    r = c.execute('SELECT * FROM task WHERE id=%s AND assignment_id=%s', (tid, aid)).fetchone()
    if not r:
        raise DomainError('NOT_FOUND', 404)
    reqs = [x['requirement_id'] for x in c.execute('SELECT requirement_id FROM task_requirement WHERE task_id=%s', (tid,)).fetchall()]
    return _task(r, reqs)


def delete_task(c, actor, wid, aid, tid):
    scope(c, actor, wid, aid, lock=True)
    _require_manager(c, actor, wid)
    dependents = c.execute(
        "SELECT id FROM task WHERE assignment_id=%s AND predecessors @> %s::jsonb", (aid, Jsonb([tid]))
    ).fetchall()
    if dependents:
        raise DomainError('TASK_HAS_DEPENDENTS', 409, {'tasks': [d['id'] for d in dependents]})
    if c.execute("""SELECT 1 FROM task WHERE id=%s AND assignment_id=%s AND
                 (state<>'TODO' OR EXISTS(SELECT FROM plan_slot WHERE task_id=%s)
                 OR EXISTS(SELECT FROM evidence_task WHERE task_id=%s)
                 OR EXISTS(SELECT FROM work_event WHERE task_id=%s))""",(tid,aid,tid,tid,tid)).fetchone():
        raise DomainError('TASK_HAS_HISTORY',409)
    deleted = c.execute('DELETE FROM task WHERE id=%s AND assignment_id=%s', (tid, aid)).rowcount
    if not deleted:
        raise DomainError('NOT_FOUND', 404)
    _bump_input_version(c, aid)
    return {'deleted': True}


# ------------------------------------------------------------- task lifecycle --

def set_task_state(c, actor, wid, aid, tid, body):
    """BR-09 state machine. Only a manager may accept; reopening needs a reason."""
    assignment = scope(c, actor, wid, aid, lock=True)
    role = _role(c, actor, wid)
    row = c.execute('SELECT * FROM task WHERE id=%s AND assignment_id=%s', (tid, aid)).fetchone()
    if not row:
        raise DomainError('NOT_FOUND', 404)

    current, target = row['state'], body.state
    is_manager = role in MANAGER_ROLES
    is_owner = row['person_id'] == actor

    # A member may only move their own task. Acceptance and reopening are
    # manager-only actions checked separately below.
    if not is_manager and not is_owner:
        raise DomainError('FORBIDDEN', 403, {'hint': 'Only the assignee or a manager may change task state'})

    allowed = {
        'TODO': {'IN_PROGRESS'},
        'IN_PROGRESS': {'REVIEW', 'TODO'},
        'REVIEW': {'DONE', 'IN_PROGRESS'},
        'DONE': {'IN_PROGRESS'},
    }
    if target not in allowed[current]:
        raise DomainError('INVALID_STATE_TRANSITION', 409, {'from': current, 'to': target})

    if target == 'DONE' and not is_manager:
        raise DomainError('FORBIDDEN', 403, {'hint': 'Only a manager can accept a task'})
    if current == 'REVIEW' and target == 'IN_PROGRESS' and is_manager and not (body.reason or '').strip():
        raise DomainError('RETURN_REASON_REQUIRED',422)
    if current == 'DONE' and target == 'IN_PROGRESS':
        _require_member(c, actor, wid, row['person_id'])
        if not is_manager:
            raise DomainError('FORBIDDEN', 403, {'hint': 'Only a manager can reopen a finished task'})
        if not body.reason or not body.reason.strip():
            raise DomainError('REOPEN_REASON_REQUIRED', 422)

    # A blocked task cannot start, and an unfinished predecessor blocks progress.
    if target in ('IN_PROGRESS', 'REVIEW', 'DONE'):
        if row['blocked']:
            raise DomainError('TASK_BLOCKED', 409, {'reason': row['blocked_reason']})
        unfinished = c.execute(
            "SELECT id FROM task WHERE assignment_id=%s AND state<>'DONE' AND id=ANY(%s)",
            (aid, row['predecessors']),
        ).fetchall() if row['predecessors'] else []
        if unfinished and target != 'IN_PROGRESS':
            raise DomainError('PREDECESSOR_INCOMPLETE', 409, {'tasks': [u['id'] for u in unfinished]})

    c.execute('INSERT INTO work_event(assignment_id,task_id,actor_id,action,reason) VALUES(%s,%s,%s,%s,%s)',
              (aid,tid,actor,current+' → '+target,body.reason))
    c.execute(
        'UPDATE task SET previous_state=state, state_changed_at=clock_timestamp(), progress_report=NULL, state=%s, reopen_reason=%s, updated_at=now() WHERE id=%s',
        (target, body.reason if current == 'DONE' else row['reopen_reason'], tid),
    )
    # Execution state determines which planned blocks must remain fixed.
    _bump_input_version(c, aid)
    assignment['input_version'] += 1
    return {**_load_task(c, aid, tid), 'progressImpact': impact(c, assignment)}


def set_task_blocked(c, actor, wid, aid, tid, body):
    scope(c, actor, wid, aid, lock=True)
    row = c.execute('SELECT * FROM task WHERE id=%s AND assignment_id=%s', (tid, aid)).fetchone()
    if not row:
        raise DomainError('NOT_FOUND', 404)
    _require_task_authority(c, actor, wid, row, 'block')
    if row['state']=='DONE':
        raise DomainError('INVALID_STATE_TRANSITION',409)
    if body.blocked and not (body.reason and body.reason.strip()):
        raise DomainError('INVALID_REQUEST', 422, [{'field': 'reason', 'type': 'required_when_blocked'}])
    c.execute(
        'UPDATE task SET blocked=%s, blocked_reason=%s, updated_at=now() WHERE id=%s',
        (body.blocked, body.reason if body.blocked else None, tid),
    )
    return _load_task(c, aid, tid)


# ------------------------------------------------------------------ evidence --

EVIDENCE_METADATA = """
    SELECT e.*, f.filename, octet_length(f.content) AS file_size
    FROM evidence e LEFT JOIN evidence_file f ON f.evidence_id=e.id
"""


def list_evidence(c, actor, wid, aid):
    scope(c, actor, wid, aid)
    rows = c.execute(EVIDENCE_METADATA + ' WHERE e.assignment_id=%s ORDER BY e.created_at, e.id', (aid,)).fetchall()
    tasks = c.execute('SELECT evidence_id, task_id FROM evidence_task WHERE assignment_id=%s', (aid,)).fetchall()
    reqs = c.execute(
        'SELECT evidence_id, requirement_id FROM evidence_requirement WHERE assignment_id=%s', (aid,)
    ).fetchall()
    tmap, rmap = {}, {}
    for t in tasks:
        tmap.setdefault(t['evidence_id'], []).append(t['task_id'])
    for r in reqs:
        rmap.setdefault(r['evidence_id'], []).append(r['requirement_id'])
    return {'evidence': [_evidence(r, tmap.get(r['id'], []), rmap.get(r['id'], [])) for r in rows]}


def _evidence(r, task_ids, requirement_ids):
    return {
        'id': r['id'],
        'assignmentId': r['assignment_id'],
        'url': r['url'],
        'filename': r['filename'],
        'fileSize': r['file_size'],
        'kind': r['kind'],
        'label': r['label'],
        'taskIds': task_ids,
        'requirementIds': requirement_ids,
        'verifiedAt': _iso(r['verified_at']),
        'verifiedBy': r['verified_by'],
        'createdAt': _iso(r['created_at']),
    }


def create_evidence(c, actor, wid, aid, body, eid):
    scope(c, actor, wid, aid, lock=True)
    for tid in body.taskIds:
        if not c.execute('SELECT 1 FROM task WHERE assignment_id=%s AND id=%s', (aid, tid)).fetchone():
            raise DomainError('NOT_FOUND', 404, {'task': tid})
    for rid in body.requirementIds:
        if not c.execute('SELECT 1 FROM requirement WHERE assignment_id=%s AND id=%s', (aid, rid)).fetchone():
            raise DomainError('NOT_FOUND', 404, {'requirement': rid})
    c.execute(
        'INSERT INTO evidence(id,assignment_id,url,kind,label,created_by) VALUES(%s,%s,%s,%s,%s,%s)',
        (eid, aid, body.url.strip(), body.kind, body.label, actor),
    )
    for tid in body.taskIds:
        c.execute('INSERT INTO evidence_task VALUES(%s,%s,%s)', (eid, tid, aid))
    for rid in body.requirementIds:
        c.execute('INSERT INTO evidence_requirement VALUES(%s,%s,%s)', (eid, rid, aid))
    return _load_evidence(c, aid, eid)


def _load_evidence(c, aid, eid):
    r = c.execute(EVIDENCE_METADATA + ' WHERE e.id=%s AND e.assignment_id=%s', (eid, aid)).fetchone()
    if not r:
        raise DomainError('NOT_FOUND', 404)
    tasks = [x['task_id'] for x in c.execute('SELECT task_id FROM evidence_task WHERE evidence_id=%s', (eid,)).fetchall()]
    reqs = [x['requirement_id'] for x in c.execute('SELECT requirement_id FROM evidence_requirement WHERE evidence_id=%s', (eid,)).fetchall()]
    return _evidence(r, tasks, reqs)


def verify_evidence(c, actor, wid, aid, eid, verified):
    scope(c, actor, wid, aid, lock=True)
    _require_manager(c, actor, wid)
    if not c.execute('SELECT 1 FROM evidence WHERE id=%s AND assignment_id=%s', (eid, aid)).fetchone():
        raise DomainError('NOT_FOUND', 404)
    if verified:
        c.execute('UPDATE evidence SET verified_at=now(), verified_by=%s WHERE id=%s', (actor, eid))
    else:
        c.execute('UPDATE evidence SET verified_at=NULL, verified_by=NULL WHERE id=%s', (eid,))
    return _load_evidence(c, aid, eid)


def delete_evidence(c, actor, wid, aid, eid):
    scope(c, actor, wid, aid, lock=True)
    _require_manager(c, actor, wid)
    _record_replacement(c,actor,aid,eid,'移除成果')
    deleted = c.execute('DELETE FROM evidence WHERE id=%s AND assignment_id=%s', (eid, aid)).rowcount
    if not deleted:
        raise DomainError('NOT_FOUND', 404)
    return {'deleted': True}


# ------------------------------------------------------------------ coverage --

def coverage(c, actor, wid, aid):
    """Requirement -> task -> evidence index (BR-11).

    Status is MISSING / UNVERIFIED / COVERED. COVERED only means a verified
    evidence item is linked; it never claims the content is acceptable.
    """
    scope(c, actor, wid, aid)
    requirements = c.execute(
        'SELECT * FROM requirement WHERE assignment_id=%s ORDER BY created_at, id', (aid,)
    ).fetchall()
    tasks_by_req = c.execute(
        'SELECT requirement_id, task_id FROM task_requirement WHERE assignment_id=%s', (aid,)
    ).fetchall()
    evidence_by_req = c.execute(
        'SELECT requirement_id, evidence_id FROM evidence_requirement WHERE assignment_id=%s', (aid,)
    ).fetchall()
    verified = {
        r['id']: r['verified_at'] is not None
        for r in c.execute('SELECT id, verified_at FROM evidence WHERE assignment_id=%s', (aid,)).fetchall()
    }

    tmap, emap = {}, {}
    for t in tasks_by_req:
        tmap.setdefault(t['requirement_id'], []).append(t['task_id'])
    for e in evidence_by_req:
        emap.setdefault(e['requirement_id'], []).append(e['evidence_id'])

    items = []
    for req in requirements:
        task_ids = sorted(tmap.get(req['id'], []))
        evidence_ids = sorted(emap.get(req['id'], []))
        if not evidence_ids:
            status = 'MISSING'
        elif all(verified.get(eid) for eid in evidence_ids):
            status = 'COVERED'
        else:
            status = 'UNVERIFIED'
        items.append(
            {
                'requirementId': req['id'],
                'text': req['text'],
                'confirmed': req['confirmed'],
                'taskIds': task_ids,
                'evidenceIds': evidence_ids,
                'status': status,
            }
        )
    summary = {
        'total': len(items),
        'missing': sum(1 for i in items if i['status'] == 'MISSING'),
        'unverified': sum(1 for i in items if i['status'] == 'UNVERIFIED'),
        'covered': sum(1 for i in items if i['status'] == 'COVERED'),
    }
    return {'requirements': items, 'summary': summary}


def _record_replacement(c,actor,aid,eid,action):
    old = _load_evidence(c,aid,eid)
    if old['verifiedAt']:
        raise DomainError('UNVERIFY_FIRST',409)
    c.execute('INSERT INTO work_event(assignment_id,actor_id,action,reason) VALUES(%s,%s,%s,%s)',
              (aid,actor,action,eid+' '+(old['filename'] or old['url'])))


def replace_evidence(c,actor,wid,aid,eid,body):
    scope(c,actor,wid,aid,manager=True,lock=True)
    if not body.url.lower().startswith(('http://','https://')):
        raise DomainError('INVALID_REQUEST',422)
    _record_replacement(c,actor,aid,eid,'替换成果')
    c.execute('DELETE FROM evidence_file WHERE evidence_id=%s', (eid,))
    c.execute("UPDATE evidence SET kind='LINK',url=%s,label=%s WHERE id=%s",(body.url,body.label,eid))
    return _load_evidence(c,aid,eid)
