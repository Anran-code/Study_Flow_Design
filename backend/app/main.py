import os,secrets,uuid
from datetime import datetime,timedelta,timezone
from fastapi import FastAPI,Request,Response,Depends,Header
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
import psycopg
from .db import transaction
from .contracts import DomainError,Login,Confirm,AvailabilityUpdate,RoleChange
from .security import password_valid,token_hash,session_actor,scope
from . import availability,plans,collaboration as co
from .collaboration_contracts import (AssignmentUpdate,RequirementCreate,RequirementUpdate,RequirementConfirm,
    TaskCreate,TaskUpdate,TaskStateChange,TaskBlock,EvidenceCreate,EvidenceVerify)

app=FastAPI(title='StudyFlow API',version='0.2.0',description='StudyFlow collaboration, availability, planning and plan confirmation.')

@app.middleware('http')
async def request_id(request,call_next):
    request.state.request_id=str(uuid.uuid4())
    response=await call_next(request)
    response.headers['X-Request-ID']=request.state.request_id
    return response
def error(request,code,status,details=None):
    return JSONResponse(status_code=status,content={'error':{'code':code,'details':details},'requestId':request.state.request_id})
@app.exception_handler(DomainError)
async def domain_error(request,exc):return error(request,exc.code,exc.status,exc.details)
@app.exception_handler(RequestValidationError)
async def request_error(request,exc):return error(request,'INVALID_REQUEST',422,[{'field':'.'.join(map(str,e['loc'])),'type':e['type']} for e in exc.errors()])
@app.exception_handler(psycopg.Error)
async def db_error(request,exc):
    if isinstance(exc,psycopg.errors.ExclusionViolation):return error(request,'SCHEDULE_CONFLICT',409)
    if '/planning-runs' in request.url.path or '/plan-proposals' in request.url.path:
        return error(request,'PLANNING_RETRYABLE',503)
    return error(request,'CONFIRMATION_RETRYABLE',503)

def cookie_name(request):
    slot = request.headers.get('X-StudyFlow-Slot')
    if not slot:
        return 'studyflow_session'
    if len(slot)!=32 or not slot.isascii() or not slot.isalnum():
        raise DomainError('UNAUTHENTICATED',401)
    return 'studyflow_session_'+slot

def actor(request:Request):
    with transaction() as c:return session_actor(c,request.cookies.get(cookie_name(request)),request.headers.get('X-CSRF-Token'),request.method not in ('GET','HEAD','OPTIONS'))

from .planning.routes import router as planning_router
from .workbench import router as workbench_router
app.include_router(planning_router(actor))
app.include_router(workbench_router(actor))
from .evidence_files import router as files_router
app.include_router(files_router(actor))
from .handoff import router as handoff_router
app.include_router(handoff_router(actor))
from .feedback import router as feedback_router
app.include_router(feedback_router(actor))

@app.get('/health/live')
def live():return {'status':'ok'}
@app.get('/health/ready')
def ready():
    with transaction() as c:c.execute('SELECT 1 FROM schema_migration LIMIT 1')
    return {'status':'ready'}
@app.post('/api/auth/login')
def login(body:Login,request:Request,response:Response):
    # Prevent login CSRF: same-origin browser requests only; CLI has no Origin.
    origin=request.headers.get('origin')
    if origin and origin!=str(request.base_url).rstrip('/'):raise DomainError('CSRF_FAILED',403)
    with transaction() as c:
        p=c.execute('SELECT id,password_hash FROM person WHERE login=%s FOR SHARE',(body.login,)).fetchone()
        if not p or not password_valid(body.password,p['password_hash']):raise DomainError('INVALID_CREDENTIALS',401)
        token=secrets.token_urlsafe(32);csrf=secrets.token_urlsafe(32)
        c.execute('INSERT INTO session VALUES(%s,%s,%s,%s)',(token_hash(token),p['id'],csrf,datetime.now(timezone.utc)+timedelta(hours=8)))
    slot = uuid.uuid4().hex if request.headers.get('X-StudyFlow-Tab')=='1' else ''
    response.set_cookie('studyflow_session'+('_'+slot if slot else ''),token,httponly=True,samesite='strict',secure=os.environ.get('STUDYFLOW_SECURE_COOKIES','true').lower()=='true',max_age=28800)
    return {'personId':p['id'],'csrfToken':csrf, **({'slot':slot} if slot else {})}
@app.post('/api/auth/logout')
def logout(request:Request,response:Response,user=Depends(actor)):
    with transaction() as c:c.execute('DELETE FROM session WHERE token_hash=%s',(token_hash(request.cookies[cookie_name(request)]),))
    response.delete_cookie(cookie_name(request));return {'loggedOut':True}
@app.get('/api/me')
def me(user=Depends(actor)):
    with transaction() as c:return {'personId':user,'memberships':c.execute('SELECT workspace_id,role FROM membership WHERE person_id=%s',(user,)).fetchall()}
