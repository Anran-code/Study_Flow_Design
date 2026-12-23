"""Assignment-scoped binary uploads with the same lifecycle as link evidence."""
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, Query, Request, Response
from starlette.concurrency import run_in_threadpool

from . import collaboration as co
from .collaboration_contracts import EvidenceCreate
from .contracts import DomainError
from .db import transaction
from .security import scope

LIMIT = 20 * 1024 * 1024
BASE = '/api/workspaces/{wid}/assignments/{aid}/evidence'


async def payload(request, filename):
    if request.headers.get('content-type') != 'application/octet-stream':
        raise DomainError('INVALID_UPLOAD', 415)
    if (filename in ('.', '..') or not filename.strip()
            or any(ord(ch) < 32 or ch in '/\\' for ch in filename)):
        raise DomainError('INVALID_FILENAME', 422)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > LIMIT:
            raise DomainError('FILE_TOO_LARGE', 413)
        data.extend(chunk)
    if not data:
        raise DomainError('EMPTY_FILE', 422)
    return bytes(data)


def save(user, wid, aid, filename, content, label, task_id, requirement_id, replace):
    with transaction() as c:
        scope(c, user, wid, aid, lock=True, manager=not task_id)
        if sum(bool(x) for x in (task_id, requirement_id, replace)) != 1:
            raise DomainError('INVALID_REQUEST', 422)
        eid = replace or str(uuid4())
        url = BASE.format(wid=quote(wid, safe=''), aid=quote(aid, safe='')) + '/' + quote(eid, safe='') + '/file'
        label = (label or '').strip() or None
        if replace:
            co._record_replacement(c, user, aid, eid, '替换成果')
            c.execute("UPDATE evidence SET kind='FILE',url=%s,label=%s WHERE id=%s", (url, label, eid))
        else:
            if task_id:
                task = co._load_task(c, aid, task_id)
                if task['personId'] != user:
                    co._require_manager(c, user, wid)
                requirements = task['requirementIds']
            else:
                requirements = [requirement_id]
            body = EvidenceCreate(kind='FILE', url=url, label=label,
                                  taskIds=[task_id] if task_id else [], requirementIds=requirements)
            co.create_evidence(c, user, wid, aid, body, eid)
        c.execute("""INSERT INTO evidence_file(evidence_id,filename,content) VALUES(%s,%s,%s)
                     ON CONFLICT(evidence_id) DO UPDATE SET filename=excluded.filename,content=excluded.content""",
                  (eid, filename, content))
        return co._load_evidence(c, aid, eid)


def router(actor):
    api = APIRouter(prefix=BASE)

    @api.post('/files', openapi_extra={'requestBody': {'required': True, 'content': {
        'application/octet-stream': {'schema': {'type': 'string', 'format': 'binary'}}}}})
    async def upload(request: Request, wid: str, aid: str, filename: str = Query(min_length=1, max_length=255),
                     taskId: str | None = None, requirementId: str | None = None,
                     replace: str | None = None, label: str | None = Query(default=None, max_length=200),
                     user=Depends(actor)):
        content = await payload(request, filename)
        if label and chr(0) in label:
            raise DomainError('INVALID_REQUEST', 422)
        return await run_in_threadpool(save, user, wid, aid, filename, content, label, taskId, requirementId, replace)

    @api.get('/{eid}/file', response_class=Response)
    def download(wid: str, aid: str, eid: str, user=Depends(actor)):
        with transaction() as c:
            scope(c, user, wid, aid)
            row = c.execute("""SELECT filename,content FROM evidence_file f JOIN evidence e ON e.id=f.evidence_id
                               WHERE e.id=%s AND e.assignment_id=%s""", (eid, aid)).fetchone()
            if not row:
                raise DomainError('NOT_FOUND', 404)
            return Response(bytes(row['content']), media_type='application/octet-stream', headers={
                'Content-Disposition': "attachment; filename*=UTF-8''" + quote(row['filename'], safe=''),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            })

    return api
