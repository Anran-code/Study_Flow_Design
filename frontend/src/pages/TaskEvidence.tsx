import { useEffect, useState, type FormEvent } from 'react'
import { ExternalLink, Paperclip, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Evidence, Task } from '../api/types'
import { useAssignmentContext } from '../app/useAssignmentContext'
import { useAuth } from '../auth/AuthContext'

export function TaskEvidence({ task }: { task: Task }) {
  const { workspaceId, assignmentId, assignment, canConfirm } = useAssignmentContext()
  const { me } = useAuth()
  const path = collaborationApi.evidence(workspaceId, assignmentId)
  const [files, setFiles] = useState<Evidence[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api.get<{ evidence: Evidence[] }>(path, { signal: controller.signal }).then(r => {
      setFiles(r.evidence.filter(e => e.taskIds.includes(task.id)))
      setLoaded(true)
    }).catch(() => { if (!controller.signal.aborted) setError('未能加载成果，请在交付检查页核对。') })
    return () => controller.abort()
  }, [path, task.id])

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const url = String(form.get('url')).trim()
    if (!/^https?:\/\//i.test(url)) {
      setError('请使用 http 或 https 链接。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const created = await api.post<Evidence>(path, {
        url, label: String(form.get('label')).trim() || null, taskIds: [task.id], requirementIds: task.requirementIds,
      })
      setFiles(old => [created, ...old])
      setOpen(false)
    } catch {
      setError('未能确认是否保存，请在交付检查页核对后再试。')
    } finally { setBusy(false) }
  }

  return <div className="task-evidence">
    <div className="between">
      <h3><Paperclip />任务成果{loaded && '（' + files.length + '）'}</h3>
      <div className="row">
        {loaded && assignment.lifecycle==='ACTIVE' && (canConfirm || me?.personId === task.personId) && !open &&
          <button className="link" onClick={() => setOpen(true)}><Plus />添加成果</button>}
        <Link to="/delivery">交付检查 →</Link>
      </div>
    </div>
    {open && <form className="form-row" onSubmit={add}>
      <label>成果名称<input name="label" maxLength={200} placeholder="例如，最终报告" /></label>
      <label>成果链接<input required type="url" name="url" maxLength={2000} placeholder="https://" /></label>
      <button className="primary" disabled={busy}>保存成果</button>
      <button type="button" disabled={busy} onClick={() => { setOpen(false); setError('') }}>取消</button>
    </form>}
    {open && <small>成果会同时关联此任务的 {task.requirementIds.length} 条作业要求。</small>}
    {error && <p className="alert alert-error">{error}</p>}
    {files.map(e => <div key={e.id} className="row">
      <a href={e.url} rel="noreferrer" target="_blank">{e.label || e.url} <ExternalLink /></a>
      <span className={e.verifiedAt ? 'chip chip-ok' : 'chip chip-pending'}>{e.verifiedAt ? '已核验' : '待核验'}</span>
    </div>)}
  </div>
}
