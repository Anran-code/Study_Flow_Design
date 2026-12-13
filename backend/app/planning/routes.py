from fastapi import APIRouter, Depends
from .contracts import PlanningRequest
from . import service


def router(actor):
    api = APIRouter(prefix='/api/workspaces/{wid}/assignments/{aid}', tags=['planning'])
    @api.post('/planning-runs',status_code=202)
    def create(wid:str,aid:str,body:PlanningRequest,user=Depends(actor)):
        return service.create(user,wid,aid,body)
    @api.get('/planning-runs/{rid}')
    def read(wid:str,aid:str,rid:str,user=Depends(actor)):
        return service.get_run(user,wid,aid,rid)
    @api.post('/planning-runs/{rid}/cancel')
    def cancel(wid:str,aid:str,rid:str,user=Depends(actor)):
        return service.get_run(user,wid,aid,rid,cancel=True)
    @api.get('/plan-proposals')
    def listing(wid:str,aid:str,user=Depends(actor)):
        return service.proposals(user,wid,aid)
    @api.get('/plan-proposals/{pid}')
    def detail(wid:str,aid:str,pid:str,user=Depends(actor)):
        return service.proposals(user,wid,aid,pid)
    @api.post('/plan-proposals/{pid}/withdraw')
    def withdraw(wid:str,aid:str,pid:str,user=Depends(actor)):
        return service.proposals(user,wid,aid,pid,withdraw=True)
    return api
