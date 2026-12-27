import json
from datetime import timedelta

import pytest
from pydantic import ValidationError

from backend.app.agent import ai_scheduler as ai
from backend.app.planning.contracts import PlanningRequest
from backend.app.scheduling.rules import instant, validate_candidate
from backend.app.scheduling.solver import prepare
from tests.solver.cases import at, basis, task, window


def run_model(monkeypatch, b, picks, intent='下午优先'):
    sent = []

    def model(run, content, **kwargs):
        sent.append(json.loads(content))
        return {'picks': picks}, {'status': 'OK', 'calls': 1}

    monkeypatch.setattr(ai, 'request_json', model)
    data, error = prepare(b)
    assert not error
    result, meta = ai.generate({'basis': b, 'request': {'intentText': intent}}, data)
    return result, meta, sent


def test_catalog_and_selection(monkeypatch):
    b = basis([task('secret-1', 'A'), task('secret-2', 'B', preds=['secret-1'])])
    b['tasks'][0]['title'] = '资料收集'
    b['requirements'] = [{'text': 'confidential'}]
    b['busy'] = [dict(window(9, 10), personId='A')]
    result, meta, sent = run_model(monkeypatch, b, {'T1': [2], 'T2': [3]}, 'A 的资料收集稍晚一点')
    assert sent[0]['intent'] == 'P1 的T1稍晚一点'
    assert 'secret' not in str(sent) and 'confidential' not in str(sent) and 'calendars' not in str(sent)
    assert sent[0]['tasks']['T2']['after'] == ['T1']
    assert sent[0]['times']['1'].endswith('周一 上午 10:00:00')
    assert sent[0]['tasks']['T1']['starts'] == [1, 2]
    assert sent[0]['tasks']['T2']['starts'] == [2, 3]
    assert meta['reasonCode'] == 'VALID_SCHEDULE'
    assert [instant(x['startAt']) for x in result['candidateBlocks']] == [instant(at(11)), instant(at(12))]
    assert not validate_candidate(b, result['candidateBlocks'])


@pytest.mark.parametrize('title', ['1', 'T1', 'P1', '19', '00', '19:00', '周三', '晚上', '在 20：00', '明天七点'])
def test_title_cannot_rewrite_identifiers_or_time(monkeypatch, title):
    b = basis([task('X'), dict(task('Y', 'B'), title=title)])
    text = 'P1 的 T1 周三晚上 19:00 开始，T2 在 20：00 开始，明天七点再检查'
    _, _, sent = run_model(monkeypatch, b, {'T1': 1, 'T2': 2}, text)
    assert sent[0]['intent'] == text


def test_explicit_reference_and_longest_title_are_replaced_once(monkeypatch):
    b = basis([dict(task('X'), title='整理'), dict(task('Y', 'B'), title='整理资料'),
               dict(task('Z'), title='1')])
    _, _, sent = run_model(monkeypatch, b, {'T1': 1, 'T2': 1, 'T3': 2}, '整理资料优先，接着做「1」，T1 在 11:00')
    assert sent[0]['intent'] == 'T2优先，接着做T3，T1 在 11:00'


def test_title_inside_prose_requires_explicit_reference(monkeypatch):
    b = basis([dict(task('X'), title='整理'), dict(task('Y', 'B'), title='安排')])
    text = 'T1 安排在 19:00，白天整理书桌，之后做「安排」'
    _, _, sent = run_model(monkeypatch, b, {'T1': 1, 'T2': 2}, text)
    assert sent[0]['intent'] == 'T1 安排在 19:00，白天整理书桌，之后做T2'


def test_duplicate_title_in_ordinary_prose_does_not_block_explicit_id(monkeypatch):
    b = basis([dict(task('X'), title='报告'), dict(task('Y', 'B'), title='报告')])
    text = 'T1 优先，周三要听学术报告，所以留空'
    result, _, sent = run_model(monkeypatch, b, {'T1': 1, 'T2': 2}, text)
    assert result['kind'] == 'FEASIBLE' and sent[0]['intent'] == text
    for ref in ('报告优先', '报告放下午', '「报告」排在下午'):
        result, _, sent = run_model(monkeypatch, b, {}, ref)
        assert not sent and result['kind'] == 'NEEDS_INPUT'


