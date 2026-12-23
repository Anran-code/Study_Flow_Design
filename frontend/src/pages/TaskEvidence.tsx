import { useEffect, useState } from 'react'
import { EvidenceForm, EvidenceLink } from './EvidenceForm'
import { Paperclip, Plus } from 'lucide-react'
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

  return <div className="task-evidence">
    <div className="between">
      <h3><Paperclip />任务成果{loaded && '（' + files.length + '）'}</h3>
      <div className="row">
        {loaded && assignment.lifecycle==='ACTIVE' && (canConfirm || me?.personId === task.personId) && !open &&
          <button className="link" onClick={() => setOpen(true)}><Plus />添加成果</button>}
        <Link to="/delivery">交付检查 →</Link>
      </div>
    </div>
    {open && <EvidenceForm target={{ task }} close={() => setOpen(false)}
      saved={item => { setFiles(old => [item, ...old]); setOpen(false) }} />}
    {open && <small>成果会同时关联此任务的 {task.requirementIds.length} 条作业要求。</small>}
    {error && <p className="alert alert-error">{error}</p>}
    {files.map(e => <div key={e.id} className="row">
      <EvidenceLink item={e} />
      <span className={e.verifiedAt ? 'chip chip-ok' : 'chip chip-pending'}>{e.verifiedAt ? '已核验' : '待核验'}</span>
    </div>)}
  </div>
}
