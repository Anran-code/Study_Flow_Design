"""Issue #11: actual member form payload through queue, draft and confirmation."""
from datetime import datetime, timedelta
from uuid import uuid4

import pytest

from backend.app.db import transaction
from backend.app.planning import service
from backend.app.scheduling.rules import instant
from .test_collaboration_planning import ROOT, complete, confirm_draft
from .test_feedback import IMPACT, PREF, seed_plan
from .test_workbench import users


@pytest.mark.parametrize('algorithm', ['AI', 'LIGHTWEIGHT', 'CP_SAT'])
def test_member_window_survives_offline_and_is_rechecked_on_publish(users, monkeypatch, algorithm):
    leader, owner, _ = users
    monkeypatch.setenv('STUDYFLOW_AI_ENABLED', 'false')
    original = seed_plan(leader)
    boundary = original['planningBoundary']
    start = datetime.fromisoformat(boundary['startAt']) + timedelta(minutes=30)
    choice = {'kind':'PREFER', 'priority':'IMPORTANT', 'startAt':start.isoformat(),
              'endAt':(start+timedelta(hours=1)).isoformat()}
    response = owner.put(PREF, json={'expectedInputVersion':1,'preference':{'windows':[choice]}})
    assert response.is_success
    body = dict(algorithm=algorithm, planningBoundary=boundary, expectedInputVersion=2,
                expectedTaskIds=['group-a-task'], assistantEnabled=algorithm=='AI', intentText='尽早完成')
    plan = leader.post(ROOT+'/planning-runs', json=dict(body, clientRequestId=str(uuid4())))
    assert plan.status_code == 202
    output = complete(leader, service.claim())
    if algorithm == 'AI':
        model = output['diagnostics']['model']
        assert model['reasonCode'] == 'AI_DISABLED' and model['calls'] == 0
    draft = leader.get(ROOT+'/plan-proposals/'+output['proposalId']).json()
    assert instant(draft['blocks'][0]['startAt']) == start
    assert draft['diff']['preferenceSummary'] == {'participants':1, 'allMet':True}
    assert 'IMPORTANT' not in str(draft) and 'memberPreferences' not in str(output)
    assert leader.get(ROOT+'/plans').json()['currentRevisionId'] is None
    assert confirm_draft(leader, draft).is_success


def test_manual_choice_can_override_soft_windows_but_not_refusal(users):
    leader, owner, _ = users
    initial = seed_plan(leader)
    boundary = initial['planningBoundary']
    start = datetime.fromisoformat(boundary['startAt'])
    preferred = dict(kind='PREFER', priority='IMPORTANT', startAt=start.isoformat(),
                     endAt=(start + timedelta(hours=1)).isoformat())
    owner.put(PREF, json={'expectedInputVersion': 1, 'preference': {
        'allowEarlier': False, 'windows': [preferred]}}).raise_for_status()

    def manual(block, **kwargs):
        body = dict(algorithm='LIGHTWEIGHT', inputMode='MANUAL', candidateBlocks=[block],
                    clientRequestId=str(uuid4()), planningBoundary=boundary, **kwargs)
        assert leader.post(ROOT+'/planning-runs', json=body).status_code == 202
        return complete(leader, service.claim())

    earlier = initial['blocks'][0]
    later = dict(earlier, startAt=(start+timedelta(hours=1)).isoformat(),
                 endAt=(start+timedelta(hours=2)).isoformat())
    result = manual(later)
    draft = leader.get(ROOT+'/plan-proposals/'+result['proposalId']).json()
    assert instant(draft['blocks'][0]['startAt']) == start+timedelta(hours=1)
    assert draft['diff']['preferenceSummary']['unmetKinds'] == ['PREFER']
    rev = confirm_draft(leader, draft).json()['revisionId']
    denied = manual(earlier, operation='REPLAN', basePlanRevisionId=rev)
    assert not denied['proposalId']
    assert denied['outcome']['violations'][0]['code'] == 'ADVANCE_RESTRICTED'
    assert leader.get(IMPACT).json()['revisionId'] == rev


def test_local_scope_api_keeps_old_plan_on_rejection_and_replays_safely(users):
    leader, owner, _ = users
    original = seed_plan(leader)
    rev = confirm_draft(leader, original).json()['revisionId']
    boundary = original['planningBoundary']
    def enqueue(**overrides):
        body = dict(operation='REPLAN', basePlanRevisionId=rev, clientRequestId=str(uuid4()),
                    planningBoundary=boundary, algorithm='LIGHTWEIGHT',
                    expectedInputVersion=1, adjustTaskIds=['group-a-task'])
        return leader.post(ROOT+'/planning-runs',json={**body,**overrides})
    assert enqueue(adjustTaskIds=[]).status_code == 422
    assert enqueue(expectedInputVersion=None).status_code == 422
    assert enqueue(operation='GENERATE').status_code == 422
    assert enqueue(adjustTaskIds=['unknown']).json()['error']['code'] == 'TASK_LIST_CHANGED'
    key = str(uuid4())
    first = enqueue(clientRequestId=key).json()
    out = complete(leader, service.claim())
    proposal = leader.get(ROOT+'/plan-proposals/'+out['proposalId']).json()
    assert proposal['diff']['adjustTaskIds'] == ['group-a-task']
    owner.put(PREF,json={'expectedInputVersion':1,'preference':{'allowEarlier':False}}).raise_for_status()
    assert enqueue(clientRequestId=key).json()['runId'] == first['runId']
    assert enqueue().json()['error']['code'] == 'TASK_LIST_CHANGED'
    assert confirm_draft(leader, proposal).json()['error']['code'] == 'STALE_PROPOSAL'
    assert leader.get(IMPACT).json()['revisionId'] == rev
    with transaction() as c:
        for table in ['revision','reservation','outbox']:
            assert c.execute('SELECT count(*) AS n FROM '+table).fetchone()['n'] == 1
