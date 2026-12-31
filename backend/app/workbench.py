"""Group invitations, assignment creation and the authenticated home page."""
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends
from pydantic import AwareDatetime, Field

from .collaboration import _assignment, MANAGER_ROLES
from .contracts import DTO, DomainError
from .db import transaction
from .security import scope


class NewAssignment(DTO):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default='', max_length=2000)
    deadline: AwareDatetime
    workspaceId: str | None = None
    groupName: str | None = Field(default=None, max_length=80)


class Invitation(DTO):
    login: str = Field(min_length=1, max_length=100)
    assignmentId: str


class Answer(DTO):
    accept: bool


def create(c, user, body):
    if not body.title.strip() or body.deadline <= datetime.now(timezone.utc):
        raise DomainError('INVALID_ASSIGNMENT', 422)
    if body.workspaceId is not None:
        wid = body.workspaceId
        scope(c, user, wid, manager=True, lock=True)
    else:
        name = (body.groupName or '').strip()
        if not name:
            raise DomainError('GROUP_NAME_REQUIRED', 422)
        wid = str(uuid4())
        c.execute("INSERT INTO workspace(id,kind,display_name) VALUES(%s,'GROUP',%s)", (wid, name))
        c.execute("INSERT INTO membership VALUES(%s,%s,'LEADER')", (wid, user))
    row = c.execute(
        """INSERT INTO assignment(id,workspace_id,title,description,deadline)
           VALUES(%s,%s,%s,%s,%s) RETURNING *""",
        (str(uuid4()), wid, body.title.strip(), body.description.strip(), body.deadline),
    ).fetchone()
    return _assignment(row)


def invite(c, user, wid, body):
    group = scope(c, user, wid, manager=True, lock=True)
    if group['kind'] != 'GROUP':
        raise DomainError('FORBIDDEN', 403)
    if not c.execute("SELECT 1 FROM assignment WHERE workspace_id=%s AND id=%s AND lifecycle='ACTIVE'",
                     (wid, body.assignmentId)).fetchone():
        raise DomainError('NOT_FOUND', 404)
    target = c.execute('SELECT id FROM person WHERE login=%s', (body.login.strip(),)).fetchone()
    if not target:
        raise DomainError('ACCOUNT_NOT_FOUND', 404)
    pid = target['id']
    if c.execute('SELECT 1 FROM membership WHERE workspace_id=%s AND person_id=%s', (wid, pid)).fetchone():
        raise DomainError('ALREADY_MEMBER')
    row = c.execute(
        """INSERT INTO workspace_invitation(id,workspace_id,assignment_id,inviter_id,invitee_id)
           VALUES(%s,%s,%s,%s,%s) ON CONFLICT(workspace_id,invitee_id) DO NOTHING RETURNING id""",
        (str(uuid4()), wid, body.assignmentId, user, pid),
    ).fetchone()
    if not row:
        raise DomainError('ALREADY_INVITED')
    return row


def respond(c, user, invitation_id, accept):
    # Consume once, in the same transaction as the membership. A withdrawn invitation
    # and an invitation to a different account both look absent.
    row = c.execute(
        'DELETE FROM workspace_invitation WHERE id=%s AND invitee_id=%s RETURNING *',
        (invitation_id, user),
    ).fetchone()
    if not row:
        raise DomainError('NOT_FOUND', 404)
    if accept:
        c.execute("INSERT INTO membership VALUES(%s,%s,'MEMBER') ON CONFLICT DO NOTHING",
                  (row['workspace_id'], user))
    return {'accepted': accept, 'assignmentId': row['assignment_id']}


