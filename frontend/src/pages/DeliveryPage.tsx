import { useCallback, useEffect, useState } from 'react'
import { CircleCheck, CircleDashed, CircleAlert, ExternalLink, Paperclip } from 'lucide-react'
import { Link } from 'react-router-dom'
import { canManage } from '../auth/AuthContext'
import { ApiError, api } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Evidence, Task } from '../api/types'
import { formatShanghai } from '../lib/time'
import { useAssignmentContext } from '../app/useAssignmentContext'

/**
 * 交付完整性检查 (D-01).
 *
 * Requirement -> task -> evidence index. COVERED means a verified evidence item
 * is linked; it never claims the content itself is acceptable (BR-11).
 */
interface CoverageItem {
  requirementId: string
  text: string
  confirmed: boolean
  taskIds: string[]
  evidenceIds: string[]
  status: 'MISSING' | 'UNVERIFIED' | 'COVERED'
}

interface CoverageResponse {
  requirements: CoverageItem[]
  summary: { total: number; missing: number; unverified: number; covered: number }
}

const STATUS_LABEL = {
  MISSING: '缺少证据',
  UNVERIFIED: '待核验',
  COVERED: '已核验',
} as const

export function DeliveryPage() {
  const { workspaceId, assignmentId, role, assignment } = useAssignmentContext()
  const writable = assignment.lifecycle === 'ACTIVE'
  const [filter, setFilter] = useState<CoverageItem['status'] | null>(null)
  const [picked, setPicked] = useState('')
  const [tasks, setTasks] = useState<Task[]>([])
  const [coverage, setCoverage] = useState<CoverageResponse | null>(null)
  const [evidence, setEvidence] = useState<Evidence[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [c, e, t] = await Promise.all([
        api.get<CoverageResponse>(collaborationApi.coverage(workspaceId, assignmentId)),
        api.get<{ evidence: Evidence[] }>(collaborationApi.evidence(workspaceId, assignmentId)),
        api.get<{ tasks: Task[] }>(collaborationApi.tasks(workspaceId, assignmentId)),
      ])
      setTasks(t.tasks)
      setCoverage(c)
      setEvidence(e.evidence)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? `加载失败（${err.code}）` : '加载失败')
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    void load()
  }, [load])

  async function supplement(requirementId:string){
    const url=prompt('为这项要求补交成果链接')?.trim()
    if(!url)return
    if(!/^https?:[/][/]/i.test(url))return setError('请填写 HTTP 或 HTTPS 链接。')
    setBusy(true)
    try{
      await api.post(collaborationApi.evidence(workspaceId,assignmentId),{url,requirementIds:[requirementId]})
      await load()
    }catch{setError('补交失败，请刷新后重试。')}finally{setBusy(false)}
  }

  async function correct(item:Evidence,remove=false){
    const path=collaborationApi.evidence(workspaceId,assignmentId)+'/'+item.id
    setBusy(true)
    try{
      if(remove){
        if(!confirm('移除成果「'+(item.label||item.url)+'」？')) return
        await api.del(path)
      }else{
        const url=prompt('替换成果链接',item.url)?.trim()
        if(!url)return
        if(!/^https?:[/][/]/i.test(url))return setError('请输入 HTTP 或 HTTPS 链接。')
        const label=prompt('成果名称',item.label||'')
        if(label===null)return
        await api.patch(path,{url,label})
      }
      await load()
    }catch{setError('请刷新后重试。已核验的材料需先撤销核验。')}finally{setBusy(false)}
  }

  async function toggleVerify(item: Evidence) {
    setBusy(true)
    try {
      await api.post(collaborationApi.evidenceItem(workspaceId, assignmentId, item.id) + '/verification', {
        verified: item.verifiedAt === null,
      })
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? `操作失败（${err.code}）` : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const rows = coverage?.requirements.filter(item => !filter || item.status === filter) ?? []
  const selected = rows.find(item => item.requirementId === picked)
  const materials = selected ? evidence.filter(e => selected.evidenceIds.includes(e.id)) : evidence
  const summary = coverage?.summary

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>交付完整性检查</h1>
          <p className="muted">选一条要求查看任务和证据。已核验只表示检查过材料，不代表内容达标。</p>
        </div>
      </header>
      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {summary && <section className="card coverage">
        <div className="between"><h2>要求覆盖情况</h2><strong>{summary.covered} / {summary.total} 已核验</strong></div>
        <div className="distribution" aria-hidden="true">
          <i style={{ flex: summary.covered }} /><i style={{ flex: summary.unverified }} /><i style={{ flex: summary.missing }} />
        </div>
        <div className="row filters">
          <button aria-pressed={!filter} onClick={() => { setFilter(null); setPicked('') }}>全部 {summary.total}</button>
          {(['MISSING', 'UNVERIFIED', 'COVERED'] as const).map(state =>
            <button key={state} aria-pressed={filter === state} onClick={() => { setFilter(state); setPicked('') }}>
              <i className={state} />{STATUS_LABEL[state]} {state === 'MISSING' ? summary.missing : state === 'COVERED' ? summary.covered : summary.unverified}
            </button>
          )}
        </div>
        {!summary.total && <Link to="/requirements">还没有要求，去添加要求 →</Link>}
        {!!summary.total && !rows.length && <p className="muted">没有符合筛选条件的要求。</p>}
        {rows.map(item => {
          const chosen = selected === item
          const Icon = item.status === 'COVERED' ? CircleCheck : item.status === 'UNVERIFIED' ? CircleDashed : CircleAlert
          return <button key={item.requirementId} className="check-row" aria-pressed={chosen} onClick={() => setPicked(chosen ? '' : item.requirementId)}>
            <Icon className={item.status} />
            <div><strong>{item.text}</strong><small>
              {item.taskIds.length ? '关联任务　' + item.taskIds.map(id => tasks.find(t => t.id === id)?.title || '未命名任务').join('、') : '无关联任务'}
            </small></div>
            <span className="paper"><Paperclip />{item.evidenceIds.length}</span>
            <span className={'chip chip-' + (item.status === 'COVERED' ? 'ok' : item.status === 'UNVERIFIED' ? 'pending' : 'none')}>
              {STATUS_LABEL[item.status]}
            </span>
          </button>
        })}
      </section>}

      {coverage && <section className="card evidence">
        <div className="between">
          <h2><Paperclip />{selected ? '关联证据' : '全部证据'}（{materials.length}）</h2>
          {selected && writable && canManage(role) && <button disabled={busy} onClick={()=>supplement(selected.requirementId)}>补交成果</button>}
          {selected && <button className="link"  onClick={() => setPicked('')}>显示全部</button>}
        </div>
        {selected && <p className="muted">{selected.text}</p>}
        {!materials.length && <p className="notice">{selected ? '缺少证据，请联系对应任务负责人补充材料。' : '暂无证据。'}</p>}
        {materials.map(e => <div className="check-row" key={e.id}>
          <div>
            <a href={e.url} target="_blank" rel="noreferrer">{e.label || e.url} <ExternalLink size={15} /></a>
            <small>{e.verifiedAt ? '已核验 · ' + e.verifiedBy + ' · ' + formatShanghai(e.verifiedAt) : '未核验'}</small>
          </div>
          {writable && canManage(role) && !e.verifiedAt && <div className="row">
            <button disabled={busy} onClick={()=>correct(e)}>替换</button>
            <button disabled={busy} onClick={()=>correct(e,true)}>移除</button>
          </div>}
          {writable && canManage(role) && <button className={e.verifiedAt ? 'quiet' : 'primary'} onClick={() => toggleVerify(e)} disabled={busy}>
            {e.verifiedAt ? '撤销核验' : '标记为已核验'}
          </button>}
        </div>)}
      </section>}
    </div>
  )
}
