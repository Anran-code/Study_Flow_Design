from .test_workbench import users
from backend.app import evidence_files

ROOT = '/api/workspaces/group-a/assignments/group-a-assignment'
FILES = ROOT + '/evidence/files'
TASK = 'group-a-task'


def upload(client, data=b'first', name='作业 1.pdf', **target):
    return client.post(FILES, params=dict(filename=name, **target), content=data,
                       headers={'Content-Type':'application/octet-stream'})


def test_attachment_lifecycle(users):
    leader, member, other = users
    rid = leader.post(ROOT+'/requirements',json={'source':'USER_SUPPLEMENT','text':'报告'}).json()['id']
    leader.post(ROOT+'/requirements/'+rid+'/confirmation',json={'confirmed':True}).raise_for_status()
    leader.patch(ROOT+'/tasks/'+TASK,json={'requirementIds':[rid]}).raise_for_status()
    assert upload(other, taskId=TASK).status_code==403
    assert upload(member, requirementId=rid).status_code==403
    assert upload(member, taskId='missing').status_code==404
    item = upload(member, taskId=TASK, label='报告').json()
    eid, url = item['id'], item['url']
    assert item['taskIds']==[TASK] and item['requirementIds']==[rid]
    assert item['fileSize']==5 and item['filename']=='作业 1.pdf'
    assert leader.get(ROOT+'/evidence').json()['evidence']==[item]
    r = leader.get(url)
    assert r.content==b'first' and 'attachment' in r.headers['content-disposition']
    assert other.get(url.replace('group-a','group-b')).status_code==404
    assert upload(member, replace=eid).status_code==403
    assert upload(leader,b'new',replace=eid).json()['fileSize']==3
    verify = ROOT+'/evidence/'+eid+'/verification'
    leader.post(verify,json={'verified':True}).raise_for_status()
    assert upload(leader,replace=eid).status_code==409
    for state in ['IN_PROGRESS','REVIEW','DONE']:
        leader.post(ROOT+'/tasks/'+TASK+'/state',json={'state':state}).raise_for_status()
    for state in ['COMPLETED','ARCHIVED']:
        leader.post(ROOT+'/lifecycle',json={'state':state}).raise_for_status()
        assert member.get(url).content==b'new'
        assert upload(member,taskId=TASK).status_code==409


def test_attachment_validation_conversion_and_delete(users,monkeypatch):
    leader, member, other = users
    monkeypatch.setattr(evidence_files,'LIMIT',5)
    assert upload(member,b'',taskId=TASK).status_code==422
    assert upload(member,b'123456',taskId=TASK).status_code==413
    assert upload(member,taskId=TASK,requirementId='x').status_code==422
    assert member.get(ROOT+'/evidence').json()['evidence']==[]
    rid = leader.post(ROOT+'/requirements',json={'source':'USER_SUPPLEMENT','text':'补充'}).json()['id']
    item = upload(leader, requirementId=rid).json()
    assert item['requirementIds']==[rid]
    path = ROOT+'/evidence/'+item['id']
    assert leader.patch(path,json={'url':'https://example.org/v2'}).json()['kind']=='LINK'
    assert leader.get(item['url']).status_code==404
    assert upload(leader,replace=item['id']).json()['kind']=='FILE'
    leader.delete(path).raise_for_status()
    assert leader.get(item['url']).status_code==404
