from copy import deepcopy
import pytest
from backend.app.scheduling.solver import diff, solve
from backend.app.scheduling.rules import validate_candidate, seconds
from .cases import cases,basis,task,window,at


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
@pytest.mark.parametrize('case_id',list(cases()))
def test_original_cases(case_id,algorithm):
    case=cases()[case_id]
    # Include cold import in CP-SAT's documented 30 s budget; light path gets 2 s.
    result=solve(case['basis'],algorithm,budget=30 if algorithm=='CP_SAT' else 2)
    assert result['kind']==case['expected'], (case_id,result)
    if result['kind']=='FEASIBLE':
        assert not validate_candidate(case['basis'],result['candidateBlocks'])
    else:
        assert result['proof']['type'] in ('CAPACITY_BOUND','EARLIEST_COMPLETION_BOUND','CP_SAT_EXHAUSTIVE')
        assert result['proof']['taskIds']


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
def test_unknown_is_not_zero_capacity(algorithm):
    b=basis();b['calendars']['A'].update(windows=[],coverage=[])
    assert solve(b,algorithm)['kind']=='NEEDS_INPUT'
    b['calendars']['A'].update(windows=[window(9,10)],coverage=[window(9,10)])
    assert solve(b,algorithm)['kind']=='FEASIBLE'
    b['tasks'][0]['duration_seconds']=7200
    assert solve(b,algorithm)['kind']=='NEEDS_INPUT' # unknown joins confirmed range


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
def test_second_precision(algorithm):
    b=basis();b['tasks'][0]['duration_seconds']=61
    r=solve(b,algorithm)
    x=r['candidateBlocks'][0]
    assert seconds(x['endAt'])-seconds(x['startAt'])==61


@pytest.mark.parametrize('fault',['cycle','negative','missing'])
def test_invalid_input_is_not_infeasible(fault):
    b=basis([task(),task('Y')])
    if fault=='cycle':
        b['tasks'][0]['predecessors']=['Y'];b['tasks'][1]['predecessors']=['X']
    elif fault=='negative':b['tasks'][0]['duration_seconds']=-1
    else:b['tasks'][0]['predecessors']=['absent']
    assert solve(b)['kind']=='NEEDS_INPUT'


@pytest.mark.parametrize('mutation',['missing','duplicate','person','duration','time','overlap'])
def test_independent_validator_rejects_candidate(mutation):
    b=basis([task(),task('Y')]);blocks=solve(b)['candidateBlocks']
    if mutation=='missing':blocks.pop()
    elif mutation=='duplicate':blocks.append(deepcopy(blocks[0]))
    elif mutation=='person':blocks[0]['personId']='B'
    elif mutation=='duration':blocks[0]['endAt']=at(9.5)
    elif mutation=='time':blocks[0]['endAt']='broken'
    else:blocks[1].update(startAt=blocks[0]['startAt'],endAt=blocks[0]['endAt'])
    assert validate_candidate(b,blocks)


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
def test_fixed_and_history(algorithm):
    b=basis([task(),task('Y','A',1,['X'])])
    b['tasks'][0]['state']='DONE'
    b['oldBlocks']=[dict(window(7,8),taskId='X',personId='A')]
    r=solve(b,algorithm)
    assert r['kind']=='FEASIBLE'
    x=next(x for x in r['candidateBlocks'] if x['taskId']=='X')
    assert seconds(x['startAt'])==seconds(at(7))
    assert {'code': 'MISSING_TASKS', 'taskId': 'X'} in validate_candidate(
        b, [block for block in r['candidateBlocks'] if block['taskId'] != 'X'])
    altered=deepcopy(r['candidateBlocks']);altered[0]['endAt']=at(9)
    assert validate_candidate(b,altered)


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT', 'CP_SAT'])
def test_review_time_only_moves_the_lower_bound_for_new_work(algorithm):
    b = basis([task(), task('Y', preds=['X'])])
    b['now'] = at(9.5)
    b['tasks'][0]['state'] = 'IN_PROGRESS'
    b['oldBlocks'] = [dict(window(9, 10), taskId='X', personId='A')]
    result = solve(b, algorithm)
    blocks = {block['taskId']: block for block in result['candidateBlocks']}
    assert blocks['X']['fixed'] and blocks['X']['startAt'] == at(9)
    assert seconds(blocks['Y']['startAt']) == seconds(at(10))
    assert not validate_candidate(b, result['candidateBlocks'], now=at(9.75))


