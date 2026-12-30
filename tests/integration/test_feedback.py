"""Issue #9. HTTP writes, persisted proposals and the actual planner in one test schema."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from backend.app.db import transaction
from backend.app.planning.worker import compute
from backend.app.planning import service
from .test_collaboration_planning import ROOT, confirm_draft, queue, complete
from .test_workbench import users


PREF = ROOT + '/my-preference'
IMPACT = ROOT + '/progress-impact'
TASK = ROOT + '/tasks/group-a-task'


def seed_plan(client):
    return client.get(ROOT + '/plan-proposals/group-a-proposal').json()


def test_only_own_preferences_and_withdrawal(users):
    leader, owner, other = users
    initial = seed_plan(leader)
    pref = dict(allowEarlier=True, noticeMinutes=67,
                windows=[dict(initial['planningBoundary'], kind='PREFER', priority='IMPORTANT')])
    payload = dict(expectedInputVersion=1, preference=pref)
    assert owner.put(PREF, json=dict(payload, personId='dong')).status_code == 422
    saved = owner.put(PREF, json=payload)
    assert saved.status_code == 200 and saved.json()['inputVersion'] == 2
    assert owner.get(PREF).json() == saved.json()
    assert leader.get(PREF).json()['preference'] is None
    assert other.get(PREF).json()['preference'] is None
    assert leader.get(IMPACT).json()['preferenceCount'] == 1
    for url in (ROOT, '/api/me/workbench', IMPACT, ROOT+'/tasks', ROOT+'/events'):
        assert 'noticeMinutes' not in other.get(url).text
    assert owner.put(PREF, json=payload).json()['error']['code'] == 'STALE_INPUT'
    assert confirm_draft(leader, initial).json()['error']['code'] == 'STALE_PROPOSAL'
    run = queue(leader)
    assert run['basis']['memberPreferences']['li']['noticeMinutes'] == 67
    assert 'noticeMinutes' not in str(complete(leader, run))
    assert owner.put(PREF, json=dict(expectedInputVersion=2, preference=None)).json()['inputVersion'] == 3
    assert leader.get(IMPACT).json()['preferenceCount'] == 0


def test_report_invalidates_saved_and_queued_draft(users):
    leader, owner, _ = users
    receipt = confirm_draft(leader, seed_plan(leader)).json()
    path = TASK + '/progress'
    body = dict(expectedInputVersion=1, remainingMinutes=25, expectedHandoffAt=None)
    assert owner.put(path, json=body).json()['error']['code'] == 'NOT_IN_PROGRESS'
    assert owner.post(TASK+'/state', json={'state':'IN_PROGRESS'}).is_success
    body['expectedInputVersion'] = 2
    assert leader.put(path, json=body).status_code == 403
    now = datetime.now(timezone.utc)
    bad = dict(body, expectedHandoffAt=(now+timedelta(minutes=5)).isoformat())
    assert owner.put(path, json=bad).status_code == 422

    def replan():
        response = leader.post(ROOT+'/planning-runs', json={
            'operation':'REPLAN', 'basePlanRevisionId':receipt['revisionId'],
            'planningBoundary':seed_plan(leader)['planningBoundary'],
            'algorithm':'LIGHTWEIGHT', 'clientRequestId':str(uuid4())})
        assert response.status_code == 202, response.text
        return service.claim()

    result = complete(leader, replan())
    draft = leader.get(ROOT+'/plan-proposals/'+result['proposalId']).json()
    running = replan()
    changed = owner.put(path, json=body).json()
    assert changed['revisionId'] == receipt['revisionId']
    assert changed['impacts'][0]['reason'] == 'HANDOFF_UNKNOWN'
    assert owner.put(path, json=body).json()['error']['code'] == 'STALE_INPUT'
    assert complete(leader, running)['error']['code'] == 'STALE_PROPOSAL'
    assert confirm_draft(leader, draft).json()['error']['code'] == 'STALE_PROPOSAL'
    held = complete(leader, replan())
    assert held['outcome']['kind'] == 'NEEDS_INPUT' and not held['proposalId']
    delayed = dict(body, expectedInputVersion=3, expectedHandoffAt=(now+timedelta(days=5)).isoformat())
    assert owner.put(path, json=delayed).json()['impacts'][0]['reason'] == 'HANDOFF_DELAYED'
    assert leader.get(ROOT+'/plans').json()['currentRevisionId'] == receipt['revisionId']
    with transaction() as c:
        assert c.execute('SELECT count(*) AS n FROM reservation').fetchone()['n'] == 1


def test_done_and_rework_impact_without_republishing(users):
    leader, member, _ = users
    old = seed_plan(leader)
    rev = confirm_draft(leader, old).json()['revisionId']
    pred = 'group-a-task'
    chain = []
    for title in ['plot', 'report']:
        successor = leader.post(ROOT+'/tasks', json={
            'title':title,'personId':'dong','durationSeconds':600,
            'deadline':old['planningBoundary']['endAt'],'predecessors':[pred]}).json()
        pred = successor['id']
        chain.append(pred)
    member.post(TASK+'/state', json={'state':'IN_PROGRESS'}).raise_for_status()
    version = member.get(IMPACT).json()['inputVersion']
    member.put(TASK+'/progress', json=dict(expectedInputVersion=version, remainingMinutes=10,
                                          expectedHandoffAt=None)).raise_for_status()
    member.post(TASK+'/state', json={'state':'REVIEW'}).raise_for_status()
    item = leader.post(TASK+'/state', json={'state':'DONE'}).json()['progressImpact']['impacts'][0]
    assert item['reason'] == 'EARLY_ACCEPTED' and item['progress'] is None
    assert item['affectedTaskIds'] == sorted(chain)
    leader.post(TASK+'/state', json={'state':'IN_PROGRESS','reason':'revise'}).raise_for_status()
    assert leader.get(IMPACT).json()['impacts'][0]['reason'] == 'REWORK_CHECK'
    assert leader.get(ROOT+'/plans').json()['currentRevisionId'] == rev


@pytest.mark.parametrize('sample,work', [
    ('SAD-I', ['需求条目', '用例和流程图', '规格核对']),
    ('SAD-II', ['逻辑架构', '部署与技术视图', '设计复核']),
    ('SAD-III', ['原型', '实验汇总', '报告复核']),
    ('CST3492-B', ['服务端接口', '客户端集成', '英文报告与操作说明']),
])
def test_course_chain(users, sample, work):
    """Synthetic tasks derived from briefs. No actual course submissions or participants."""
    leader, li, dong = users
    boundary = seed_plan(leader)['planningBoundary']
    project = leader.post('/api/assignments', json={
        'title':sample, 'workspaceId':'group-a', 'deadline':boundary['endAt']}).json()
    root = '/api/workspaces/group-a/assignments/'+project['id']
    chain = []
    for title, person in zip(work, ['li','dong','yong']):
        req = leader.post(root+'/requirements', json={'text':title,'source':'USER_SUPPLEMENT'}).json()['id']
        leader.post(root+'/requirements/'+req+'/confirmation', json={'confirmed':True}).raise_for_status()
        task = leader.post(root+'/tasks', json={
            'title':title,'personId':person,'durationSeconds':1800, 'deadline':boundary['endAt'],
            'predecessors':[chain[-1][0]] if chain else [],'requirementIds':[req]})
        task.raise_for_status()
        chain.append((task.json()['id'], req))
    leader.post(root+'/planning-runs', json=dict(clientRequestId=str(uuid4()), algorithm='LIGHTWEIGHT',
                                                 planningBoundary=boundary)).raise_for_status()
    run = service.claim()
    result, diag = compute(run)
    output = service.finish(run,result,diagnostics=diag)
    p = leader.get(root+'/plan-proposals/'+output['proposalId']).json()
    assert len(p['blocks']) == 3
    leader.post(root+'/plan-confirmations',headers={'Idempotency-Key':str(uuid4())},json={
        'proposalId':p['proposalId'],'expectedBasisToken':p['basisToken'],
        'expectedBasePlanRevisionId':None}).raise_for_status()
    for (tid,req),owner in zip(chain,[li,dong,leader]):
        path = root+'/tasks/'+tid+'/state'
        owner.post(path,json={'state':'IN_PROGRESS'}).raise_for_status()
        item = owner.post(root+'/evidence',json={'url':'https://example.org/'+tid,
                          'taskIds':[tid], 'requirementIds':[req]}).json()
        owner.post(path,json={'state':'REVIEW'}).raise_for_status()
        leader.post(root+'/evidence/'+item['id']+'/verification',json={'verified':True}).raise_for_status()
        leader.post(path,json={'state':'DONE'}).raise_for_status()
    for state in ['COMPLETED','ARCHIVED']:
        leader.post(root+'/lifecycle', json={'state':state}).raise_for_status()
    assert leader.get(root).json()['lifecycle'] == 'ARCHIVED'
    assert li.put(root+'/my-preference', json={'expectedInputVersion':1,'preference':None}).status_code == 409


def test_leave_drops_preference_and_membership_access(users):
    leader, _, other = users
    other.put(PREF, json={'expectedInputVersion':1, 'preference':{'allowEarlier':False}}).raise_for_status()
    assert leader.get(IMPACT).json()['preferenceCount'] == 1
    other.delete('/api/workspaces/group-a/members/dong').raise_for_status()
    assert leader.get(IMPACT).json()['preferenceCount'] == 0
    assert other.get(PREF).status_code == 404
    assert other.get(IMPACT).status_code == 404
