"""Deterministic confirmation guard, no search/model I/O. Shared extension point for Li.

Task projection must be updated under the assignment lock with input_version.
Each task uses one continuous interval; DONE/fixed tasks preserve the old snapshot.
"""
from datetime import datetime,timezone
from .contracts import interval,contains

def validate(c,proposal,blocks,old_slots):
    tasks={t['id']:t for t in c.execute('SELECT * FROM task WHERE assignment_id=%s',(proposal['assignment_id'],)).fetchall()}
    old={s['task_id']:s for s in old_slots}
    violations=[];by_task={};parsed=[]
    now=datetime.now(timezone.utc)
    lower,upper=interval(proposal['boundary'])
    calendars={r['person_id']:r for r in c.execute('SELECT * FROM calendar WHERE person_id=ANY(%s)',(list({t['person_id'] for t in tasks.values()}),)).fetchall()}
    for b in blocks:
        tid=b.get('taskId');t=tasks.get(tid)
        if not t or tid in by_task:violations.append('UNKNOWN_OR_DUPLICATE_TASK');continue
        by_task[tid]=b
        try:a,z=interval(b)
        except (ValueError,KeyError,TypeError):violations.append('INVALID_TIME');continue
        if a.tzinfo is None or z.tzinfo is None or z<=a:violations.append('INVALID_TIME');continue
        person=b.get('personId')
        if person!=t['person_id']:violations.append('WRONG_ASSIGNEE');continue
        previous=old.get(tid)
        fixed=t['state'] in ('DONE','IN_PROGRESS','REVIEW') or b.get('fixed',False)
        if fixed:
            if not previous or (person,a,z)!=(previous['person_id'],previous['start_at'],previous['end_at']):violations.append('FIXED_BLOCK_CHANGED')
        if t['state']=='DONE':continue
        if not fixed and a<max(now,lower):violations.append('PAST_OR_OUTSIDE_BOUNDARY')
        if z>min(upper,t['deadline']) or (z-a).total_seconds()!=t['duration_seconds']:violations.append('DURATION_OR_DEADLINE')
        cal=calendars.get(person)
        check_start=max(a,now) if fixed else a
        if z>check_start and (not cal or not contains(list(map(interval,cal['windows'])),check_start,z)):violations.append('OUTSIDE_AVAILABILITY')
        parsed.append((tid,person,a,z))
    if set(by_task)!=set(tasks):violations.append('MISSING_TASKS')
    for i,(tid,p,a,z) in enumerate(parsed):
        for _,p2,a2,z2 in parsed[i+1:]:
            if p==p2 and a<z2 and a2<z:violations.append('CANDIDATE_OVERLAP')
        for predecessor in tasks[tid]['predecessors']:
            t=tasks.get(predecessor)
            if not t:violations.append('INVALID_DEPENDENCY')
            elif t['state']!='DONE':
                block=by_task.get(predecessor)
                if not block or interval(block)[1]>a:violations.append('DEPENDENCY_ORDER')
    return sorted(set(violations))
