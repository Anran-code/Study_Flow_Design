"""Insert isolated demo data only in an empty database. Does not reset existing data."""
import os,secrets
from datetime import datetime,timedelta,timezone
from psycopg.types.json import Jsonb
from backend.app.db import transaction,migrate
from backend.app.security import password_hash

def seed(password):
    with transaction() as c:
        if c.execute('SELECT 1 FROM person LIMIT 1').fetchone():raise RuntimeError('Seed requires empty database; no existing data is changed')
        for p in ('yong','dong','li'):
            c.execute('INSERT INTO person VALUES(%s,%s,%s)',(p,p,password_hash(password)))
            c.execute('INSERT INTO calendar(person_id) VALUES(%s)',(p,))
        for w,leader in [('group-a','yong'),('group-b','dong')]:
            c.execute("INSERT INTO workspace VALUES(%s,'GROUP')",(w,))
            for p in ('yong','dong','li'):
                c.execute('INSERT INTO membership VALUES(%s,%s,%s)',(w,p,'LEADER' if p==leader else 'MEMBER'))
            c.execute('INSERT INTO assignment(id,workspace_id) VALUES(%s,%s)',(w+'-assignment',w))
        start=(datetime.now(timezone.utc)+timedelta(days=2)).replace(hour=9,minute=0,second=0,microsecond=0)
        end=start+timedelta(hours=4)
        windows=[{'startAt':start.isoformat(),'endAt':end.isoformat()}]
        c.execute('UPDATE calendar SET version=1,windows=%s,coverage=%s',(Jsonb(windows),Jsonb(windows)))
        for group in ('group-a','group-b'):
            aid=group+'-assignment';tid=group+'-task';pid=group+'-proposal'
            c.execute('INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline) VALUES(%s,%s,%s,3600,%s)',(tid,aid,'li',end))
            block={'taskId':tid,'personId':'li','startAt':start.isoformat(),'endAt':(start+timedelta(hours=1)).isoformat()}
            c.execute('INSERT INTO proposal(id,assignment_id,basis_token,input_version,calendar_versions,blocks,boundary) VALUES(%s,%s,%s,1,%s,%s,%s)',(pid,aid,'demo-basis',Jsonb({'li':1}),Jsonb([block]),Jsonb(windows[0])))
if __name__=='__main__':
    password=os.environ.get('STUDYFLOW_DEMO_PASSWORD')
    if not password or len(password)<12:raise RuntimeError('Set STUDYFLOW_DEMO_PASSWORD (12+ chars); it is never committed or printed')
    migrate();seed(password)
    print('Demo users yong/dong/li created. Proposals are explicit fixtures, NOT solver output.')
