import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, Check, Circle, CircleCheck, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Meter } from '../app/Shared'
import { canManage } from '../auth/AuthContext'
import { ApiError, api } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Requirement } from '../api/types'
import { useAssignmentContext } from '../app/useAssignmentContext'

/**
 * 作业要求确认 (D-01).
 *
 * A requirement keeps its origin and stays unconfirmed until someone with
 * authority confirms it. Only confirmed requirements are formal planning input
 * (BR-02), so the list shows both and never hides the difference.
 */
export function RequirementsPage() {
  const { workspaceId, assignmentId, role, assignment } = useAssignmentContext()
  const writable = assignment.lifecycle === 'ACTIVE'
  const [onlyPending, setOnlyPending] = useState(false)
  const [ready, setReady] = useState(false)
  const [requirements, setRequirements] = useState<Requirement[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [source, setSource] = useState<'ORIGINAL' | 'USER_SUPPLEMENT'>('USER_SUPPLEMENT')
  const [origin, setOrigin] = useState('')

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ requirements: Requirement[] }>(
        collaborationApi.requirements(workspaceId, assignmentId),
      )
      setRequirements(result.requirements)
      setReady(true)
      setError(null)
    } catch (err) {
      setError(describe(err))
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    void load()
  }, [load])

  async function onCreate() {
    if (!text.trim()) {
      setError('请填写要求内容')
      return
    }
    if (source === 'ORIGINAL' && !origin.trim()) {
      setError('来自原文的要求必须填写出处，否则无法追溯')
      return
    }
    setBusy(true)
    try {
      await api.post(collaborationApi.requirements(workspaceId, assignmentId), {
        text: text.trim(),
        source,
        origin: source === 'ORIGINAL' ? origin.trim() : null,
      })
      setText('')
      setOrigin('')
      await load()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  async function revise(item:Requirement, remove=false) {
    const base=collaborationApi.requirements(workspaceId,assignmentId)
    setBusy(true)
    try{
      if(remove){
        const {tasks}=await api.get<{tasks:{title:string;requirementIds:string[]}[]}>(collaborationApi.tasks(workspaceId,assignmentId))
        const links=tasks.filter(t=>t.requirementIds.includes(item.id))
        if(links.length) return setError('请先解除任务关联：'+links.map(t=>t.title).join('、'))
        if(!confirm('确定删除要求「'+item.text+'」？')) return
        await api.del(base+'/'+item.id)
      }else{
        const text=prompt('修改后请重新确认要求',item.text)?.trim()
        if(!text)return
        const origin=item.source==='ORIGINAL'?prompt('原文出处',item.origin||'')?.trim():undefined
        if(item.source==='ORIGINAL'&&!origin)return
        await api.patch(base+'/'+item.id,{text,origin})
      }
      await load()
    }catch(err){setError(describe(err))}finally{setBusy(false)}
  }

  async function onToggleConfirm(req: Requirement) {
    setBusy(true)
    try {
      await api.post(collaborationApi.requirement(workspaceId, assignmentId, req.id) + '/confirmation', {
        confirmed: !req.confirmed,
      })
      await load()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  const confirmed = requirements.filter((r) => r.confirmed).length

  const pending = requirements.length - confirmed
  const visible = requirements.filter(r => !onlyPending || !r.confirmed)
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>作业要求确认</h1>
          <p className="muted">把作业拆成可检查的要求。管理者全部确认后，小组才能生成或重排草案。</p>
        </div>
        <Link className="step-link" to="/tasks">拆分任务 <ArrowRight /></Link>
      </header>

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {ready && <section className="card checklist">
        <div className="toolbar">
          <h2>要求清单</h2>
          <label className="toggle"><input type="checkbox" checked={onlyPending} onChange={e => setOnlyPending(e.target.checked)} />只看待确认</label>
          <div className="progress"><Meter done={confirmed} total={requirements.length} />已确认 {confirmed} / {requirements.length}</div>
        </div>
        {pending > 0 && <div className="alert alert-warn" role="status">
          还有 {pending} 项要求待确认。{writable && canManage(role) ? '请核对后逐项确认。' : '请联系管理者确认。'}已有正式计划不受影响。
        </div>}
        {!visible.length && <p className="muted">{onlyPending ? '没有待确认的要求。' : '还没有要求，请在下方添加。'}</p>}
        {visible.map(r => <div className="check-row" key={r.id}>
          {r.confirmed ? <CircleCheck className="ok" /> : <Circle className="muted" />}
          <div><strong>{r.text}</strong>
            <small>{r.source === 'ORIGINAL' ? '原文 · ' + r.origin : '用户补充'} · {r.confirmed ? '已确认' : '待确认'}</small>
          </div>
          {writable && canManage(role) && !r.confirmed && <div className="row">
            <button disabled={busy} onClick={()=>revise(r)}>编辑</button>
            <button disabled={busy} onClick={()=>revise(r,true)}>删除</button>
          </div>}
          {writable && canManage(role) && <button className={r.confirmed ? 'quiet' : 'primary'} disabled={busy} onClick={() => onToggleConfirm(r)}>
            {r.confirmed ? '取消确认' : <><Check />确认</>}
          </button>}
        </div>)}
      </section>}

      {writable && <section className="card add-req">
        <h2><Plus />新增要求</h2>
        <div className="form-row">
          <label className="requirement-text">
            要求内容
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="例如：提交不少于 3000 字的报告" />
          </label>
          <label>
            来源
            <select value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
              <option value="USER_SUPPLEMENT">用户补充</option>
              <option value="ORIGINAL">来自原文</option>
            </select>
          </label>
          {source === 'ORIGINAL' && (
            <label>
              出处
              <input value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="例如：作业说明第 2 段" />
            </label>
          )}
          <button className="primary" onClick={onCreate} disabled={busy}>
            {busy ? '保存中…' : '添加要求'}
          </button>
        </div>
      </section>}
    </div>
  )
}

function describe(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败'
  if (err.code === 'FORBIDDEN') return '只有小组管理者可以确认要求。'
  if (err.code === 'REQUIREMENT_CONFIRMED') return '请先取消确认再修改。'
  if (err.code === 'REQUIREMENT_IN_USE') return '任务或成果仍在引用这条要求，请先解除关联。'
  if (err.isAmbiguous) return '请求没有收到响应，请刷新确认是否已保存。'
  return `操作失败（${err.code}）`
}
