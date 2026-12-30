"""Member preferences, progress handoff and explicitly scoped changes (#11)."""
from fractions import Fraction

import pytest

from backend.app.agent.ai_scheduler import MAX_SLOTS, catalog, generate, slot_starts
from backend.app.scheduling.preferences import satisfaction
from backend.app.scheduling.rules import seconds, validate_candidate
from backend.app.scheduling.solver import prepare, solve
from .cases import at, basis, task, window


def choice(start, end, kind='PREFER', priority='IMPORTANT'):
    return dict(window(start, end), kind=kind, priority=priority)


def pref(*items, earlier=True, notice=0):
    return dict(windows=list(items), allowEarlier=earlier, noticeMinutes=notice)


def slot(tid, person, start):
    return dict(window(start, start+1), taskId=tid, personId=person)


def start_of(result, tid):
    return seconds(next(b['startAt'] for b in result['candidateBlocks'] if b['taskId'] == tid))


def test_model_catalog_includes_boundaries_but_never_sends_personal_rules():
    b = basis()
    b['memberPreferences'] = {'A': pref(choice(9.5, 10.5))}
    options, prompt = catalog(b, prepare(b)[0], '按日历安排')
    assert seconds(at(9.5)) in {seconds(v['startAt']) for v in options['T1'].values()}
    assert all(k not in prompt for k in ('IMPORTANT', 'PREFER', 'memberPreferences', 'noticeMinutes'))
    points = slot_starts([(seconds(at(9)), seconds(at(9)) + 30*86400)], 3600,
                         seconds(at(9)), seconds(at(9)) + 30*86400, seconds(at(11)),
                         [choice(9.5, 10.5)])
    assert {seconds(at(11)), seconds(at(9.5))} <= set(points) and len(points) <= MAX_SLOTS


def test_local_selection_after_simulated_model_choice(monkeypatch):
    b = basis()
    b['memberPreferences'] = {'A': pref(choice(9.5, 10.5))}
    def pick_first(run, content, **kwargs):
        return {'picks': {'T1': [1]}}, {'status': 'OK', 'calls': 1}
    monkeypatch.setattr('backend.app.agent.ai_scheduler.request_json', pick_first)
    result, meta = generate({'basis': b, 'request': {'intentText': '尽早完成'}}, prepare(b)[0])
    assert meta['reasonCode'] == 'LOCAL_PREFERENCE'
    assert start_of(result, 'X') == seconds(at(9.5))
    assert not validate_candidate(b, result['candidateBlocks'])


def test_expired_windows_and_anonymous_conflict_categories():
    b = basis()
    b['memberPreferences'] = {'A': pref(choice(7,8))}
    assert 'preferenceSummary' not in solve(b)['diff']
    b['memberPreferences']['A']['windows'].extend([choice(9,9.5), choice(9,13,'AVOID')])
    assert solve(b)['diff']['preferenceSummary'] == {
        'participants': 1, 'allMet': False, 'unmetKinds': ['AVOID', 'PREFER']}


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT', 'CP_SAT'])
def test_avoid_boundary_and_cross_group(algorithm):
    b = basis()
    b['memberPreferences'] = {'A': pref(choice(9, 9.5, 'AVOID'), choice(9.5, 10.5))}
    r = solve(b, algorithm)
    assert start_of(r, 'X') == seconds(at(9.5))
    assert r['diff']['preferenceSummary'] == dict(participants=1, allMet=True)
    b['busy'] = [dict(window(9.5, 10.5), personId='A')]
    r = solve(b, algorithm)
    assert start_of(r, 'X') >= seconds(at(10.5))
    assert not r['diff']['preferenceSummary']['allMet']
    assert not validate_candidate(b, r['candidateBlocks'])


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT', 'CP_SAT'])
def test_fairness_before_average_and_task_order(algorithm):
    b = basis([task('Y', 'B', preds=['X']), task()])
    b['memberPreferences'] = {'A': pref(choice(10, 11), choice(9, 11, priority='NORMAL')),
                              'B': pref(choice(10, 11)), 'C': pref(choice(11, 12))}
    assert satisfaction(b, [slot('X','A',10), slot('Y','B',11)]) == {'A': 1, 'B': 0}
    result = solve(b, algorithm)
    assert satisfaction(b, result['candidateBlocks']) == {'A': Fraction(1,3), 'B': 1}
    assert start_of(result, 'X') == seconds(at(9)) and start_of(result, 'Y') == seconds(at(10))
    # Same minimum of zero for both options: use the higher average.
    b['memberPreferences']['A']['windows'] = [choice(10, 11)]
    b['memberPreferences']['B']['windows'].append(choice(9, 10, priority='NORMAL'))
    result = solve(b, algorithm)
    assert start_of(result, 'X') == seconds(at(10)) and start_of(result, 'Y') == seconds(at(11))


