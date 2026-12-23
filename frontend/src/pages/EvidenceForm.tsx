import { useState, type FormEvent } from 'react'
import { Download, ExternalLink } from 'lucide-react'
import { api, ApiError } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Evidence, Task } from '../api/types'
import { useAssignmentContext } from '../app/useAssignmentContext'

type Target = { task: Task } | { requirementId: string } | { replace: Evidence }

export function EvidenceForm({ target, saved, close }: {
  target: Target
  saved: (e: Evidence) => void
  close: () => void
}) {
  const { workspaceId, assignmentId } = useAssignmentContext()
  const path = collaborationApi.evidence(workspaceId, assignmentId)
  const old = 'replace' in target ? target.replace : undefined
  const [local, setLocal] = useState(!!old?.filename)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const label = String(data.get('label') || '').trim()
    const file = data.get('file')
    const url = String(data.get('url') || '').trim()
    if (local) {
      if (!(file instanceof File) || !file.size) return setError('请选择非空文件。')
      if (file.size > 20 * 1024 * 1024) return setError('单个文件不能超过 20 MB。')
    } else if (!/^https?:[/][/]/i.test(url)) {
      return setError('请填写 HTTP 或 HTTPS 链接，或切换到本地文件。')
    }
    setBusy(true)
    setError('')
    try {
      let result: Evidence
      if (file instanceof File) {
        const params = new URLSearchParams({ filename: file.name, label })
        if ('task' in target) params.set('taskId', target.task.id)
        else if ('replace' in target) params.set('replace', target.replace.id)
        else params.set('requirementId', target.requirementId)
        result = await api.post<Evidence>(path + '/files?' + params, file)
      } else if ('replace' in target) {
        result = await api.patch<Evidence>(path + '/' + target.replace.id, { url, label: label || null })
      } else {
        const links = 'task' in target
          ? { taskIds: [target.task.id], requirementIds: target.task.requirementIds }
          : { requirementIds: [target.requirementId] }
        result = await api.post<Evidence>(path, { url, label: label || null, ...links })
      }
      saved(result)
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0
      setError(status === 413 ? '单个文件不能超过 20 MB。'
        : status === 409 ? '请检查作业是否已结束，已核验的成果需先撤销核验。'
        : status === 403 ? '当前账号没有提交权限，请核对任务负责人。'
        : '保存未确认，请刷新核对后重试。')
    } finally { setBusy(false) }
  }

  return <form className="evidence-form" onSubmit={submit}>
    <div className="row" role="group" aria-label="成果类型">
      {[false, true].map(flag => <button key={String(flag)} type="button" disabled={busy}
        aria-pressed={local === flag} className={local === flag ? 'primary' : ''}
        onClick={() => { setLocal(flag); setError('') }}>{flag ? '本地文件' : '网页链接'}</button>)}
    </div>
    <label>成果名称<input name="label" maxLength={200} disabled={busy} defaultValue={old?.label || ''}
      placeholder={local ? '可选，默认显示文件名' : '例如，最终报告'} /></label>
    {local ? <label>选择文件<input key="file" required disabled={busy} type="file" name="file" />
      <small>单个文件最多 20 MB。保存后小组成员可下载，多个文件请分次添加。</small></label>
      : <label>成果链接<input key="url" required disabled={busy} type="url" name="url" maxLength={2000}
        defaultValue={old && !old.filename ? old.url : ''} placeholder="https://" /></label>}
    {old && <small>保存后会替换原成果，保留关联的任务和要求。</small>}
    {error && <p role="alert" className="alert alert-error">{error}</p>}
    <div className="row">
      <button className="primary" disabled={busy}>{busy ? (local ? '上传中…' : '保存中…') : '保存成果'}</button>
      <button type="button" disabled={busy} onClick={close}>取消</button>
    </div>
  </form>
}

export function EvidenceLink({ item }: { item: Evidence }) {
  const { workspaceId, assignmentId } = useAssignmentContext()
  const [busy, setBusy] = useState(false)
  if (!item.filename) return <a href={item.url} target="_blank" rel="noreferrer">
    {item.label || item.url} <ExternalLink size={15} /></a>

  async function download() {
    setBusy(true)
    try {
      const blob = await api.download(collaborationApi.evidenceItem(workspaceId, assignmentId, item.id) + '/file')
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = item.filename!
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(a.href), 60000)
    } catch { window.alert('下载失败，请刷新页面，确认文件仍存在且账号有权访问。') }
    finally { setBusy(false) }
  }

  const size = item.fileSize || 0
  return <div className="evidence-download">
    <button type="button" className="link" onClick={download} disabled={busy}>
      <Download size={16} />{busy ? '下载中…' : '下载'} {item.label || item.filename}
    </button>
    <small>{item.label && item.filename+' · '}{size < 1024 ? size+' B' : (size/1024).toFixed(1)+' KB'}</small>
  </div>
}