@pytest.mark.parametrize('state', ['IN_PROGRESS', 'REVIEW'])
def test_unfinished_fixed_task_still_requires_history(state):
    b = basis()
    b['tasks'][0]['state'] = state
    assert solve(b)['violations'] == [{'code': 'MISSING_FIXED_BLOCK', 'taskId': 'X'}]


def test_unscheduled_done_cannot_acquire_invented_history_or_hide_invalid_input():
    b = basis([task(), task('Y', preds=['X'])])
    b['tasks'][0]['state'] = 'DONE'
    blocks = solve(b)['candidateBlocks']
    assert b['tasks'][1]['predecessors'] == ['X']
    invented = dict(window(7, 8), taskId='X', personId='A')
    assert validate_candidate(b, [invented, *blocks]) == [{'code': 'FIXED_BLOCK_CHANGED', 'taskId': 'X'}]
    b['tasks'][0]['predecessors'] = ['Y']
    assert solve(b)['violations'][0]['code'] == 'DEPENDENCY_CYCLE'


def test_keep_current_moves_only_changed_task():
    b=basis([task(),task('Y','B')])
    b['oldBlocks']=[dict(window(11,12),taskId='X',personId='A'),dict(window(10,11),taskId='Y',personId='B')]
    b['tasks'][0]['duration_seconds']=7200
    r=solve(b,preference='KEEP_CURRENT')
    y=next(x for x in r['candidateBlocks'] if x['taskId']=='Y')
    assert seconds(y['startAt'])==seconds(at(10))
    assert r['diff']['movedTaskCount']==1


def test_diff_separates_changed_added_and_removed_blocks_by_instant():
    old = dict(taskId='x', personId='li', startAt='2026-12-17T09:00:00+08:00', endAt='2026-12-17T10:00:00+08:00')
    before = [old, dict(old, taskId='y'), dict(old, taskId='z')]
    after = [dict(old, startAt='2026-12-17T01:00:00Z'),
             dict(old, taskId='y', personId='dong', startAt='2026-12-17T09:00:01+08:00'),
             dict(old, taskId='new')]
    result = diff({'oldBlocks': before}, after)
    assert result['changes'] == [
        {'taskId': 'y', 'before': before[1], 'after': after[1]},
        {'taskId': 'new', 'before': None, 'after': after[2]},
    ]
    assert result['removed'] == [before[2]]
    assert result['totalShiftSeconds'] == 1 and result['movedTaskCount'] == 1


def test_zero_search_budget_is_not_infeasible():
    r=solve(basis(),budget=0)
    assert r['kind']=='NOT_FOUND' and r['proof'] is None


def test_proofs_against_small_exhaustive_oracle():
    """Separate finite enumeration detects false infeasibility, not solver self-check."""
    from itertools import product
    import random
    rng=random.Random(24)
    for _ in range(80):
        b=basis([task('X','A',rng.choice([.5,1])),task('Y','A',rng.choice([.5,1])),task('Z','B',.5,['X'])])
        for p in ('A','B'):
            b['calendars'][p]['windows']=[window(9+i*.5,9+(i+1)*.5) for i in range(6) if rng.random()>.25]
        feasible=False
        for times in product(range(6),repeat=3):
            blocks=[dict(window(9+s*.5,9+s*.5+t['duration_seconds']/3600),taskId=t['id'],personId=t['person_id']) for t,s in zip(b['tasks'],times)]
            if not validate_candidate(b,blocks):
                feasible=True;break
        result=solve(b)
        if feasible:assert result['kind']!='INFEASIBLE',result


@pytest.mark.parametrize('algorithm',['LIGHTWEIGHT','CP_SAT'])
@pytest.mark.parametrize('state',['IN_PROGRESS','REVIEW'])
def test_remaining_effort_before_publication(algorithm,state):
    b=basis()
    b['scheduleRemaining']=True
    b['tasks'][0]['state']=state
    result=solve(b,algorithm)
    assert result['kind']=='FEASIBLE'
    assert not validate_candidate(b,result['candidateBlocks'])
    b['oldBlocks']=result['candidateBlocks']
    new=solve(b,algorithm)
    assert new['kind']=='FEASIBLE'
    original=next(x for x in result['candidateBlocks'] if x['taskId']==b['tasks'][0]['id'])
    assert dict(original,fixed=True) in new['candidateBlocks']
