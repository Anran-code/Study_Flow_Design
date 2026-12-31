import pytest

from backend.app.scheduling.rules import seconds, validate_candidate
from backend.app.scheduling.solver import solve
from .cases import at, window, basis, task


def previous():
    b = basis([task(), task('Y', 'B', 1, ['X'])])
    b['tasks'][0]['state'] = 'IN_PROGRESS'
    b['oldBlocks'] = [dict(window(9,10), taskId='X',personId='A'),
                      dict(window(10,11), taskId='Y',personId='B')]
    b['now'] = at(9+25/60)
    return b


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
@pytest.mark.parametrize('state,code',[('IN_PROGRESS','HANDOFF_UNKNOWN'),('REVIEW','REVIEW_OVERDUE')])
def test_time_crosses_handoff_between_draft_and_confirmation(algorithm,state,code):
    b = previous()
    b['tasks'][0]['state'] = state
    before = solve(b, algorithm)
    assert before['kind'] == 'FEASIBLE'
    assert {'code':code, 'taskId':'X'} in validate_candidate(b,before['candidateBlocks'],now=at(10))
    b['now'] = at(10+10/60)
    held = solve(b, algorithm)
    assert held['kind'] == 'NEEDS_INPUT' and held['violations'][0]['code'] == code
    b['tasks'][0]['state'] = 'DONE'
    assert solve(b,algorithm)['kind'] == 'FEASIBLE'


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
@pytest.mark.parametrize('allow,minutes,start',[(False,0,10),(True,15,9+45/60),(True,90,10)])
def test_advance_rule_is_independent_of_solver(algorithm, allow, minutes, start):
    b = previous()
    b['tasks'][0]['state'] = 'DONE'
    b['memberPreferences'] = {'B':dict(allowEarlier=allow,noticeMinutes=minutes)}
    result = solve(b,algorithm)
    blocks = result['candidateBlocks']
    y = next(t for t in blocks if t['taskId']=='Y')
    assert seconds(y['startAt']) == seconds(at(start))
    assert not validate_candidate(b,blocks, now=at(9.5))
    if minutes == 15:
        assert {'code':'ADVANCE_RESTRICTED','taskId':'Y'} in validate_candidate(b,blocks,now=at(9.6))
    y.update(window(9.5,10.5))
    assert {'code':'ADVANCE_RESTRICTED','taskId':'Y'} in validate_candidate(b,blocks)
