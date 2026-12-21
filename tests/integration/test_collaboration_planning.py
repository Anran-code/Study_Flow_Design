"""Exercise the shared input version through collaboration and planning HTTP routes."""
from datetime import datetime, timedelta, timezone
from time import sleep
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb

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


def queue(client, algorithm='LIGHTWEIGHT', boundary=None):
    boundary = boundary or client.get(ROOT + '/plan-proposals/group-a-proposal').json()['planningBoundary']
    response = client.post(ROOT + '/planning-runs', json={
        'clientRequestId': str(uuid4()), 'algorithm': algorithm, 'planningBoundary': boundary,
    })
    assert response.status_code == 202
    run = service.claim()
    assert run['id'] == response.json()['runId']
    return run


def complete(client, run):
    outcome, diagnostics = compute(run)
    service.finish(run, outcome, diagnostics=diagnostics)
    return client.get(ROOT + '/planning-runs/' + run['id']).json()


def confirm_draft(client, proposal):
    return client.post(ROOT + '/plan-confirmations', headers={'Idempotency-Key': str(uuid4())}, json={
        'proposalId': proposal['proposalId'], 'expectedBasisToken': proposal['basisToken'],
        'expectedBasePlanRevisionId': proposal['basePlanRevisionId'],
    })


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT', 'CP_SAT'])
def test_free_now_allows_time_to_confirm(manager, algorithm):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    window = {'startAt': now.isoformat(), 'endAt': (now + timedelta(hours=3)).isoformat()}
    with transaction() as c:
        c.execute("UPDATE calendar SET windows=%s, coverage=%s, version=version+1 WHERE person_id='li'",
                  (Jsonb([window]), Jsonb([window])))
    boundary = dict(window, startAt=(now - timedelta(hours=1)).isoformat())
    result = complete(manager, queue(manager, algorithm, boundary))
    assert result['outcome']['kind'] == 'FEASIBLE'
    sleep(2)  # Reproduce a human reviewing the draft before clicking confirm.
    path = ROOT + '/plan-proposals/' + result['proposalId']
    proposal = manager.get(path).json()
    assert proposal['status'] == 'PENDING'
    assert proposal['confirmBy'] == proposal['blocks'][0]['startAt']
    assert datetime.fromisoformat(proposal['confirmBy']) >= now + timedelta(minutes=5)
    receipt = confirm_draft(manager, proposal)
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()['revisionNumber'] == 1
    assert manager.get(path).json()['status'] == 'APPLIED'


def test_expired_draft_cannot_be_confirmed_and_can_be_regenerated(manager):
    # The seeded draft represents a previously valid proposal left open past its start.
    start = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(minutes=1)
    window = {'startAt': start.isoformat(), 'endAt': (start + timedelta(hours=3)).isoformat()}
    block = dict(window, taskId='group-a-task', personId='li', endAt=(start + timedelta(hours=1)).isoformat())
    with transaction() as c:
        c.execute("UPDATE calendar SET windows=%s, coverage=%s WHERE person_id='li'",
                  (Jsonb([window]), Jsonb([window])))
        c.execute("UPDATE proposal SET blocks=%s, boundary=%s WHERE id='group-a-proposal'",
                  (Jsonb([block]), Jsonb(window)))
    path = ROOT + '/plan-proposals'
    expired = manager.get(path + '/group-a-proposal').json()
    assert expired['status'] == 'STALE' and expired['staleReasons'] == ['START_TIME_PASSED']
    assert manager.get(path).json()['proposals'] == [expired]
    response = confirm_draft(manager, expired)
    assert response.status_code == 422
    assert response.json()['error']['details']['violations'] == ['PAST_OR_OUTSIDE_BOUNDARY']
    assert not manager.get(ROOT + '/plans').json()['revisions']
    fresh = complete(manager, queue(manager))
    draft = manager.get(path + '/' + fresh['proposalId']).json()
    assert draft['status'] == 'PENDING'
    assert confirm_draft(manager, draft).json()['revisionNumber'] == 1


@pytest.mark.parametrize('algorithm', ['LIGHTWEIGHT', 'CP_SAT'])
def test_done_before_first_plan_unblocks_successor(manager, algorithm):
    for state in ('IN_PROGRESS', 'REVIEW', 'DONE'):
        response = manager.post(ROOT + '/tasks/group-a-task/state', json={'state': state})
        assert response.status_code == 200
    seed = manager.get(ROOT + '/tasks').json()['tasks'][0]
    successor = manager.post(ROOT + '/tasks', json={
        'title': 'Review', 'personId': seed['personId'], 'durationSeconds': 3600,
        'deadline': seed['deadline'], 'predecessors': [seed['id']],
    })
    assert successor.status_code == 201
    result = complete(manager, queue(manager, algorithm))
    assert result['outcome']['kind'] == 'FEASIBLE', result['outcome']
    proposal = manager.get(ROOT + '/plan-proposals/' + result['proposalId']).json()
    assert [b['taskId'] for b in proposal['blocks']] == [successor.json()['id']]
    receipt = confirm_draft(manager, proposal)
    assert receipt.status_code == 200, receipt.text
    with transaction() as c:
        slots = c.execute('SELECT task_id FROM plan_slot WHERE revision_id=%s',
                          (receipt.json()['revisionId'],)).fetchall()
        assert slots == [{'task_id': successor.json()['id']}]
        assert c.execute('SELECT count(*) AS n FROM reservation').fetchone()['n'] == 1


def test_manual_history_does_not_set_the_confirmation_deadline(manager):
    initial = manager.get(ROOT + '/plan-proposals/group-a-proposal').json()
    revision = confirm_draft(manager, initial).json()['revisionId']
    for state in ('IN_PROGRESS', 'REVIEW', 'DONE'):
        assert manager.post(ROOT + '/tasks/group-a-task/state', json={'state': state}).status_code == 200
    history = initial['blocks'][0]
    task = manager.post(ROOT + '/tasks', json={
        'title': 'Follow-up', 'personId': 'li', 'durationSeconds': 3600,
        'deadline': initial['planningBoundary']['endAt'], 'predecessors': [history['taskId']],
    }).json()
    start = datetime.fromisoformat(history['endAt'])
    new = dict(history, taskId=task['id'], startAt=start.isoformat(), endAt=(start + timedelta(hours=1)).isoformat())
    response = manager.post(ROOT + '/planning-runs', json={
        'clientRequestId': str(uuid4()), 'algorithm': 'LIGHTWEIGHT', 'planningBoundary': initial['planningBoundary'],
        'operation': 'REPLAN', 'basePlanRevisionId': revision, 'inputMode': 'MANUAL', 'candidateBlocks': [history, new],
    })
    assert response.status_code == 202
    result = complete(manager, service.claim())
    draft = manager.get(ROOT + '/plan-proposals/' + result['proposalId']).json()
    assert datetime.fromisoformat(draft['confirmBy']) == start
    assert draft['blocks'][0]['fixed']
    assert confirm_draft(manager, draft).json()['revisionNumber'] == 2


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
    confirm = confirm_draft(manager, proposal)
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