def test_fixed_task_with_same_title_is_still_ambiguous(monkeypatch):
    b = basis([dict(task('X'), title='整理资料'), dict(task('Y', 'B'), title='整理资料')])
    b['oldBlocks'] = [dict(window(9, 10), taskId='X', personId='A')]
    b['keepTaskIds'] = ['X']
    result, _, sent = run_model(monkeypatch, b, {'T2': 2}, '「整理资料」稍晚')
    assert not sent and result['kind'] == 'NEEDS_INPUT'


@pytest.mark.parametrize('picks', [{}, {'T1': -1}, {'T1': 0}, {'T1': True}, {'T1': 99},
                                   {'T1': '1'}, {'T1': 1, 'T2': 2}, {'T1': {'startAt': at(10)}},
                                   {'T1': []}, {'T1': [1, 1]}, {'T1': [1, 2, 3, 4]},
                                   {'T1': [1, False]}, {'T1': [1, {}]}, {'T1': [1, 99]}])
def test_invalid_slot_selection(monkeypatch, picks):
    result, meta, _ = run_model(monkeypatch, basis(), picks)
    assert result is None and meta['reasonCode'] == 'INVALID_MODEL_OUTPUT'


@pytest.mark.parametrize('tasks,picks', [
    ([task('X'), task('Y')], {'T1': 1, 'T2': 1}),
    ([task('X'), task('Y', 'B', preds=['X'])], {'T1': 3, 'T2': 2}),
])
def test_global_conflicts_rejected(monkeypatch, tasks, picks):
    result, meta, _ = run_model(monkeypatch, basis(tasks), picks)
    assert result is None and meta['reasonCode'] == 'AI_SLOT_CONFLICT'


def test_id_must_be_available_for_that_task(monkeypatch):
    b = basis([task('X'), task('Y', 'B', preds=['X'])])
    result, meta, _ = run_model(monkeypatch, b, {'T1': [1], 'T2': [2, 1]})
    assert result is None and meta['reasonCode'] == 'INVALID_MODEL_OUTPUT'


@pytest.mark.parametrize('picks,repair', [
    ({'T1': [3], 'T2': [6], 'T3': [12]}, False),
    ({'T1': [3, 6], 'T2': [3, 6], 'T3': [6, 12]}, True),
])
def test_evenings_except_wednesday(monkeypatch, picks, repair):
    b = basis([task('X'), task('Y', 'B', preds=['X']), task('Z', 'C', preds=['Y'])])
    windows = []
    for day in range(4):
        for hour in (9, 14, 19):
            start = instant(at(hour)) + timedelta(days=day)
            windows.append({'startAt': start.isoformat(), 'endAt': (start + timedelta(hours=1)).isoformat()})
    b['boundary']['endAt'] = windows[-1]['endAt']
    for t in b['tasks']:
        t['deadline'] = b['boundary']['endAt']
        b['calendars'][t['person_id']] = {'windows': windows, 'coverage': [b['boundary']]}
    result, meta, sent = run_model(monkeypatch, b, picks, '白天的空档我想留给复习，请只安排晚间工作。周三有组会，整天不要排任务。')
    assert len(sent) == meta['calls'] == 1
    assert sent[0]['times']['3'].endswith('周一 晚上 19:00:00')
    assert sent[0]['times']['6'].endswith('周二 晚上 19:00:00')
    assert sent[0]['times']['12'].endswith('周四 晚上 19:00:00')
    assert all(3 in row['starts'] for row in sent[0]['tasks'].values())
    assert meta.get('repaired', False) is repair
    assert meta.get('conflicts', []) == (['DEPENDENCY_ORDER'] if repair else [])
    assert meta['reasonCode'] == 'VALID_SCHEDULE'
    blocks = result['candidateBlocks']
    assert [instant(x['startAt']) for x in blocks] == [instant(at(19)) + timedelta(days=d) for d in (0, 1, 3)]
    assert not validate_candidate(b, blocks)


