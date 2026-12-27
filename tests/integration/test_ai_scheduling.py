"""Exercise real queue, billing guard, DB and confirmation with offline DeepSeek replies."""
import json
from datetime import timedelta

import httpx
import pytest

from backend.app.collaboration import list_tasks, update_task
from backend.app.collaboration_contracts import TaskUpdate
from backend.app.contracts import Confirm, DomainError
from backend.app.db import transaction
from backend.app.planning import service
from backend.app.planning.worker import compute
from backend.app.plans import confirm
from backend.app.scheduling.rules import instant
from .test_planning import request, start

SCOPE = ('yong', 'group-a', 'group-a-assignment')


@pytest.fixture
def provider(monkeypatch):
    monkeypatch.setenv('STUDYFLOW_AI_ENABLED', 'true')
    monkeypatch.setenv('STUDYFLOW_AI_PROVIDER', 'deepseek')
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-only')
    calls = []
    replies = []

    def respond(req):
        calls.append(json.loads(req.content))
        answer = replies.pop(0)
        if answer == 'timeout':
            raise httpx.ReadTimeout('timeout')
        return httpx.Response(200, json={'choices': [{'message': {'content': answer}}],
                                        'usage': {'prompt_tokens': 200, 'completion_tokens': 30}})

    monkeypatch.setattr(httpx, 'HTTPTransport', lambda retries: httpx.MockTransport(respond))
    return calls, replies


def current_version():
    with transaction() as c:
        return list_tasks(c, *SCOPE)['inputVersion']


def run_ai(**overrides):
    overrides.setdefault('expectedInputVersion', current_version())
    overrides.setdefault('expectedTaskIds', ['group-a-task'])
    overrides.setdefault('intentText', '尽量安排在晚上')
    _, body = start(algorithm='AI', assistantEnabled=True, **overrides)
    run = service.claim()
    candidate, diagnostics = compute(run)
    saved = service.finish(run, candidate, diagnostics=diagnostics)
    assert saved['proposalId'] and saved['outcome']['kind'] == 'FEASIBLE'
    replay = service.create(*SCOPE, body)
    assert replay['proposalId'] == saved['proposalId'] and service.claim() is None
    return service.proposals(*SCOPE, saved['proposalId']), saved['diagnostics']


def test_ai_first_plan_then_replan(database, provider):
    calls, replies = provider
    replies.extend(['{"picks":{"T1":[3,1]}}', '{"picks":{"T1":[1]}}'])
    draft, diag = run_ai()
    assert draft['aiResult'] == 'VALID_SCHEDULE' and diag['algorithm'] == 'AI'
    assert len(calls) == 1 and calls[0]['max_tokens'] == 256
    sent = json.loads(calls[0]['messages'][1]['content'])
    assert set(sent['tasks']) == {'T1'} and 'group-a' not in str(sent)
    assert instant(draft['blocks'][0]['startAt']) == instant(draft['planningBoundary']['startAt']) + timedelta(hours=2)
    with transaction() as c:
        assert c.execute('SELECT count(*) n FROM reservation').fetchone()['n'] == 0
    receipt = confirm(*SCOPE, 'confirm-ai', Confirm(proposalId=draft['proposalId'],
                      expectedBasisToken=draft['basisToken'], expectedBasePlanRevisionId=None))
    updated, diag = run_ai(operation='REPLAN', basePlanRevisionId=receipt['revisionId'])
    assert updated['diff']['movedTaskCount'] == 1 and updated['aiResult'] == 'VALID_SCHEDULE'
    assert json.loads(calls[1]['messages'][1]['content'])['tasks']['T1']['previous'] == 3
    with transaction() as c:
        rows = c.execute('SELECT start_at FROM reservation').fetchall()
        assert len(rows) == 1 and rows[0]['start_at'] == instant(draft['blocks'][0]['startAt'])
        assert c.execute('SELECT count(*) n FROM planning_ai_call').fetchone()['n'] == len(calls) == 2


def add_task(task_id, title):
    with transaction() as c:
        c.execute("""INSERT INTO task(id,title,assignment_id,person_id,duration_seconds,deadline)
                     SELECT %s,%s,assignment_id,person_id,duration_seconds,deadline
                     FROM task WHERE id='group-a-task'""", (task_id, title))


def test_ai_rejects_changed_numbering_before_queueing(database, provider):
    calls, replies = provider
    body = request(algorithm='AI', assistantEnabled=True, intentText='T1 先做，尽量排在第一小时',
                   expectedInputVersion=current_version(), expectedTaskIds=['group-a-task'])
    add_task('a-new', '新增任务')
    # A different order with the right set of IDs is also a different mapping.
    latest = current_version()
    for ids in [body.expectedTaskIds, ['group-a-task', 'a-new'], None]:
        with pytest.raises(DomainError) as exc:
            service.create(*SCOPE, body.model_copy(update={'expectedTaskIds': ids, 'expectedInputVersion': latest}))
        assert exc.value.code == 'TASK_LIST_CHANGED' and exc.value.status == 409
    assert not calls and service.claim() is None
    with transaction() as c:
        assert c.execute('SELECT count(*) n FROM planning_ai_call').fetchone()['n'] == 0
    # After reviewing the new numbering the user selects the original task as T2.
    replies.append('{"picks":{"T1":[2],"T2":[1]}}')
    draft, _ = run_ai(expectedTaskIds=['a-new', 'group-a-task'], intentText='T2 先做')
    assert min(draft['blocks'], key=lambda b: instant(b['startAt']))['taskId'] == 'group-a-task'
    assert len(calls) == 1


