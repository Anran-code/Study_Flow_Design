from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from backend.app.main import app
from .test_api import login


@pytest.fixture
def users(database):
    with TestClient(app) as leader, TestClient(app) as a, TestClient(app) as b:
        for client, person in [(leader, 'yong'), (a, 'li'), (b, 'dong')]:
            login(client, person)
        yield leader, a, b


def home(client):
    response = client.get('/api/me/workbench')
    assert response.status_code == 200, response.text
    return response.json()


def assignment():
    return {'title': '小组演示', 'groupName': '可视化组',
            'deadline': (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()}


def test_create_and_switch_assignment(users):
    leader, member, _ = users
    data = {**assignment(), 'workspaceId': 'group-a'}
    assert member.post('/api/assignments', json=data).status_code == 403
    assert leader.post('/api/assignments', json={**data, 'title': ' '}).status_code == 422
    project = leader.post('/api/assignments', json=data).json()
    assert project['workspaceId'] == 'group-a'
    assert len(home(member)['assignments']) == 3
    root = '/api/workspaces/group-a/assignments/' + project['id']
    task = {'title': '读报告', 'durationSeconds': 1800, 'personId': 'li', 'deadline': data['deadline']}
    assert leader.post(root + '/tasks', json=task).status_code == 201
    board = home(member)
    item = next(p for p in board['assignments'] if p['id'] == project['id'])
    assert len(item['tasks']) == 1 and item['tasks'][0]['title'] == '读报告'
    assert item['tasks'][0]['startAt'] is None
    assert all(t['startAt'] is None for p in board['assignments'] for t in p['tasks'])


def test_invitation_is_not_membership(users):
    leader, member, other = users
    project = leader.post('/api/assignments', json=assignment()).json()
    wid, aid = project['workspaceId'], project['id']
    root = '/api/workspaces/' + wid
    url = root + '/invitations'
    request = {'login': 'li', 'assignmentId': aid}
    assert leader.post(url, json={**request, 'login': 'yong'}).status_code == 409
    assert leader.post(url, json={**request, 'login': 'unknown'}).status_code == 404
    assert leader.post(url, json={**request, 'assignmentId': 'group-a-assignment'}).status_code == 404
    invitation = leader.post(url, json=request)
    assert invitation.status_code == 201
    assert leader.post(url, json=request).status_code == 409
    answer = '/api/me/invitations/' + invitation.json()['id']
    assert not home(other)['invitations']
    assert other.post(answer, json={'accept': True}).status_code == 404
    assert all(p['id'] != aid for p in home(member)['assignments'])
    assert member.get(root + '/assignments/' + aid).status_code == 404
    assert home(member)['invitations'][0]['assignmentId'] == aid
    assert member.post(answer, json={'accept': True}).status_code == 200
    assert member.post(answer, json={'accept': True}).status_code == 404
    assert leader.post(url, json=request).status_code == 409
    assert member.get(root + '/assignments/' + aid).status_code == 200
    assert member.post(url, json={**request, 'login': 'dong'}).status_code == 403
    assert member.get(root + '/assignments/' + aid + '/availability').status_code == 403
    assert member.post('/api/assignments', json={**assignment(), 'workspaceId': wid}).status_code == 403
    invitation = leader.post(url, json={**request, 'login': 'dong'}).json()
    assert next(g for g in home(member)['groups'] if g['id'] == wid)['pending'] == []
    assert next(g for g in home(leader)['groups'] if g['id'] == wid)['pending'][0]['login'] == 'dong'
    assert member.delete(url + '/' + invitation['id']).status_code == 403
    assert leader.delete(url + '/' + invitation['id']).status_code == 200
    assert other.post('/api/me/invitations/' + invitation['id'], json={'accept': True}).status_code == 404
    invitation = leader.post(url, json={**request, 'login': 'dong'}).json()
    assert other.post('/api/me/invitations/' + invitation['id'], json={'accept': False}).status_code == 200
    assert not home(other)['invitations']
    assert other.get(root + '/assignments/' + aid).status_code == 404
