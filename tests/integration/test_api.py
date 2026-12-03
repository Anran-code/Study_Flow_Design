import pytest
from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.db import transaction

def login(client,name='yong'):
    r=client.post('/api/auth/login',json={'login':name,'password':'Only-for-isolated-tests-2026'})
    assert r.status_code==200,r.text
    client.headers['X-CSRF-Token']=r.json()['csrfToken']

def test_health():
    with TestClient(app) as client:
        assert client.get('/health/live').json()=={'status':'ok'}
        assert 'X-Request-ID' in client.get('/health/live').headers

def test_session_and_csrf(database):
    with TestClient(app) as client:
        assert client.get('/api/me').status_code==401
        login(client)
        assert client.get('/api/me').json()['personId']=='yong'
        csrf=client.headers.pop('X-CSRF-Token')
        assert client.post('/api/auth/logout').status_code==403
        client.headers['X-CSRF-Token']=csrf
        assert client.post('/api/auth/logout').status_code==200
        assert client.get('/api/me').status_code==401

def test_availability_preserves_dates_and_version(database):
    with TestClient(app) as client:
        login(client,'li');old=client.get('/api/me/availability').json()
        window=old['windows'][0]
        payload={'expectedVersion':old['availabilityVersion'],'replaceRange':window,'windows':[]}
        changed=client.put('/api/me/availability',json=payload)
        assert changed.status_code==200,changed.text
        result=changed.json();assert result['windows']==[] and result['coverage']==old['coverage']
        assert result['availabilityVersion']==old['availabilityVersion']+1
        assert client.put('/api/me/availability',json=payload).status_code==409
        payload['expectedVersion']=result['availabilityVersion']
        same=client.put('/api/me/availability',json=payload).json()
        assert same['changed'] is False

def test_api_confirmation_and_transfer(database):
    with TestClient(app) as client:
        login(client)
        path='/api/workspaces/group-a/assignments/group-a-assignment/plan-confirmations'
        body={'proposalId':'group-a-proposal','expectedBasisToken':'demo-basis','expectedBasePlanRevisionId':None}
        response=client.post(path,json=body,headers={'Idempotency-Key':'lost-response'})
        assert response.status_code==200,response.text
        assert client.post(path,json=body,headers={'Idempotency-Key':'lost-response'}).json()==response.json()
        assert client.put('/api/workspaces/group-a/members/dong/role',json={'role':'LEADER'}).status_code==200
        assert client.post(path,json=body,headers={'Idempotency-Key':'lost-response'}).status_code==403
        assert client.get('/api/workspaces/group-b/assignments/group-a-assignment/plans').status_code==404

def test_member_forbidden(database):
    with TestClient(app) as client:
        login(client,'li')
        r=client.post('/api/workspaces/group-a/assignments/group-a-assignment/plan-confirmations',json={'proposalId':'group-a-proposal','expectedBasisToken':'demo-basis','expectedBasePlanRevisionId':None},headers={'Idempotency-Key':'member'})
        assert r.status_code==403

def test_preview_never_saves(database):
    from datetime import datetime,timedelta
    with TestClient(app) as client:
        login(client,'li');before=client.get('/api/me/availability').json()
        start=datetime.fromisoformat(before['windows'][0]['startAt'])
        source={'startAt':start.isoformat(),'endAt':(start+timedelta(days=7)).isoformat()}
        target={'startAt':(start+timedelta(days=7)).isoformat(),'endAt':(start+timedelta(days=21)).isoformat()}
        r=client.post('/api/me/availability/preview',json={'mode':'REPEAT','sourceRange':source,'targetRange':target,'windows':before['windows']})
        assert r.status_code==200,r.text
        assert len(r.json()['windows'])==2
        assert client.get('/api/me/availability').json()==before
        payload=r.json();payload.pop('requiresConfirmation')
        assert client.put('/api/me/availability',json=payload).status_code==200
        assert len(client.get('/api/me/availability').json()['windows'])==3

def test_busy_projection_no_private_details(database):
    from backend.app.plans import confirm
    from backend.app.contracts import Confirm
    confirm('yong','group-a','group-a-assignment','one',Confirm(proposalId='group-a-proposal',expectedBasisToken='demo-basis',expectedBasePlanRevisionId=None))
    with TestClient(app) as client:
        login(client,'dong')
        r=client.get('/api/workspaces/group-b/assignments/group-b-assignment/availability')
        assert r.status_code==200
        busy=r.json()['members'][0]['busyIntervals']
        assert len(busy)==1 and set(busy[0])=={'start_at','end_at'}
