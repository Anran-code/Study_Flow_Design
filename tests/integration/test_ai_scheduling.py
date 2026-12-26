"""Exercise real queue, billing guard, DB and confirmation with offline DeepSeek replies."""
import json
from datetime import timedelta

import httpx
import pytest

from backend.app.contracts import Confirm
from backend.app.db import transaction
from backend.app.planning import service
from backend.app.planning.worker import compute
from backend.app.plans import confirm
from backend.app.scheduling.rules import instant
from .test_planning import start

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


def run_ai(**overrides):
    _, body = start(algorithm='AI', assistantEnabled=True, intentText='尽量安排在晚上', **overrides)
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


def test_resolve_overlap_keeps_only_available_slot_for_second_task(database, provider):
    calls, replies = provider
    with transaction() as c:
        c.execute("""INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline)
                     SELECT 'group-a-task-2',assignment_id,person_id,duration_seconds,deadline
                     FROM task WHERE id='group-a-task'""")
    replies.append('{"picks":{"T1":[1,3],"T2":[1]}}')
    draft, diag = run_ai()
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