def dashboard(c, user):
    # Read only groups the viewer belongs to. Batch by group rather than issuing
    # separate requests per assignment. Only the active revision supplies times.
    groups = {}
    for w in c.execute(
        """SELECT w.id,w.kind,coalesce(w.display_name,w.id) AS name,m.role
           FROM membership m JOIN workspace w ON w.id=m.workspace_id
           WHERE m.person_id=%s ORDER BY w.id""", (user,),
    ):
        groups[w['id']] = {**w, 'members': [], 'pending': []}
    ids = list(groups)
    for m in c.execute(
        """SELECT m.workspace_id,m.role,p.id,p.login FROM membership m JOIN person p ON p.id=m.person_id
           WHERE m.workspace_id=ANY(%s) ORDER BY m.role='MEMBER',p.login""", (ids,),
    ):
        groups[m.pop('workspace_id')]['members'].append(m)
    managed = [wid for wid, w in groups.items() if w['role'] in MANAGER_ROLES]
    for row in c.execute(
        """SELECT i.workspace_id,i.id,p.login FROM workspace_invitation i JOIN person p ON p.id=i.invitee_id
           WHERE i.workspace_id=ANY(%s) ORDER BY i.created_at""", (managed,),
    ):
        groups[row.pop('workspace_id')]['pending'].append(row)
    inbox = c.execute(
        """SELECT i.id,i.assignment_id AS "assignmentId",a.title,coalesce(w.display_name,w.id) AS "groupName",
                  p.login AS inviter FROM workspace_invitation i
           JOIN workspace w ON w.id=i.workspace_id JOIN assignment a ON a.id=i.assignment_id
           JOIN person p ON p.id=i.inviter_id WHERE i.invitee_id=%s ORDER BY i.created_at DESC""", (user,),
    ).fetchall()
    assignments = {}
    for a in c.execute(
        """SELECT a.id,a.workspace_id,a.title,a.description,a.deadline,a.lifecycle,a.completed_by,
                  a.completed_at,a.input_version,a.current_revision_id,r.number,
                  (SELECT count(*) FROM requirement WHERE assignment_id=a.id) AS total,
                  (SELECT count(*) FROM (
                     SELECT er.requirement_id FROM evidence_requirement er JOIN evidence e ON e.id=er.evidence_id
                     WHERE er.assignment_id=a.id GROUP BY er.requirement_id
                     HAVING bool_and(e.verified_at IS NOT NULL)
                  ) checked) AS covered,
                  (SELECT count(*) FROM requirement WHERE assignment_id=a.id AND NOT confirmed) AS pending
           FROM assignment a LEFT JOIN revision r ON r.id=a.current_revision_id
           WHERE a.workspace_id=ANY(%s) ORDER BY a.created_at DESC,a.id""", (ids,),
    ):
        assignments[a['id']] = {
            **_assignment(a), 'revision': a['number'], 'requirementCount': a['total'],
            'coveredCount': a['covered'], 'unconfirmed': a['pending'], 'tasks': [],
        }
    for t in c.execute(
        """SELECT t.assignment_id,t.id,t.title,t.state,t.person_id AS "personId",t.deadline,
                  t.duration_seconds AS "durationSeconds",t.predecessors,t.blocked,t.blocked_reason AS "blockedReason",
                  s.start_at AS "startAt",s.end_at AS "endAt"
           FROM task t JOIN assignment a ON a.id=t.assignment_id
           LEFT JOIN plan_slot s ON s.revision_id=a.current_revision_id AND s.task_id=t.id AND s.person_id=t.person_id
           WHERE a.workspace_id=ANY(%s) ORDER BY s.start_at NULLS LAST,t.deadline,t.created_at,t.id""", (ids,),
    ):
        assignments[t.pop('assignment_id')]['tasks'].append(t)
    return {'groups': list(groups.values()), 'assignments': list(assignments.values()), 'invitations': inbox}


def router(actor):
    api = APIRouter(prefix='/api', tags=['workbench'])

    @api.get('/me/workbench')
    def home(user=Depends(actor)):
        with transaction() as c:
            c.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
            return dashboard(c, user)

    @api.post('/assignments', status_code=201)
    def new_assignment(body: NewAssignment, user=Depends(actor)):
        with transaction() as c:
            return create(c, user, body)

    @api.post('/workspaces/{wid}/invitations', status_code=201)
    def send(wid: str, body: Invitation, user=Depends(actor)):
        with transaction() as c:
            return invite(c, user, wid, body)

    @api.post('/me/invitations/{iid}')
    def answer(iid: str, body: Answer, user=Depends(actor)):
        with transaction() as c:
            return respond(c, user, iid, body.accept)

    @api.delete('/workspaces/{wid}/invitations/{iid}')
    def withdraw(wid: str, iid: str, user=Depends(actor)):
        with transaction() as c:
            scope(c, user, wid, manager=True, lock=True)
            if not c.execute('DELETE FROM workspace_invitation WHERE id=%s AND workspace_id=%s',
                             (iid, wid)).rowcount:
                raise DomainError('NOT_FOUND', 404)
            return {'withdrawn': True}

    return api