def test_repair_preserves_fixed_and_never_invents_an_alternative(monkeypatch):
    b = basis([task('X'), task('Y'), task('Z')])
    b['oldBlocks'] = [dict(window(9, 10), taskId='X', personId='A')]
    b['keepTaskIds'] = ['X']
    result, meta, sent = run_model(monkeypatch, b, {'T2': [1], 'T3': [1, 3]})
    assert len(sent) == 1 and meta['repaired'] and meta['conflicts'] == ['CANDIDATE_OVERLAP']
    fixed, first, second = result['candidateBlocks']
    assert fixed == dict(b['oldBlocks'][0], fixed=True)
    assert (instant(first['startAt']), instant(second['startAt'])) == (instant(at(10)), instant(at(12)))


def test_unsatisfiable_choices_cannot_escape_to_any_available_time(monkeypatch):
    b = basis([task('X'), task('Y'), task('Z')])
    result, meta, sent = run_model(monkeypatch, b, {'T1': [1, 3], 'T2': [1, 3], 'T3': [1, 3]})
    assert len(sent) == 1 and result is None and meta['reasonCode'] == 'AI_SLOT_CONFLICT'


def test_repair_keeps_unrelated_preferences(monkeypatch):
    b = basis([task('X'), task('Y'), task('Z', 'B')])
    result, meta, _ = run_model(monkeypatch, b, {'T1': [1, 3], 'T2': [1], 'T3': [4, 1]})
    assert meta['repaired']
    assert [instant(x['startAt']) for x in result['candidateBlocks']] == [
        instant(at(11)), instant(at(9)), instant(at(12))]


def test_repair_deadline_stops_search_without_second_call(monkeypatch):
    monkeypatch.setattr(ai, 'REPAIR_SECONDS', 0)
    result, meta, sent = run_model(monkeypatch, basis([task('X'), task('Y')]), {'T1': [1, 2], 'T2': [1]})
    assert len(sent) == 1 and result is None and meta['reasonCode'] == 'AI_SLOT_CONFLICT'


def test_fixed_and_review_buffer(monkeypatch):
    b = basis([task('X'), task('Y')])
    b['now'] = at(9)
    b['oldBlocks'] = [dict(window(10, 11), taskId='X', personId='A')]
    b['keepTaskIds'] = ['X']
    result, _, sent = run_model(monkeypatch, b, {'T2': 1})
    assert set(sent[0]['tasks']) == {'T2'}
    fixed, free = result['candidateBlocks']
    assert fixed == dict(b['oldBlocks'][0], fixed=True)
    assert instant(free['startAt']) == instant(at(11))
    single = basis()
    single['now'] = at(9)
    result, _, _ = run_model(monkeypatch, single, {'T1': 1})
    assert instant(result['candidateBlocks'][0]['startAt']) == instant(at(9)) + timedelta(minutes=5)


def test_out_of_scope_skips_model(monkeypatch):
    for b, reason in [(basis([task(str(i)) for i in range(13)]), 'AI_TASK_LIMIT'),
                      (basis([task(hours=5)]), 'NO_CANDIDATES')]:
        result, meta, sent = run_model(monkeypatch, b, {})
        assert not sent and not result and meta['reasonCode'] == reason


def test_sampling_preserves_old_and_horizon():
    starts = ai.slot_starts([(0, 30 * 86400)], 3600, 120, 30 * 86400, 9876)
    assert 9876 in starts and starts[0] == 120 and starts[-1] == 30 * 86400 - 3600
    assert len(starts) <= ai.MAX_SLOTS


@pytest.mark.parametrize('invalid', [{'inputMode': 'MANUAL'}, {'assistantEnabled': False},
                                     {'intentText': '  '}, {'preference': 'KEEP_CURRENT'}])
def test_mode_requires_explicit_intent(invalid):
    req = dict(algorithm='AI', assistantEnabled=True, intentText='晚一点',
               planningBoundary=window(), clientRequestId='1')
    with pytest.raises(ValidationError):
        PlanningRequest(**(req | invalid))