@pytest.mark.parametrize('reuse_name', [False, True])
def test_ai_rejects_stale_title_before_queueing(database, provider, reuse_name):
    calls, replies = provider
    ids = ['group-a-task', 'group-a-task-2']
    add_task(ids[1], '绘制图表')
    with transaction() as c:
        update_task(c, *SCOPE, ids[0], TaskUpdate(title='整理资料'))
    body = request(algorithm='AI', assistantEnabled=True, intentText='「整理资料」优先',
                   expectedTaskIds=ids, expectedInputVersion=current_version())
    with transaction() as c:
        update_task(c, *SCOPE, ids[0], TaskUpdate(title='检查资料'))
        if reuse_name:
            update_task(c, *SCOPE, ids[1], TaskUpdate(title='整理资料'))
    for version in (body.expectedInputVersion, None):
        with pytest.raises(DomainError) as exc:
            service.create(*SCOPE, body.model_copy(update={'expectedInputVersion': version}))
        assert exc.value.code == 'TASK_LIST_CHANGED' and exc.value.status == 409
    assert not calls and service.claim() is None
    replies.append('{"picks":{"T1":1,"T2":2}}')
    run_ai(expectedTaskIds=ids, intentText='「检查资料」优先')
    assert json.loads(calls[0]['messages'][1]['content'])['intent'] == 'T1优先'


def test_ai_replay_survives_task_changes(database, provider):
    first, body = start(algorithm='AI', assistantEnabled=True, intentText='T1 优先',
                       expectedInputVersion=current_version(), expectedTaskIds=['group-a-task'])
    add_task('a-new', '新增任务')
    assert service.create(*SCOPE, body)['runId'] == first['runId']


def test_numeric_title_preserves_model_request(database, provider):
    calls, replies = provider
    add_task('group-a-task-2', '1')
    replies.append('{"picks":{"T1":[1],"T2":[2]}}')
    run_ai(expectedTaskIds=['group-a-task', 'group-a-task-2'], intentText='T1 安排在 19:00')
    sent = json.loads(calls[0]['messages'][1]['content'])
    assert sent['intent'] == 'T1 安排在 19:00'
    assert 'group-a-task' not in str(sent)


def test_duplicate_title_requires_input_without_charging_or_fallback(database, provider):
    calls, replies = provider
    with transaction() as c:
        c.execute("UPDATE task SET title='整理资料' WHERE id='group-a-task'")
    add_task('group-a-task-2', '整理资料')
    ids = ['group-a-task', 'group-a-task-2']
    start(algorithm='AI', assistantEnabled=True, intentText='整理资料优先',
          expectedTaskIds=ids, expectedInputVersion=current_version())
    run = service.claim()
    result, diag = compute(run)
    saved = service.finish(run, result, diagnostics=diag)
    assert saved['proposalId'] is None and saved['outcome']['kind'] == 'NEEDS_INPUT'
    assert saved['outcome']['violations'] == [{'code': 'AMBIGUOUS_TASK_REFERENCE'}]
    assert not calls and diag['model']['calls'] == 0 and 'create_plan_proposal' not in diag['tools']
    replies.append('{"picks":{"T1":[2],"T2":[1]}}')
    draft, _ = run_ai(expectedTaskIds=ids, intentText='T2 优先')
    assert draft['aiResult'] == 'VALID_SCHEDULE' and len(calls) == 1


def test_resolve_overlap_keeps_only_available_slot_for_second_task(database, provider):
    calls, replies = provider
    add_task('group-a-task-2', '第二项')
    replies.append('{"picks":{"T1":[1,3],"T2":[1]}}')
    draft, diag = run_ai(expectedTaskIds=['group-a-task', 'group-a-task-2'])
    assert len(calls) == 1 and diag['model']['calls'] == 1
    assert diag['algorithm'] == 'AI' and diag['model']['repaired']
    assert draft['aiResult'] == 'VALID_SCHEDULE'
    start_at = instant(draft['planningBoundary']['startAt'])
    assert {b['taskId']: instant(b['startAt']) for b in draft['blocks']} == {
        'group-a-task': start_at + timedelta(hours=2), 'group-a-task-2': start_at}
    with transaction() as c:
        assert c.execute('SELECT count(*) n FROM planning_ai_call').fetchone()['n'] == 1
        assert c.execute('SELECT count(*) n FROM reservation').fetchone()['n'] == 0


@pytest.mark.parametrize('reply,reason', [
    ('timeout', 'MODEL_TIMEOUT'), ('{"picks":{"T1":0}}', 'INVALID_MODEL_OUTPUT'),
    ('{"picks":{"T1":1,"T1":2}}', 'INVALID_MODEL_OUTPUT'),
    ('{"picks":{"T1":1},"confirm":true}', 'INVALID_MODEL_OUTPUT'),
    (None, 'CONFIGURATION_MISSING'),
])
def test_ai_falls_back_once(database, provider, monkeypatch, reply, reason):
    calls, replies = provider
    if reply is None:
        monkeypatch.delenv('DEEPSEEK_API_KEY')
    replies.append(reply)
    draft, diag = run_ai()
    assert draft['aiResult'] == reason and diag['algorithm'] == 'LIGHTWEIGHT'
    assert len(calls) == (0 if reply is None else 1)
    assert instant(draft['blocks'][0]['startAt']) == instant(draft['planningBoundary']['startAt'])
