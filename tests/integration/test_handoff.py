from fastapi.testclient import TestClient

from backend.app.main import app
from .test_workbench import assignment, home, users


def test_tab_sessions_and_recovery(database):
    with TestClient(app) as client:
        def tab(name, password):
            result = client.post('/api/auth/login', headers={'X-StudyFlow-Tab':'1'},
                                 json={'login':name,'password':password}).json()
            return {'X-StudyFlow-Slot':result['slot'],'X-CSRF-Token':result['csrfToken']}

        data = {'login':'new_member','password':'test-only-password'}
        code = client.post('/api/auth/register',json=data).json()['code']
        a = tab('yong','Only-for-isolated-tests-2026')
        b = tab(data['login'], data['password'])
        assert client.get('/api/me',headers=a).json()['personId']=='yong'
        assert client.get('/api/me/availability',headers=b).status_code==200
        assert client.post('/api/auth/logout',headers=a).is_success
        assert client.get('/api/me',headers=a).status_code==401
        assert client.get('/api/me',headers=b).json()['personId']==data['login']
        new = dict(data,password='replacement-password',code=code)
        assert client.post('/api/auth/recover',json=new).is_success
        assert client.post('/api/auth/recover',json=new).status_code==403
        assert client.get('/api/me',headers=b).status_code==401
        c = tab(data['login'], new['password'])
        assert client.post('/api/auth/password',headers=c,json={
            'current':new['password'],'password':data['password']}).is_success
        assert client.get('/api/me',headers=c).status_code==401


def test_task_corrections_and_permissions(users):
    leader, member, _ = users
    root = '/api/workspaces/group-a/assignments/group-a-assignment'
    tasks = root+'/tasks'
    data = dict(title='write',personId='yong',deadline=assignment()['deadline'],durationSeconds=600)
    assert member.post(tasks,json=data).status_code==403
    tid = member.post(tasks,json=dict(data,personId='li')).json()['id']
    path = tasks+'/'+tid
    assert member.patch(path,json=data).status_code==403
    assert leader.patch(path,json=dict(data,title='revised')).json()['title']=='revised'
    assert leader.delete(path).is_success
    path = tasks+'/group-a-task'
    for blocked in [True,False]:
        assert member.post(path+'/block',json=dict(blocked=blocked,reason='waiting')).is_success
    for state in ['IN_PROGRESS','TODO','IN_PROGRESS','REVIEW','IN_PROGRESS','REVIEW']:
        assert member.post(path+'/state',json=dict(state=state)).is_success
    assert leader.post(path+'/state',json=dict(state='IN_PROGRESS',reason='fix chart')).is_success
    assert member.get(root+'/events').json()[0]['reason']=='fix chart'
    assert leader.delete(path).status_code==409


def test_coverage_close_archive_reopen(users):
    leader, member, _ = users
    root = '/api/workspaces/group-a/assignments/group-a-assignment'
    close = root+'/lifecycle'
    finish = {'state':'COMPLETED'}
    for state in ['IN_PROGRESS','REVIEW','DONE']:
        assert leader.post(root+'/tasks/group-a-task/state',json=dict(state=state)).is_success
    assert leader.post(close,json=finish).status_code==409
    req = leader.post(root+'/requirements',json={'text':'report','source':'USER_SUPPLEMENT'}).json()['id']
    path = root+'/requirements/'+req
    assert leader.patch(path,json={'text':'chart'}).is_success
    assert leader.post(path+'/confirmation',json={'confirmed':True}).is_success
    ev = member.post(root+'/evidence',json={'url':'https://example.org/v1','requirementIds':[req]}).json()
    path = root+'/evidence/'+ev['id']
    assert leader.patch(path,json={'url':'https://example.org/v2'}).is_success
    assert leader.post(close,json=finish).status_code==409
    assert leader.post(path+'/verification',json={'verified':True}).is_success
    extra = member.post(root+'/evidence',json={'url':'https://example.org/extra','requirementIds':[req]}).json()
    item = next(a for a in home(member)['assignments'] if a['id']=='group-a-assignment')
    assert item['coveredCount']==0
    assert leader.post(close,json=finish).status_code==409
    assert leader.delete(root+'/evidence/'+extra['id']).is_success
    assert leader.delete(path).status_code==409
    assert member.post(close,json=finish).status_code==403
    assert leader.post(close,json=finish).is_success
    assert leader.patch(root,json={'title':'closed'}).status_code==409
    assert leader.post(close,json={'state':'ARCHIVED'}).is_success
    item = next(a for a in home(member)['assignments'] if a['id']=='group-a-assignment')
    assert item['completedBy']=='yong' and item['coveredCount']==1
    assert leader.post(close,json={'state':'ACTIVE'}).status_code==409
    assert leader.post(close,json={'state':'ACTIVE','reason':'revision'}).is_success
    assert leader.post(path+'/verification',json={'verified':False}).is_success
    assert leader.delete(path).is_success


def test_transfer_and_leave(users):
    leader, member, other = users
    root='/api/workspaces/group-a/members/'
    assert member.delete(root+'li').status_code==409
    assert leader.delete(root+'yong').status_code==409
    assert leader.put(root+'dong/role',json={'role':'LEADER'}).is_success
    assert leader.delete(root+'yong').is_success
    assert all(g['id']!='group-a' for g in home(leader)['groups'])
