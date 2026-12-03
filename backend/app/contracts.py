from datetime import datetime
from pydantic import BaseModel, ConfigDict, AwareDatetime, Field, model_validator

class DTO(BaseModel):
    model_config=ConfigDict(extra='forbid')

class Interval(DTO):
    startAt: AwareDatetime
    endAt: AwareDatetime
    @model_validator(mode='after')
    def ordered(self):
        if self.startAt>=self.endAt: raise ValueError('startAt must precede endAt')
        return self

class AvailabilityUpdate(DTO):
    expectedVersion: int=Field(ge=0)
    replaceRange: Interval
    windows: list[Interval]=Field(max_length=1000)

class Confirm(DTO):
    proposalId: str=Field(min_length=1,max_length=128)
    expectedBasisToken: str=Field(min_length=1,max_length=128)
    expectedBasePlanRevisionId: str|None

class Login(DTO):
    login: str=Field(min_length=1,max_length=100)
    password: str=Field(min_length=1,max_length=200)

class RoleChange(DTO):
    role: str=Field(pattern='^(LEADER|MEMBER)$')

class DomainError(Exception):
    def __init__(self,code,status=409,details=None):
        self.code,self.status,self.details=code,status,details

def parse(t): return datetime.fromisoformat(t.replace('Z','+00:00'))
def interval(value): return (parse(value['startAt']),parse(value['endAt']))
def merge(items):
    result=[]
    for a,b in sorted(items):
        if result and a<=result[-1][1]:result[-1]=(result[-1][0],max(b,result[-1][1]))
        else:result.append((a,b))
    return result
def encoded(items):return [{'startAt':a.isoformat(),'endAt':b.isoformat()} for a,b in merge(items)]
def contains(items,a,b):return any(x<=a and b<=y for x,y in merge(items))

class AvailabilityPreview(DTO):
    mode: str=Field(pattern='^(REPEAT|COPY)$')
    sourceRange: Interval
    targetRange: Interval
    windows: list[Interval]=Field(default_factory=list,max_length=100)
    overwrite: bool=False
