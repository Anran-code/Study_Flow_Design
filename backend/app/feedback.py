"""Member-owned scheduling inputs and a read-only impact view. Never publish here."""
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends
from psycopg.types.json import Jsonb
from pydantic import Field, AwareDatetime

from .contracts import DTO, DomainError, Interval
from .db import transaction
from .scheduling.rules import handoff_problem
from .security import scope


class Choice(Interval):
    kind: Literal['PREFER', 'AVOID']
    priority: Literal['NORMAL', 'IMPORTANT'] = 'NORMAL'


class Preference(DTO):
    windows: list[Choice] = Field(default_factory=list, max_length=32)
    allowEarlier: bool = Field(default=False, strict=True)
    noticeMinutes: int = Field(default=0, ge=0, le=10080, strict=True)


class PreferenceUpdate(DTO):
    expectedInputVersion: int = Field(ge=0, strict=True)
    preference: Preference | None


class Progress(DTO):
    expectedInputVersion: int = Field(ge=0, strict=True)
    remainingMinutes: int = Field(gt=0, le=10080, strict=True)
    expectedHandoffAt: AwareDatetime | None


def preferences_for(c, assignment):
    """The compact schema uses a restricted assignment projection in scope()."""
    if 'scheduling_preferences' in assignment:
        return assignment['scheduling_preferences']
    # Pre-upgrade queued runs have no preference column yet.
    if not c.execute("SELECT 1 FROM schema_migration WHERE name='010_feedback.sql'").fetchone():
        return {}
    return c.execute('SELECT scheduling_preferences FROM assignment WHERE id=%s',
                     (assignment['id'],)).fetchone()['scheduling_preferences']


def check_version(assignment, expected):
    if assignment['input_version'] != expected:
        raise DomainError('STALE_INPUT', 409, {'inputVersion': assignment['input_version']})


def impact(c, assignment):
    """Compute on state/report writes and on reads so passage of time is visible too."""
    rows = c.execute("""
        SELECT t.id,t.state,t.state_changed_at,t.previous_state,t.predecessors,t.progress_report,
               s.end_at
        FROM task t LEFT JOIN plan_slot s ON s.task_id=t.id AND s.revision_id=%s
        WHERE t.assignment_id=%s ORDER BY t.id
    """, (assignment['current_revision_id'], assignment['id'])).fetchall()
    now = datetime.now(timezone.utc)
    children = {}
    for row in rows:
        for pred in row['predecessors']:
            children.setdefault(pred, []).append(row['id'])
    changes = []
    for task in rows:
        end, at = task['end_at'], task['state_changed_at']
        code = handoff_problem(task, end, now)
        if not code and end and task['state'] == 'DONE' and at:
            code = 'EARLY_ACCEPTED' if at < end else ('LATE_ACCEPTED' if at > end else 'ACCEPTED')
        if not code and task['state'] == 'DONE' and at:
            code = 'ACCEPTED'
        if not code and task['state'] == 'REVIEW':
            code = 'AWAITING_REVIEW'
        if not code and task['progress_report']:
            code = 'PROGRESS_REPORTED'
        if not code and task['state'] == 'IN_PROGRESS' and at:
            code = 'IN_PROGRESS'
        if not code:
            continue
        seen, todo = set(), [task['id']]
        while todo:
            for tid in children.get(todo.pop(), ()):
                if tid not in seen:
                    seen.add(tid)
                    todo.append(tid)
        changes.append({'taskId': task['id'], 'reason': code, 'plannedEndAt': end,
                        'stateChangedAt': at, 'progress': task['progress_report'],
                        'affectedTaskIds': sorted(seen)})
    return {'inputVersion': assignment['input_version'], 'revisionId': assignment['current_revision_id'],
            'preferenceCount': len(preferences_for(c, assignment)), 'impacts': changes}


def router(actor):
    api = APIRouter(prefix='/api/workspaces/{wid}/assignments/{aid}')

    @api.get('/my-preference')
    def read(wid: str, aid: str, user=Depends(actor)):
        with transaction() as c:
            a = scope(c, user, wid, aid, lock=True, lifecycle=True)
            return {'inputVersion': a['input_version'], 'preference': preferences_for(c, a).get(user)}

    @api.put('/my-preference')
    def update(wid: str, aid: str, body: PreferenceUpdate, user=Depends(actor)):
        with transaction() as c:
            a = scope(c, user, wid, aid, lock=True)
            check_version(a, body.expectedInputVersion)
            prefs = preferences_for(c, a)
            value = body.preference.model_dump(mode='json') if body.preference else None
            if prefs.get(user) != value:
                if value is None:
                    prefs.pop(user)
                else:
                    prefs[user] = value
                c.execute("""UPDATE assignment SET scheduling_preferences=%s,
                             input_version=input_version+1 WHERE id=%s""", (Jsonb(prefs), aid))
                a['input_version'] += 1
            return {'inputVersion': a['input_version'], 'preference': value}

    @api.get('/progress-impact')
    def summary(wid: str, aid: str, user=Depends(actor)):
        with transaction() as c:
            a = scope(c, user, wid, aid, lock=True, lifecycle=True)
            return impact(c, a)

    @api.put('/tasks/{tid}/progress')
    def report(wid: str, aid: str, tid: str, body: Progress, user=Depends(actor)):
        with transaction() as c:
            a = scope(c, user, wid, aid, lock=True)
            task = c.execute('SELECT * FROM task WHERE id=%s AND assignment_id=%s', (tid, aid)).fetchone()
            if not task:
                raise DomainError('NOT_FOUND', 404)
            if user != task['person_id']:
                raise DomainError('FORBIDDEN', 403)
            check_version(a, body.expectedInputVersion)
            if task['state'] != 'IN_PROGRESS':
                raise DomainError('NOT_IN_PROGRESS')
            now = datetime.now(timezone.utc)
            if body.expectedHandoffAt and body.expectedHandoffAt < now + timedelta(minutes=body.remainingMinutes):
                raise DomainError('HANDOFF_TOO_EARLY', 422)
            value = body.model_dump(mode='json', exclude={'expectedInputVersion'})
            value['reportedAt'] = now.isoformat()
            c.execute('UPDATE task SET progress_report=%s,updated_at=now() WHERE id=%s', (Jsonb(value), tid))
            c.execute('UPDATE assignment SET input_version=input_version+1 WHERE id=%s', (aid,))
            a['input_version'] += 1
            return impact(c, a)

    return api
