"""Account setup, membership and assignment lifecycle."""
import secrets
from fastapi import APIRouter, Depends, Request
from pydantic import Field
from .contracts import DTO, DomainError
from .db import transaction
from .security import scope, password_hash, password_valid, token_hash
from .collaboration import coverage


class Account(DTO):
    login: str = Field(pattern=r'^[A-Za-z0-9_-]{3,32}$')
    password: str = Field(min_length=12, max_length=200)


class Recover(Account):
    code: str = Field(min_length=1, max_length=128)


class Change(DTO):
    current: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=12, max_length=200)


class Transition(DTO):
    state: str = Field(pattern='^(ACTIVE|COMPLETED|ARCHIVED)$')
    reason: str = Field(default='', max_length=500)


def rotate(c, pid):
    code = secrets.token_urlsafe(24)
    c.execute("""INSERT INTO account_recovery VALUES(%s,%s)
                 ON CONFLICT(person_id) DO UPDATE SET code_hash=excluded.code_hash""",
              (pid, token_hash(code)))
    return {'code': code}


def same_origin(request):
    origin = request.headers.get('origin')
    if origin and origin != str(request.base_url).rstrip('/'):
        raise DomainError('CSRF_FAILED',403)


def router(actor):
    api = APIRouter(prefix='/api')

    @api.post('/auth/register', status_code=201)
    def register(body: Account, request: Request):
        same_origin(request)
        with transaction() as c:
            row = c.execute("""INSERT INTO person(id,login,password_hash) VALUES(%s,%s,%s)
                               ON CONFLICT DO NOTHING RETURNING id""",
                            (body.login,body.login,password_hash(body.password))).fetchone()
            if not row:
                raise DomainError('LOGIN_TAKEN',409)
            c.execute('INSERT INTO calendar(person_id) VALUES(%s)',(body.login,))
            return rotate(c,body.login)

    @api.post('/auth/recover')
    def recover(body: Recover, request: Request):
        same_origin(request)
        with transaction() as c:
            row = c.execute("""SELECT id FROM person JOIN account_recovery ON person_id=id
                               WHERE login=%s AND code_hash=%s FOR UPDATE""",
                            (body.login,token_hash(body.code))).fetchone()
            if not row:
                raise DomainError('INVALID_RECOVERY',403)
            c.execute('UPDATE person SET password_hash=%s WHERE id=%s',(password_hash(body.password),row['id']))
            c.execute('DELETE FROM session WHERE person_id=%s',(row['id'],))
            return rotate(c,row['id'])

    @api.post('/auth/password')
    def change(body: Change, user=Depends(actor)):
        with transaction() as c:
            old = c.execute('SELECT password_hash FROM person WHERE id=%s FOR UPDATE',(user,)).fetchone()
            if not password_valid(body.current, old['password_hash']):
                raise DomainError('INVALID_PASSWORD',403)
            c.execute('UPDATE person SET password_hash=%s WHERE id=%s',(password_hash(body.password),user))
            c.execute('DELETE FROM session WHERE person_id=%s',(user,))
            return rotate(c,user)

    @api.delete('/workspaces/{wid}/members/{pid}')
    def leave(wid:str,pid:str,user=Depends(actor)):
        with transaction() as c:
            w = scope(c,user,wid,manager=pid!=user,lock=True)
            row = c.execute('SELECT role FROM membership WHERE workspace_id=%s AND person_id=%s',(wid,pid)).fetchone()
            if w['kind']!='GROUP' or not row or row['role']!='MEMBER':
                raise DomainError('LEADER_TRANSFER_REQUIRED',409)
            if c.execute("""SELECT 1 FROM task t JOIN assignment a ON a.id=t.assignment_id
                           WHERE a.workspace_id=%s AND t.person_id=%s AND t.state<>'DONE'""",(wid,pid)).fetchone():
                raise DomainError('UNFINISHED_TASKS',409)
            c.execute('DELETE FROM membership WHERE workspace_id=%s AND person_id=%s',(wid,pid))
            c.execute("UPDATE assignment SET input_version=input_version+1 WHERE workspace_id=%s AND lifecycle='ACTIVE'",(wid,))
            c.execute("UPDATE assignment SET scheduling_preferences=scheduling_preferences-%s::text WHERE workspace_id=%s",(pid,wid))
            return {'removed':True}

    @api.post('/workspaces/{wid}/assignments/{aid}/lifecycle')
    def transition(wid:str,aid:str,body:Transition,user=Depends(actor)):
        with transaction() as c:
            a = scope(c,user,wid,aid,manager=True,lock=True,lifecycle=True)
            current, target = a['lifecycle'],body.state
            allowed = {'ACTIVE':['COMPLETED'],'COMPLETED':['ARCHIVED','ACTIVE'],'ARCHIVED':['ACTIVE']}
            if target not in allowed[current] or (target=='ACTIVE' and not body.reason.strip()):
                raise DomainError('INVALID_TRANSITION',409)
            if target=='COMPLETED':
                tasks = c.execute('SELECT state FROM task WHERE assignment_id=%s',(aid,)).fetchall()
                items = coverage(c,user,wid,aid)['requirements']
                if not tasks or any(t['state']!='DONE' for t in tasks) or not items or any(
                        not i['confirmed'] or i['status']!='COVERED' for i in items):
                    raise DomainError('DELIVERY_INCOMPLETE',409)
                c.execute('UPDATE assignment SET completed_at=now(),completed_by=%s WHERE id=%s',(user,aid))
                c.execute('DELETE FROM workspace_invitation WHERE assignment_id=%s',(aid,))
                c.execute('DELETE FROM reservation WHERE assignment_id=%s',(aid,))
            if target=='ACTIVE':
                c.execute('UPDATE assignment SET completed_at=NULL,completed_by=NULL WHERE id=%s',(aid,))
            c.execute('UPDATE assignment SET lifecycle=%s,input_version=input_version+1 WHERE id=%s',(target,aid))
            c.execute('INSERT INTO work_event(assignment_id,actor_id,action,reason) VALUES(%s,%s,%s,%s)',
                      (aid,user,target,body.reason.strip()))
            return {'state':target}

    @api.get('/workspaces/{wid}/assignments/{aid}/events')
    def events(wid:str,aid:str,user=Depends(actor)):
        with transaction() as c:
            scope(c,user,wid,aid)
            return c.execute('SELECT * FROM work_event WHERE assignment_id=%s ORDER BY id DESC',(aid,)).fetchall()

    return api
