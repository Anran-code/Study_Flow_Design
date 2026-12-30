"""Shared pure rules for proposals and confirmation; clock is injectable."""
from datetime import datetime, timedelta, timezone
from math import ceil
from ..contracts import interval, contains, merge


def instant(value):
    value = datetime.fromisoformat(value.replace('Z', '+00:00')) if isinstance(value, str) else value
    if value.tzinfo is None:
        raise ValueError('Timezone required')
    return value


def seconds(value):
    return ceil(instant(value).timestamp())


def stamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat()


def spans(items):
    return merge([(instant(x['startAt']), instant(x['endAt'])) for x in items])


def subtract(windows, busy):
    result = list(windows)
    for a, b in busy:
        result = [(u, v) for x, y in result for u, v in
                  ([(x, y)] if b <= x or a >= y else [(x, min(a, y)), (max(b, x), y)]) if u < v]
    return result


def topology(tasks):
    by_id = {t['id']: t for t in tasks}
    errors = []
    if len(by_id) != len(tasks):
        errors.append({'code': 'DUPLICATE_TASK'})
    for t in tasks:
        if not isinstance(t['duration_seconds'], int) or t['duration_seconds'] <= 0:
            errors.append({'code': 'INVALID_DURATION', 'taskId': t['id']})
        for p in t['predecessors']:
            if p not in by_id:
                errors.append({'code': 'INVALID_DEPENDENCY', 'taskId': t['id'], 'predecessorId': p})
    order = []
    pending = set(by_id)
    while pending:
        ready = sorted(t for t in pending if not (set(by_id[t]['predecessors']) & pending))
        if not ready:
            errors.append({'code': 'DEPENDENCY_CYCLE', 'taskIds': sorted(pending)})
            break
        order.extend(ready)
        pending.difference_update(ready)
    return order, errors


def needs_block(task, old):
    """A task completed before it was ever scheduled has no slot to preserve."""
    return task['state'] != 'DONE' or task['id'] in old


def fixed_task_ids(basis):
    # Live snapshots can schedule remaining effort when work began before publication.
    historical = {b['taskId'] for b in basis.get('oldBlocks', [])}
    return set(basis.get('keepTaskIds', [])) | {
        t['id'] for t in basis['tasks'] if t['state'] in ('DONE', 'IN_PROGRESS', 'REVIEW')
        and (t['state']=='DONE' or t['id'] in historical or not basis.get('scheduleRemaining'))
    }


def handoff_problem(task, planned_end, now):
    """An elapsed slot is not evidence that its owner finished work."""
    if task['state'] not in ('IN_PROGRESS', 'REVIEW'):
        return None
    report = task.get('progress_report')
    if task.get('previous_state') in ('DONE', 'REVIEW') and task['state'] == 'IN_PROGRESS' and not report:
        return 'REWORK_CHECK'
    if report:
        eta = report.get('expectedHandoffAt')
        if not eta:
            return 'HANDOFF_UNKNOWN'
        if not planned_end:
            return 'HANDOFF_UNSCHEDULED'
        if instant(eta) <= now or instant(eta) > planned_end:
            return 'HANDOFF_DELAYED'
    if planned_end and planned_end <= now:
        return 'REVIEW_OVERDUE' if task['state'] == 'REVIEW' else 'HANDOFF_UNKNOWN'
    return None


def earliest_change(basis, task, old, now):
    """Explicit advance restrictions apply only to the same owner's previous slot."""
    pref = basis.get('memberPreferences', {}).get(task['person_id'])
    if pref is None or not old or old['personId'] != task['person_id']:
        return now
    start = instant(old['startAt'])
    return min(start, now + timedelta(minutes=pref['noticeMinutes'])) if pref['allowEarlier'] else start


def validate_candidate(basis, blocks, *, now=None, busy=None):
    """Return located violations, never an infeasibility claim."""
    now = instant(now or basis['now'])
    tasks = {t['id']: t for t in basis['tasks']}
    old = {b['taskId']: b for b in basis.get('oldBlocks', [])}
    fixed_ids = fixed_task_ids(basis)
    lower, upper = interval(basis['boundary'])
    calendars = basis['calendars']
    violations, parsed = [], {}
    def fail(code, tid=None):
        row = {'code': code}
        if tid is not None:
            row['taskId'] = tid
        if row not in violations:
            violations.append(row)
    for block in blocks:
        tid = block.get('taskId')
        if tid not in tasks or tid in parsed:
            fail('UNKNOWN_OR_DUPLICATE_TASK', tid)
            continue
        try:
            a, z = interval(block)
            if a.tzinfo is None or z.tzinfo is None or z <= a or a.microsecond or z.microsecond:
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            fail('INVALID_TIME', tid)
            continue
        task = tasks[tid]
        parsed[tid] = (block['personId'], a, z)
        if block['personId'] != task['person_id']:
            fail('WRONG_ASSIGNEE', tid)
        fixed = tid in fixed_ids or block.get('fixed', False)
        previous = old.get(tid)
        if fixed and (not previous or (block['personId'], a, z) != (previous['personId'], *interval(previous))):
            fail('FIXED_BLOCK_CHANGED', tid)
        if task['state'] == 'DONE':
            continue
        issue = handoff_problem(task, instant(previous['endAt']) if previous else None, now)
        if issue:
            fail(issue, tid)
        if not fixed and a >= now and a < earliest_change(basis, task, previous, now):
            fail('ADVANCE_RESTRICTED', tid)
        if not fixed and a < max(now, lower):
            fail('PAST_OR_OUTSIDE_BOUNDARY', tid)
        if z > min(upper, instant(task['deadline'])) or (z-a).total_seconds() != task['duration_seconds']:
            fail('DURATION_OR_DEADLINE', tid)
        check_start = max(a, now) if fixed else a
        cal = calendars.get(task['person_id'])
        if z > check_start:
            if not cal or not contains(spans(cal['windows']), check_start, z):
                fail('OUTSIDE_AVAILABILITY', tid)
            if not cal or not contains(spans(cal['coverage']), check_start, z):
                fail('UNKNOWN_AVAILABILITY', tid)
            for x in (busy if busy is not None else basis.get('busy', [])):
                if x['personId'] == task['person_id']:
                    u, v = interval(x)
                    if check_start < v and u < z:
                        fail('SCHEDULE_CONFLICT', tid)
    for tid in tasks.keys() - parsed.keys():
        if needs_block(tasks[tid], old):
            fail('MISSING_TASKS', tid)
    active = [(tid, p, a, z) for tid, (p, a, z) in parsed.items() if tasks[tid]['state'] != 'DONE']
    for i, (tid, p, a, z) in enumerate(active):
        for other, q, u, v in active[i+1:]:
            if p == q and a < v and u < z:
                fail('CANDIDATE_OVERLAP', tid)
                fail('CANDIDATE_OVERLAP', other)
        for pred in tasks[tid]['predecessors']:
            if pred not in tasks:
                fail('INVALID_DEPENDENCY', tid)
            elif tasks[pred]['state'] != 'DONE' and (pred not in parsed or parsed[pred][2] > a):
                fail('DEPENDENCY_ORDER', tid)
    return violations
