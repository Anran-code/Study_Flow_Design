import hashlib,hmac,secrets
from datetime import datetime,timezone
from .contracts import DomainError

def password_hash(password):
    salt=secrets.token_hex(16)
    value=hashlib.pbkdf2_hmac('sha256',password.encode(),salt.encode(),600000).hex()
    return f'{salt}${value}'
def password_valid(password,stored):
    salt,value=stored.split('$')
    actual=hashlib.pbkdf2_hmac('sha256',password.encode(),salt.encode(),600000).hex()
    return hmac.compare_digest(actual,value)
def token_hash(token):return hashlib.sha256(token.encode()).hexdigest()
def session_actor(c,token,csrf=None,write=False):
    row=c.execute('SELECT * FROM session WHERE token_hash=%s',(token_hash(token or ''),)).fetchone()
    if not row or row['expires_at']<=datetime.now(timezone.utc):raise DomainError('UNAUTHENTICATED',401)
    if write and not hmac.compare_digest(row['csrf'],csrf or ''):raise DomainError('CSRF_FAILED',403)
    return row['person_id']
def scope(c,actor,wid,aid=None,manager=False,lock=False,lifecycle=False):
    w=c.execute('SELECT * FROM workspace WHERE id=%s'+(' FOR UPDATE' if lock else ''),(wid,)).fetchone()
    m=c.execute('SELECT role FROM membership WHERE workspace_id=%s AND person_id=%s',(wid,actor)).fetchone()
    if not w or not m:raise DomainError('NOT_FOUND',404)
    if manager and m['role'] not in ('OWNER','LEADER'):raise DomainError('FORBIDDEN',403)
    if aid:
        query = """SELECT id,workspace_id,title,description,deadline,lifecycle,completed_by,
                          completed_at,input_version,current_revision_id,created_at
                   FROM assignment WHERE id=%s AND workspace_id=%s"""
        a = c.execute(query + (' FOR UPDATE' if lock else ''), (aid, wid)).fetchone()
        if not a:raise DomainError('NOT_FOUND',404)
        if lock and not lifecycle and a['lifecycle'] != 'ACTIVE':
            raise DomainError('ASSIGNMENT_READ_ONLY',409)
        return a
    return w
