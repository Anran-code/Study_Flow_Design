from psycopg.types.json import Jsonb
from .contracts import DomainError,interval,merge,encoded,contains

def read(c,actor):
    row=c.execute('SELECT * FROM calendar WHERE person_id=%s',(actor,)).fetchone()
    return {'personId':actor,'availabilityVersion':row['version'],'windows':row['windows'],'coverage':row['coverage']}

def update(c,actor,body):
    row=c.execute('SELECT * FROM calendar WHERE person_id=%s FOR UPDATE',(actor,)).fetchone()
    if row['version']!=body.expectedVersion:raise DomainError('AVAILABILITY_VERSION_CONFLICT')
    a,b=body.replaceRange.startAt,body.replaceRange.endAt
    new=[(x.startAt,x.endAt) for x in body.windows]
    if (b-a).days>366 or any(x<a or y>b for x,y in new):raise DomainError('INVALID_AVAILABILITY',422)
    windows=[]
    for x,y in map(interval,row['windows']):
        if y<=a or x>=b:windows.append((x,y))
        else:
            if x<a:windows.append((x,a))
            if y>b:windows.append((b,y))
    windows=encoded(windows+new)
    coverage=encoded(list(map(interval,row['coverage']))+[(a,b)])
    changed=windows!=row['windows'] or coverage!=row['coverage']
    if changed:c.execute('UPDATE calendar SET version=version+1,windows=%s,coverage=%s WHERE person_id=%s',(Jsonb(windows),Jsonb(coverage),actor))
    affected=[]
    for slot in c.execute('SELECT * FROM reservation WHERE person_id=%s',(actor,)).fetchall():
        if not contains(list(map(interval,windows)),slot['start_at'],slot['end_at']):
            affected.append({'assignmentId':slot['assignment_id'],'startAt':slot['start_at'].isoformat(),'endAt':slot['end_at'].isoformat()})
    return {**read(c,actor),'affectedReservations':affected,'changed':changed}

def preview(c,actor,body):
    from datetime import timedelta
    current=read(c,actor)
    source_a,source_b=body.sourceRange.startAt,body.sourceRange.endAt
    a,b=body.targetRange.startAt,body.targetRange.endAt
    if source_b-source_a!=timedelta(days=7) or b-a>timedelta(days=366):raise DomainError('INVALID_PREVIEW_RANGE',422)
    if body.mode=='COPY':
        if not contains(list(map(interval,current['coverage'])),source_a,source_b):raise DomainError('SOURCE_COVERAGE_INCOMPLETE',422)
        template=[(max(x,source_a),min(y,source_b)) for x,y in map(interval,current['windows']) if x<source_b and y>source_a]
    else:
        template=[(w.startAt,w.endAt) for w in body.windows]
        if any(x<source_a or y>source_b for x,y in template):raise DomainError('INVALID_AVAILABILITY',422)
    candidates=[];offset=a-source_a
    while source_a+offset<b:
        candidates.extend((max(a,x+offset),min(b,y+offset)) for x,y in template if x+offset<b and y+offset>a)
        offset+=timedelta(days=7)
    if not body.overwrite:
        # Retain all existing confirmed ranges, including explicit no-time ranges.
        for x,y in map(interval,current['coverage']):
            remaining=[]
            for l,r in candidates:
                if r<=x or l>=y:remaining.append((l,r))
                else:
                    if l<x:remaining.append((l,x))
                    if r>y:remaining.append((y,r))
            candidates=remaining
        candidates.extend((max(x,a),min(y,b)) for x,y in map(interval,current['windows']) if x<b and y>a)
    return {'expectedVersion':current['availabilityVersion'],'replaceRange':body.targetRange.model_dump(mode='json'),'windows':encoded(candidates),'requiresConfirmation':True}
