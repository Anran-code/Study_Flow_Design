"""Run with python -m scripts.replay_handoffs. No database or external model required."""
from datetime import datetime, timedelta, timezone
import json

from backend.app.scheduling.solver import solve
from tests.solver.cases import at, basis, task, window


def replay():
    scenarios = [
        ('DONE', 25, 'KEEP_CURRENT', 13),
        ('DONE', 25, 'EARLY_FINISH', 13),
        ('REVIEW', 25, 'EARLY_FINISH', 13),
        ('IN_PROGRESS', 70, 'KEEP_CURRENT', 13),
        ('DONE', 100, 'KEEP_CURRENT', 13),
        ('DONE', 100, 'KEEP_CURRENT', 11.5),
    ]
    for state, minutes, mode, deadline in scenarios:
        data = basis([task(), task('Y', 'B', 1, ['X'], deadline)])
        data.update(now=at(9 + minutes / 60), scheduleRemaining=True,
                    oldBlocks=[dict(window(9, 10), taskId='X', personId='A'),
                               dict(window(10, 11), taskId='Y', personId='B')])
        data['tasks'][0]['state'] = state
        result = solve(data, preference=mode)
        y = next((b for b in result.get('candidateBlocks', []) if b['taskId'] == 'Y'), None)
        yield dict(state=state, now=data['now'], preference=mode, deadline=at(deadline),
                   kind=result['kind'], startY=datetime.fromisoformat(y['startAt']).astimezone(
                       timezone(timedelta(hours=8))).isoformat() if y else None,
                   violations=result.get('violations', []), proof=result.get('proof'))


if __name__ == '__main__':
    print(json.dumps(list(replay()), ensure_ascii=False, indent=2))
