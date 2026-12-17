"""Exercise the shared input version through collaboration and planning HTTP routes."""
from datetime import datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app.db import transaction
from backend.app.main import app
from backend.app.planning import service
from backend.app.planning.worker import compute


ROOT = '/api/workspaces/group-a/assignments/group-a-assignment'


@pytest.fixture
def manager(database):
    with TestClient(app) as client:
        # Use the same session and CSRF token across all modules.
        login = client.post('/api/auth/login', json={'login': 'yong', 'password': 'Only-for-isolated-tests-2026'})
        client.headers['X-CSRF-Token'] = login.json()['csrfToken']
        yield client


def queue(client):
    boundary = client.get(ROOT + '/plan-proposals/group-a-proposal').json()['planningBoundary']
    response = client.post(ROOT + '/planning-runs', json={
        'clientRequestId': str(uuid4()), 'algorithm': 'LIGHTWEIGHT', 'planningBoundary': boundary,
    })
    assert response.status_code == 202
    run = service.claim()
    assert run['id'] == response.json()['runId']
    return run


def complete(client, run):
    outcome, diagnostics = compute(run)
    service.finish(run, outcome, diagnostics=diagnostics)
    return client.get(ROOT + '/planning-runs/' + run['id']).json()


@pytest.mark.parametrize('change', ['new_requirement', 'start_task'])
def test_changes_invalidate_inflight_run_and_saved_proposal(manager, change):
    saved = complete(manager, queue(manager))
    path = ROOT + '/plan-proposals/' + saved['proposalId']
    proposal = manager.get(path).json()
    assert proposal['status'] == 'PENDING'
    inflight = queue(manager)
    if change == 'new_requirement':
        response = manager.post(ROOT + '/requirements', json={'text': 'Add a demo', 'source': 'USER_SUPPLEMENT'})
        assert response.status_code == 201
    else:
        response = manager.post(ROOT + '/tasks/group-a-task/state', json={'state': 'IN_PROGRESS'})
        assert response.status_code == 200
    stale = manager.get(path).json()
    assert stale['status'] == 'STALE' and stale['staleReasons'] == ['INPUT_CHANGED']
    result = complete(manager, inflight)
    assert result['error']['code'] == 'STALE_PROPOSAL' and not result['proposalId']
    confirm = manager.post(ROOT + '/plan-confirmations', headers={'Idempotency-Key': str(uuid4())}, json={
        'proposalId': proposal['proposalId'], 'expectedBasisToken': proposal['basisToken'],
        'expectedBasePlanRevisionId': None,
    })
    assert confirm.status_code == 409 and confirm.json()['error']['code'] == 'STALE_PROPOSAL'
    assert not manager.get(ROOT + '/plans').json()['revisions']


def test_proposals_explain_calendar_and_revision_changes_without_relabeling_applied(manager):
    saved = complete(manager, queue(manager))
    response = manager.post(ROOT + '/plan-confirmations', headers={'Idempotency-Key': str(uuid4())}, json={
        'proposalId': 'group-a-proposal', 'expectedBasisToken': 'demo-basis',
        'expectedBasePlanRevisionId': None,
    })
    assert response.status_code == 200
    path = ROOT + '/plan-proposals'
    assert manager.get(path + '/' + saved['proposalId']).json()['staleReasons'] == ['PLAN_CHANGED']
    with transaction() as c:
        c.execute("UPDATE calendar SET version=version+1 WHERE person_id='li'")
    drafts = {p['proposalId']: p for p in manager.get(path).json()['proposals']}
    assert drafts[saved['proposalId']]['status'] == 'STALE'
    assert drafts[saved['proposalId']]['staleReasons'] == ['PLAN_CHANGED', 'AVAILABILITY_CHANGED']
    assert drafts['group-a-proposal']['status'] == 'APPLIED'
    assert drafts['group-a-proposal']['staleReasons'] == []


def test_confirmed_requirement_and_dependency_flow_into_schedule(manager):
    requirement = manager.post(ROOT + '/requirements', json={'text': 'Verify results', 'source': 'USER_SUPPLEMENT'}).json()
    blocked = complete(manager, queue(manager))
    assert blocked['outcome']['kind'] == 'NEEDS_INPUT' and not blocked['proposalId']
    assert blocked['outcome']['violations'][0]['code'] == 'UNCONFIRMED_REQUIREMENTS'
    assert blocked['outcome']['violations'][0]['requirementIds'] == [requirement['id']]
    confirmed = manager.post(ROOT + '/requirements/' + requirement['id'] + '/confirmation', json={'confirmed': True})
    assert confirmed.json()['confirmed']
    seed = manager.get(ROOT + '/tasks').json()['tasks'][0]
    task = manager.post(ROOT + '/tasks', json={
        'title': 'Review', 'personId': seed['personId'], 'durationSeconds': 900, 'deadline': seed['deadline'],
        'predecessors': [seed['id']], 'requirementIds': [requirement['id']],
    })
    assert task.status_code == 201
    result = complete(manager, queue(manager))
    assert result['outcome']['kind'] == 'FEASIBLE'
    listed = manager.get(ROOT + '/plan-proposals').json()['proposals']
    proposal = next(p for p in listed if p['runId'] == result['runId'])
    blocks = {b['taskId']: b for b in proposal['blocks']}
    assert datetime.fromisoformat(blocks[seed['id']]['endAt']) <= datetime.fromisoformat(blocks[task.json()['id']]['startAt'])
    assert not manager.get(ROOT + '/plans').json()['revisions']