@app.get('/api/me/availability')
def get_availability(user=Depends(actor)):
    with transaction() as c:return availability.read(c,user)
@app.put('/api/me/availability')
def put_availability(body:AvailabilityUpdate,user=Depends(actor)):
    with transaction() as c:return availability.update(c,user,body)
@app.put('/api/workspaces/{wid}/members/{pid}/role')
def role(wid:str,pid:str,body:RoleChange,user=Depends(actor)):
    with transaction() as c:
        w=scope(c,user,wid,manager=True,lock=True)
        if w['kind']!='GROUP':raise DomainError('FORBIDDEN',403)
        target=c.execute('SELECT role FROM membership WHERE workspace_id=%s AND person_id=%s',(wid,pid)).fetchone()
        if not target:raise DomainError('NOT_FOUND',404)
        if body.role=='LEADER':c.execute("UPDATE membership SET role='MEMBER' WHERE workspace_id=%s AND role='LEADER'",(wid,))
        elif target['role']=='LEADER':raise DomainError('LEADER_TRANSFER_REQUIRED')
        c.execute('UPDATE membership SET role=%s WHERE workspace_id=%s AND person_id=%s',(body.role,wid,pid))
        c.execute('UPDATE assignment SET input_version=input_version+1 WHERE workspace_id=%s',(wid,))
    return {'personId':pid,'role':body.role}
@app.post('/api/workspaces/{wid}/assignments/{aid}/plan-confirmations')
def confirmation(wid:str,aid:str,body:Confirm,idempotency_key:str=Header(min_length=1,max_length=128),user=Depends(actor)):
    return plans.confirm(user,wid,aid,idempotency_key,body)