def test_personal_rule_counted_once_and_avoid_applies_to_all_tasks():
    b = basis([task(), task('Z')])
    b['memberPreferences'] = {'A':pref(choice(9, 12), choice(10, 11, 'AVOID','NORMAL'))}
    assert satisfaction(b,[slot('X','A',9),slot('Z','A',10)]) == {'A': Fraction(2,3)}
    assert satisfaction(b,solve(b)['candidateBlocks']) == {'A': 1}


def test_minimum_can_outweigh_a_higher_average_and_the_existing_plan():
    b = basis([task(), task('Y', 'B', preds=['X'])])
    b.update(oldBlocks=[slot('X','A',10), slot('Y','B',11)], memberPreferences={
        'A': pref(choice(10,11), choice(9,11,priority='NORMAL')),
        'B': pref(choice(9,10), choice(10,11,priority='NORMAL'))})
    # B cannot start at 09:00 because A needs the first hour.
    assert satisfaction(b, b['oldBlocks']) == {'A': 1, 'B': 0}
    draft = solve(b, preference='KEEP_CURRENT')
    assert satisfaction(b, draft['candidateBlocks']) == {'A': Fraction(1,3), 'B': Fraction(1,3)}


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT','CP_SAT'])
def test_local_keeps_unrelated_and_started_work_and_follows_indirect_edges(algorithm):
    b = basis([task('Y','B',preds=['X']),task('Z','A',preds=['Y']),
               task(),task('W','B'),task('Q','A')])
    b.update(now=at(9+25/60),adjustTaskIds=['X'],scheduleRemaining=True,
             oldBlocks=[slot('X','A',9),slot('Y','B',10),slot('Z','A',11),
                        slot('W','B',12),slot('Q','A',12)])
    b['tasks'][2]['state'] = 'DONE'
    b['memberPreferences'] = {'B':pref(choice(9.5,10.5)), 'A':pref(choice(10.5,11.5))}
    r = solve(b, algorithm)
    assert start_of(r,'X') == seconds(at(9))
    assert start_of(r,'Y') == seconds(at(9.5)) and start_of(r,'Z') == seconds(at(10.5))
    assert {x['taskId'] for x in r['diff']['changes']} == {'Y','Z'}
    assert not validate_candidate(b, r['candidateBlocks'])
    for state in ('IN_PROGRESS','REVIEW'):
        b['tasks'][2]['state'] = state
        kept = solve(b, algorithm)
        assert start_of(kept,'Y') == seconds(at(10))
        assert start_of(kept,'X') == seconds(at(9))


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT','CP_SAT'])
def test_local_cannot_implicitly_move_blocker(algorithm):
    b = basis([task(deadline=11), task('W', 'A')])
    b.update(now=at(9+25/60), adjustTaskIds=['X'], oldBlocks=[slot('X','A',9),slot('W','A',10)])
    before = solve(b, algorithm)
    assert before['kind'] == 'NEEDS_INPUT' and before['reason'] == 'LOCAL_SCOPE'
    assert 'candidateBlocks' not in before
    b['adjustTaskIds'].append('W')
    after = solve(b, algorithm)
    assert after['kind'] == 'FEASIBLE' and not validate_candidate(b, after['candidateBlocks'])
    assert start_of(after,'W') >= seconds(at(10.5))


@pytest.mark.parametrize('allow,notice,hour', [(False,0,10),(True,15,9.75),(True,45,10)])
def test_soft_window_never_overrides_advance_consent_or_notice(allow,notice,hour):
    b = basis()
    b.update(now=at(9+25/60),oldBlocks=[slot('X','A',10)],adjustTaskIds=['X'],
             memberPreferences={'A':pref(choice(9.5,10.75),earlier=allow,notice=notice)})
    assert start_of(solve(b),'X') == seconds(at(hour))
    # Equal scores when the whole task no longer fits: don't move for no gain.
    if notice == 15:
        b['memberPreferences']['A']['windows'] = [choice(9.5,10.5)]
        assert start_of(solve(b),'X') == seconds(at(10))


def test_local_never_grants_fixed_status_to_out_of_scope_overdue_todo():
    b = basis([task(), task('Y', 'B')])
    b.update(now=at(10),adjustTaskIds=['Y'],oldBlocks=[slot('X','A',9),slot('Y','B',11)])
    assert solve(b)['reason'] == 'LOCAL_SCOPE'
    b['tasks'][0]['state'] = 'IN_PROGRESS'
    assert solve(b)['violations'][0]['code'] == 'HANDOFF_UNKNOWN'
