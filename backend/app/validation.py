"""Database adapter for the same pure candidate rules used by planning."""
from datetime import datetime, timezone
from .scheduling.rules import validate_candidate


def validate(c, proposal, blocks, old_slots):
    tasks = c.execute('SELECT * FROM task WHERE assignment_id=%s', (proposal['assignment_id'],)).fetchall()
    people = list({t['person_id'] for t in tasks})
    calendars = {r['person_id']: r for r in c.execute('SELECT * FROM calendar WHERE person_id=ANY(%s)', (people,)).fetchall()}
    old = [{'taskId': s['task_id'], 'personId': s['person_id'], 'startAt': s['start_at'].isoformat(), 'endAt': s['end_at'].isoformat()} for s in old_slots]
    prefs = c.execute('SELECT scheduling_preferences FROM assignment WHERE id=%s',
                      (proposal['assignment_id'],)).fetchone()['scheduling_preferences']
    basis = {'memberPreferences': prefs, 'tasks': tasks, 'calendars': calendars, 'oldBlocks': old, 'scheduleRemaining': True,
             'boundary': proposal['boundary'], 'now': datetime.now(timezone.utc)}
    # Latest cross-assignment reservations are checked by plans.confirm under calendar locks.
    return sorted({v['code'] for v in validate_candidate(basis, blocks)})