@app.get('/api/workspaces/{wid}/assignments/{aid}/plans')
def get_plans(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:return plans.revisions(c,user,wid,aid)
@app.get('/api/workspaces/{wid}/assignments/{aid}/plans/{rid}')
def get_plan(wid:str,aid:str,rid:str,user=Depends(actor)):
    with transaction() as c:
        a=scope(c,user,wid,aid)
        r=c.execute('SELECT * FROM revision WHERE id=%s AND assignment_id=%s',(rid,aid)).fetchone()
        if not r:raise DomainError('NOT_FOUND',404)
        return {'revision':r,'current':a['current_revision_id']==rid,'blocks':c.execute('SELECT id,revision_id,task_id,person_id,start_at,end_at FROM plan_slot WHERE revision_id=%s ORDER BY start_at',(rid,)).fetchall()}
@app.get('/api/me/notifications')
def notifications(user=Depends(actor)):
    with transaction() as c:
        return c.execute('SELECT n.*,a.id AS assignment_id,a.title,r.number FROM notification n JOIN revision r ON r.id=n.revision_id JOIN assignment a ON a.id=r.assignment_id JOIN membership m ON m.workspace_id=a.workspace_id AND m.person_id=n.person_id WHERE n.person_id=%s ORDER BY n.created_at DESC LIMIT 100',(user,)).fetchall()

from .contracts import AvailabilityPreview
@app.post('/api/me/availability/preview')
def availability_preview(body:AvailabilityPreview,user=Depends(actor)):
    with transaction() as c:return availability.preview(c,user,body)

@app.get('/api/workspaces/{wid}/assignments/{aid}/availability')
def team_availability(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:
        scope(c,user,wid,aid,True)
        people=c.execute('SELECT DISTINCT t.person_id FROM task t JOIN membership m ON m.person_id=t.person_id AND m.workspace_id=%s WHERE t.assignment_id=%s',(wid,aid)).fetchall()
        result=[]
        lower=datetime.now(timezone.utc)
        upper=c.execute('SELECT max(deadline) AS deadline FROM task WHERE assignment_id=%s',(aid,)).fetchone()['deadline']
        if not upper or upper<=lower:return {'members':[]}
        from .contracts import interval,encoded
        for p in people:
            person=p['person_id'];data=availability.read(c,person)
            for field in ('windows','coverage'):
                data[field]=encoded([(max(a,lower),min(b,upper)) for a,b in map(interval,data[field]) if a<upper and b>lower])
            missing=[];cursor=lower
            for a,b in map(interval,data['coverage']):
                if cursor<a:missing.append((cursor,a))
                cursor=max(cursor,b)
            if cursor<upper:missing.append((cursor,upper))
            data['unknownRanges']=encoded(missing)
            data['busyIntervals']=c.execute('SELECT greatest(start_at,%s) AS start_at,least(end_at,%s) AS end_at FROM reservation WHERE person_id=%s AND start_at<%s AND end_at>%s ORDER BY start_at',(lower,upper,person,upper,lower)).fetchall()
            result.append(data)
        return {'members':result}

# ---- D-01 collaboration module (董泽福): requirements, tasks, evidence, coverage ----

@app.get('/api/workspaces/{wid}/assignments')
def list_assignments(wid:str,user=Depends(actor)):
    with transaction() as c:return co.list_assignments(c,user,wid)
@app.get('/api/workspaces/{wid}/assignments/{aid}')
def get_assignment(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:return co.get_assignment(c,user,wid,aid)
@app.patch('/api/workspaces/{wid}/assignments/{aid}')
def patch_assignment(wid:str,aid:str,body:AssignmentUpdate,user=Depends(actor)):
    with transaction() as c:return co.update_assignment(c,user,wid,aid,body)

@app.get('/api/workspaces/{wid}/assignments/{aid}/requirements')
def list_requirements(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:return co.list_requirements(c,user,wid,aid)
@app.post('/api/workspaces/{wid}/assignments/{aid}/requirements',status_code=201)
def create_requirement(wid:str,aid:str,body:RequirementCreate,user=Depends(actor)):
    with transaction() as c:return co.create_requirement(c,user,wid,aid,body,str(uuid.uuid4()))
@app.patch('/api/workspaces/{wid}/assignments/{aid}/requirements/{rid}')
def update_requirement(wid:str,aid:str,rid:str,body:RequirementUpdate,user=Depends(actor)):
    with transaction() as c:return co.update_requirement(c,user,wid,aid,rid,body)
@app.post('/api/workspaces/{wid}/assignments/{aid}/requirements/{rid}/confirmation')
def confirm_requirement(wid:str,aid:str,rid:str,body:RequirementConfirm,user=Depends(actor)):
    with transaction() as c:return co.confirm_requirement(c,user,wid,aid,rid,body.confirmed)
@app.delete('/api/workspaces/{wid}/assignments/{aid}/requirements/{rid}')
def delete_requirement(wid:str,aid:str,rid:str,user=Depends(actor)):
    with transaction() as c:return co.delete_requirement(c,user,wid,aid,rid)

@app.get('/api/workspaces/{wid}/assignments/{aid}/tasks')
def list_tasks(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:return co.list_tasks(c,user,wid,aid)
@app.post('/api/workspaces/{wid}/assignments/{aid}/tasks',status_code=201)
def create_task(wid:str,aid:str,body:TaskCreate,user=Depends(actor)):
    with transaction() as c:return co.create_task(c,user,wid,aid,body,str(uuid.uuid4()))
@app.patch('/api/workspaces/{wid}/assignments/{aid}/tasks/{tid}')
def update_task(wid:str,aid:str,tid:str,body:TaskUpdate,user=Depends(actor)):
    with transaction() as c:return co.update_task(c,user,wid,aid,tid,body)
@app.delete('/api/workspaces/{wid}/assignments/{aid}/tasks/{tid}')
def delete_task(wid:str,aid:str,tid:str,user=Depends(actor)):
    with transaction() as c:return co.delete_task(c,user,wid,aid,tid)
@app.post('/api/workspaces/{wid}/assignments/{aid}/tasks/{tid}/state')
def task_state(wid:str,aid:str,tid:str,body:TaskStateChange,user=Depends(actor)):
    with transaction() as c:return co.set_task_state(c,user,wid,aid,tid,body)
@app.post('/api/workspaces/{wid}/assignments/{aid}/tasks/{tid}/block')
def task_block(wid:str,aid:str,tid:str,body:TaskBlock,user=Depends(actor)):
    with transaction() as c:return co.set_task_blocked(c,user,wid,aid,tid,body)

@app.get('/api/workspaces/{wid}/assignments/{aid}/evidence')
def list_evidence(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:return co.list_evidence(c,user,wid,aid)
@app.post('/api/workspaces/{wid}/assignments/{aid}/evidence',status_code=201)
def create_evidence(wid:str,aid:str,body:EvidenceCreate,user=Depends(actor)):
    if body.kind != 'LINK' or not body.url.lower().startswith(('http://','https://')):
        raise DomainError('INVALID_REQUEST',422)
    with transaction() as c:return co.create_evidence(c,user,wid,aid,body,str(uuid.uuid4()))
@app.post('/api/workspaces/{wid}/assignments/{aid}/evidence/{eid}/verification')
def verify_evidence(wid:str,aid:str,eid:str,body:EvidenceVerify,user=Depends(actor)):
    with transaction() as c:return co.verify_evidence(c,user,wid,aid,eid,body.verified)
@app.delete('/api/workspaces/{wid}/assignments/{aid}/evidence/{eid}')
def delete_evidence(wid:str,aid:str,eid:str,user=Depends(actor)):
    with transaction() as c:return co.delete_evidence(c,user,wid,aid,eid)

@app.get('/api/workspaces/{wid}/assignments/{aid}/coverage')
def coverage(wid:str,aid:str,user=Depends(actor)):
    with transaction() as c:return co.coverage(c,user,wid,aid)

from .collaboration_contracts import Replacement

@app.patch('/api/workspaces/{wid}/assignments/{aid}/evidence/{eid}')
def replace_evidence(wid:str,aid:str,eid:str,body:Replacement,user=Depends(actor)):
    with transaction() as c:return co.replace_evidence(c,user,wid,aid,eid,body)
