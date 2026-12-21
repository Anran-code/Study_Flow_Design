"""Literal executable translation of Part I's 25 cases; clock 2026-10-26 08:00 +08."""
from copy import deepcopy


def at(hour):
    h = int(hour)
    return f'2026-10-26T{h:02}:{round((hour-h)*60):02}:00+08:00'


def window(a=9,z=13):
    return {'startAt':at(a),'endAt':at(z)}


def task(tid='X',person='A',hours=1,preds=(),deadline=13):
    return {'id':tid,'person_id':person,'duration_seconds':int(hours*3600),'deadline':at(deadline),
            'predecessors':list(preds),'state':'TODO'}


def basis(tasks=None):
    return {'now':at(8),'boundary':dict(window(),source='USER_LIMIT'),'tasks':tasks or [task()],
            'calendars':{p:{'version':1,'windows':[window()],'coverage':[window()]} for p in ('A','B')},
            'busy':[],'oldBlocks':[],'keepTaskIds':[]}


def cases():
    result = {}
    def add(name,tasks=None,windows=None,busy=None):
        b = basis(tasks)
        for p,w in (windows or {}).items():
            b['calendars'][p]['windows']=[window(a,z) for a,z in w]
        b['busy']=[dict(window(a,z),personId=p) for p,a,z in (busy or [])]
        result[name]={'basis':b,'expected':'INFEASIBLE' if name.startswith('I') else 'FEASIBLE'}
        return b
    add('F01')
    add('F02',[task(),task('Y')])
    add('F03',[task(hours=2),task('Y','B',2)])
    add('F04',[task(),task('Y','B',1,['X'])])
    add('F05',[task(),task('Y','B'),task('Z','A',1,['X','Y'])])
    add('F06',[task(),task('Y','A',1,['X'])],{'A':[(9,10),(11,13)]})
    add('F07',[task(hours=2)],busy=[('A',9,10)])
    add('F08',[task(hours=2,deadline=11),task('Y')])
    add('F09',[task('W'),task('X','B',1,['W']),task('Y','A',1,['X']),task('Z','B',1,['Y'])])
    add('F10',[task(),task('Y','B'),task('Z','A',1,['X','Y']),task('W','B',1,['X','Y'])],busy=[('B',9,10)])
    add('I01',[task(hours=5)])
    add('I02',[task(hours=2),task('Y',hours=3)])
    add('I03',[task(hours=2)],{'A':[(9,10)]})
    add('I04',[task(hours=2),task('Y','B',3,['X'])])
    add('I05',[task(deadline=9.5)])
    add('I06',[task(),task('Y','B',1,['X'])],{'A':[(11,13)],'B':[(9,11)]})
    add('I07',[task(hours=2)],busy=[('A',9,12)])
    add('I08',windows={'A':[]})
    add('I09',[task(hours=2)],{'A':[(9,10),(11,12)]})
    add('I10',[task(hours=2),task('Y','B',2),task('Z','A',1,['X','Y'],11)])
    add('B01',[task(),task('Y','A',1,['X'])],{'A':[(9,11)]})
    add('B02',windows={'A':[(12,13)]})
    b=add('B03',[task(deadline=10)])
    b['calendars']['A']['windows']=[{'startAt':'2026-10-26T01:00:00Z','endAt':'2026-10-26T02:00:00Z'}]
    b=add('B04',[task(hours=2)],busy=[('A',11,13)])
    b['oldBlocks']=[dict(window(9,10),taskId='X',personId='A')]
    b=add('B05')
    b['boundary']=dict(window(9,11),source='USER_LIMIT')
    b['officialDeadline']=None
    return deepcopy(result)
