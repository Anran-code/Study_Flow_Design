import uuid
from datetime import datetime,timezone
from psycopg.types.json import Jsonb
from .db import transaction
from .contracts import DomainError,interval
from .security import scope
from .validation import validate

def confirm(actor,wid,aid,key,body,fault=None):
    binding_key = Jsonb([actor, key])
    payload=body.model_dump(mode='json')
    # A committed identity binding survives failed confirmation attempts.
    with transaction() as c:
        scope(c,actor,wid,aid,True,True)
        if not c.execute('SELECT 1 FROM proposal WHERE id=%s AND assignment_id=%s',(body.proposalId,aid)).fetchone():raise DomainError('NOT_FOUND',404)
        # scope() locks the assignment, so competing retries cannot replace a binding.
        binding = c.execute("SELECT confirmations->(%s::jsonb::text) AS item FROM assignment WHERE id=%s",
                            (binding_key, aid)).fetchone()['item']
        if binding is None:
            binding = {'payload': payload, 'receipt': None}
            c.execute("UPDATE assignment SET confirmations=jsonb_set(confirmations,ARRAY[%s::jsonb::text],%s) WHERE id=%s",
                      (binding_key, Jsonb(binding), aid))
        if binding['payload']!=payload:raise DomainError('IDEMPOTENCY_KEY_REUSED')
    with transaction() as c:
        assignment=scope(c,actor,wid,aid,True,True)
        receipt = c.execute("SELECT confirmations->(%s::jsonb::text)->'receipt' AS receipt FROM assignment WHERE id=%s",
                            (binding_key, aid)).fetchone()['receipt']
        if receipt:return receipt
        p=c.execute('SELECT * FROM proposal WHERE id=%s AND assignment_id=%s',(body.proposalId,aid)).fetchone()
        if p['status']=='APPLIED':raise DomainError('ALREADY_APPLIED',409,{'revisionId':c.execute('SELECT id FROM revision WHERE proposal_id=%s',(p['id'],)).fetchone()['id']})
        if p['status']=='STALE':raise DomainError('STALE_PROPOSAL')
        if p['status']!='PENDING':raise DomainError('PROPOSAL_NOT_CONFIRMABLE')
        old=c.execute('SELECT * FROM plan_slot WHERE revision_id=%s',(assignment['current_revision_id'],)).fetchall()
        members=set(p['calendar_versions'])|{s['person_id'] for s in old}|{b.get('personId','') for b in p['blocks']}
        for member in sorted(members):c.execute('SELECT person_id FROM calendar WHERE person_id=%s FOR UPDATE',(member,)).fetchone()
        # Locks acquired; reread authoritative input.
        assignment=c.execute('SELECT input_version,current_revision_id FROM assignment WHERE id=%s',(aid,)).fetchone()
        if (p['basis_token']!=body.expectedBasisToken or p['base_revision_id']!=body.expectedBasePlanRevisionId or p['base_revision_id']!=assignment['current_revision_id'] or p['input_version']!=assignment['input_version']):raise DomainError('STALE_PROPOSAL')
        task_people={r['person_id'] for r in c.execute("SELECT DISTINCT person_id FROM task WHERE assignment_id=%s AND state<>'DONE'",(aid,)).fetchall()}
        if not task_people.issubset(set(p['calendar_versions'])):raise DomainError('CONSTRAINT_VIOLATION',422,{'violations':['INCOMPLETE_BASIS']})
        for person,version in p['calendar_versions'].items():
            r=c.execute('SELECT version FROM calendar WHERE person_id=%s',(person,)).fetchone()
            m=c.execute('SELECT 1 FROM membership WHERE workspace_id=%s AND person_id=%s',(wid,person)).fetchone()
            if not r or r['version']!=version or not m:raise DomainError('STALE_PROPOSAL')
        errors=validate(c,p,p['blocks'],old)
        if errors:raise DomainError('CONSTRAINT_VIOLATION',422,{'violations':errors})
        now=datetime.now(timezone.utc)
        states={r['id']:r['state'] for r in c.execute('SELECT id,state FROM task WHERE assignment_id=%s',(aid,)).fetchall()}
        active=[b for b in p['blocks'] if interval(b)[1]>now and states[b['taskId']]!='DONE']
        active_tasks = {b['taskId'] for b in active}
        for b in active:
            a,z=interval(b)
            if c.execute('SELECT 1 FROM reservation WHERE person_id=%s AND assignment_id<>%s AND start_at<%s AND end_at>%s',(b['personId'],aid,z,a)).fetchone():raise DomainError('SCHEDULE_CONFLICT')
        rid=str(uuid.uuid4())
        number=c.execute('SELECT coalesce(max(number),0)+1 AS n FROM revision WHERE assignment_id=%s',(aid,)).fetchone()['n']
        summary={'previousRevisionId':assignment['current_revision_id'],'blockCount':len(p['blocks'])}
        row=c.execute('INSERT INTO revision(id,assignment_id,number,proposal_id,previous_id,confirmed_by,summary) VALUES(%s,%s,%s,%s,%s,%s,%s) RETURNING confirmed_at',(rid,aid,number,p['id'],assignment['current_revision_id'],actor,Jsonb(summary))).fetchone()
        c.execute('UPDATE plan_slot SET active=false WHERE assignment_id=%s AND active',(aid,))
        if fault:fault('after_reservation_delete')
        for b in p['blocks']:
            sid=str(uuid.uuid4());a,z=interval(b)
            c.execute("""INSERT INTO plan_slot(id,revision_id,task_id,person_id,start_at,end_at,assignment_id,active)
                         VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",
                      (sid,rid,b['taskId'],b['personId'],a,z,aid,b['taskId'] in active_tasks))
        receipt={'revisionId':rid,'revisionNumber':number,'confirmedBy':actor,'confirmedAt':row['confirmed_at'].isoformat(),'changeSummary':summary}
        c.execute("""UPDATE assignment SET current_revision_id=%s,confirmations=jsonb_set(
                     confirmations,ARRAY[%s::jsonb::text,'receipt'],%s) WHERE id=%s""",
                  (rid, binding_key, Jsonb(receipt), aid))
        if fault:fault('before_outbox')
        recipients=[r['person_id'] for r in c.execute('SELECT person_id FROM membership WHERE workspace_id=%s',(wid,)).fetchall()]
        c.execute('UPDATE plan SET event_id=%s,recipients=%s WHERE revision_id=%s',
                  (str(uuid.uuid4()),Jsonb(recipients),rid))
        if fault:fault('before_commit')
    return receipt

def revisions(c,actor,wid,aid):
    a=scope(c,actor,wid,aid)
    return {'currentRevisionId':a['current_revision_id'],'revisions':c.execute('SELECT * FROM revision WHERE assignment_id=%s ORDER BY number',(aid,)).fetchall()}

def deliver_once():
    with transaction() as c:
        # Each committed version owns its recipient snapshot. A single atomic
        # publish makes all inbox entries visible; retries cannot duplicate them.
        return c.execute("""
            WITH pending AS (
                SELECT id FROM outbox WHERE delivered_at IS NULL
                ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 20
            )
            UPDATE plan SET delivered_at=now(),published_at=coalesce(published_at,now())
            FROM pending WHERE event_id=pending.id
        """).rowcount
