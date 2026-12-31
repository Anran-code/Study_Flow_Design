import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRight, CalendarDays, Check, Clock3, List, Plus, Workflow, PencilLine } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { Dialog, Meter, Person } from '../app/Shared'
import { stagesFor, TaskGraph, TaskStatus } from './TaskGraph'
import { ApiError, api } from '../api/client'
import { collaborationApi, feedbackApi } from '../api/endpoints'
import type { ProgressImpact, Requirement, Task, TaskState } from '../api/types'
import { canManage, useAuth } from '../auth/AuthContext'
import { addDays, formatDuration, formatShanghai, todayShanghai, toShanghaiInput } from '../lib/time'
import { progressSummary } from '../lib/feedback'
import { taskTime } from './Collection'
import { TaskEvidence } from './TaskEvidence'
import { ProgressImpactPanel, ProgressReportForm } from './ProgressFeedback'
import { useAssignmentContext } from '../app/useAssignmentContext'

/**
 * 任务与依赖 (D-01).
 *
 * The server rejects cycles, cross-assignment dependencies and illegal state
 * transitions; this page shows the result instead of guessing. Acceptance
 * (REVIEW -> DONE) is a manager action, so the button is hidden for members but
 * the server is what actually enforces it.
 */
const NEXT_STATE: Record<TaskState, TaskState | null> = {
  TODO: 'IN_PROGRESS',
  IN_PROGRESS: 'REVIEW',
  REVIEW: 'DONE',
  DONE: null,
}

export function TasksPage() {
  const { workspaceId, assignmentId, role, assignment: project } = useAssignmentContext()
  const { me } = useAuth()
  const location = useLocation()
  const [picked, setPicked] = useState<string>(location.state?.taskId ?? '')
  const [list, setList] = useState(false)
  const [mine, setMine] = useState(false)
  const [ready, setReady] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [requirements, setRequirements] = useState<Requirement[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [initial, modify] = useState<Task>()
  const [history, setHistory] = useState<{id:number;task_id:string;actor_id:string;action:string;reason:string;created_at:string}[]>([])
  const [impact, setImpact] = useState<ProgressImpact | null>(null)
  const [taskInputVersion, setTaskInputVersion] = useState(0)
  const [progressOpen, setProgressOpen] = useState(false)
  const [progressNotice, setProgressNotice] = useState('')
  const root = collaborationApi.tasks(workspaceId,assignmentId)
  const eventsUrl = '/api/workspaces/'+workspaceId+'/assignments/'+assignmentId+'/events'
  const [showForm, setShowForm] = useState(Boolean(location.state?.create))

  const load = useCallback(async () => {
    try {
      const [t, r, events, pi] = await Promise.all([
        api.get<{ tasks: Task[]; inputVersion: number }>(collaborationApi.tasks(workspaceId, assignmentId)),
        api.get<{ requirements: Requirement[] }>(collaborationApi.requirements(workspaceId, assignmentId)),
        api.get<typeof history>(eventsUrl),
        api.get<ProgressImpact>(feedbackApi.progressImpact(workspaceId, assignmentId)).catch(() => null),
      ])
      setHistory(events)
      setTasks(t.tasks.map((task, i) => task.title ? task : { ...task, title: '未命名任务 ' + (i + 1) }))
      setReady(true)
      setRequirements(r.requirements)
      if (pi) { setImpact(pi); setTaskInputVersion(pi.inputVersion) }
      else if (typeof t.inputVersion === 'number') setTaskInputVersion(t.inputVersion)
      setError(null)
    } catch (err) {
      setError(describe(err))
    }
  }, [workspaceId, assignmentId, eventsUrl])

  useEffect(() => {
    void load()
  }, [load])

  async function saveDuration(task: Task, hours: number) {
    const durationSeconds = Math.round(hours * 3600)
    if (durationSeconds < 1 || durationSeconds > 86400 || !Number.isFinite(durationSeconds)) {
      setError('请输入 1 秒到 24 小时之间的工时。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (durationSeconds !== task.durationSeconds) {
        await api.patch(collaborationApi.task(workspaceId, assignmentId, task.id), { durationSeconds })
        await load()
      }
      setEditing(null)
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  async function changeTask(task:Task, remove=false) {
    if(remove && successors.length) return setError('请先解除后续依赖：'+successors.map(t=>t.title).join('、'))
    if(remove && !confirm('确定删除误建的任务「'+task.title+'」？此操作无法撤销。')) return
    const reason = remove || task.blocked ? '' : prompt('请填写阻塞原因')?.trim()
    if(!remove && !task.blocked && !reason) return
    setBusy(true)
    try {
      if(remove) await api.del(root+'/'+task.id)
      else await api.post(root+'/'+task.id+'/block',{blocked:!task.blocked,reason})
      await load()
    } catch(err){setError(describe(err))} finally{setBusy(false)}
  }

  async function advance(task: Task, back?:Task['state']) {
    const next = back || NEXT_STATE[task.state]
    const explain = back && manager && task.state !== 'IN_PROGRESS'
    const reason = explain ? prompt('请填写退回或重开理由（最多 500 字）')?.trim() : ''
    if(explain && !reason) return
    if (!next) return
    setBusy(true)
    try {
      const result = await api.post<{ progressImpact?: ProgressImpact }>(collaborationApi.taskState(workspaceId, assignmentId, task.id), { state: next, reason })
      if (result.progressImpact) { setImpact(result.progressImpact); setTaskInputVersion(result.progressImpact.inputVersion) }
      setProgressOpen(false); setProgressNotice('')
      await load()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  const meId = me!.personId
  const writable = project.lifecycle === 'ACTIVE'
  const manager = writable && canManage(role)
  const stages = useMemo(() => stagesFor(tasks), [tasks])
  const ordered = stages.flat()
  const myTasks = ordered.filter(t => t.personId === meId)
  const source = mine ? myTasks : ordered
  const byId = new Map(tasks.map(t => [t.id, t]))
  const active = source.find(t => t.id === picked)
    ?? myTasks.find(t => t.state !== 'DONE') ?? source.find(t => t.state !== 'DONE') ?? source[0]
  const planned = project.tasks.find(t => t.id === active?.id && t.personId === active?.personId)
  const done = tasks.filter(t => t.state === 'DONE').length
  const waiting = active?.predecessors.filter(id => byId.get(id)?.state !== 'DONE') ?? []
  const next = active ? NEXT_STATE[active.state] : null
  const allowed = active && writable && (manager || (active.personId === meId && active.state !== 'REVIEW'))
  const successors = tasks.filter(t => t.predecessors.includes(active?.id))
  const related = requirements.filter(r => active?.requirementIds.includes(r.id))
  const activeImpact = active ? impact?.impacts.find(i => i.taskId === active.id) ?? null : null
  const activeProgress = activeImpact?.progress ?? null

  useEffect(() => {
    if (!ready || !location.state?.taskId) return
    if (window.matchMedia('(max-width: 760px)').matches) {
      document.querySelector('.task-detail')?.scrollIntoView({ block: 'start' })
    } else {
      document.querySelector('.node[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
    }
  }, [ready, location.state])

  useEffect(() => {
    setProgressOpen(false)
    setProgressNotice('')
  }, [active?.id])

  function select(id: string) {
    if (byId.get(id)?.personId !== meId) setMine(false)
    setPicked(id)
    setEditing(null)
    setError(null)
    if (window.matchMedia('(max-width: 760px)').matches) {
      requestAnimationFrame(() => document.querySelector('.task-detail')?.scrollIntoView({ block: 'start' }))
    }
  }

  function relatedTask(id: string) {
    const task = byId.get(id)
    return <button className="related-task" key={id} disabled={!task} onClick={() => select(id)}>
      {task?.state === 'DONE' && <Check size={14} />}{task?.title || '任务不可用'}<ArrowRight size={14} />
    </button>
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>任务与依赖</h1>
          <p className="muted">箭头指向后续任务。选中任务，查看前置条件或更新进度。</p>
        </div>
        <button className="primary" disabled={!writable} onClick={() => { setError(null); setShowForm(true) }}><Plus />新增任务</button>
      </header>

      {error && !(showForm && ready) && <div className="alert alert-error between" role="alert">{error}
        <button onClick={() => ready ? setError(null) : void load()}>{ready ? '关闭' : '重试'}</button>
      </div>}
      {writable && showForm && ready && <Dialog title={initial?"编辑任务":"新增任务"} close={() => { modify(undefined); setShowForm(false); setError(null) }}>
        <TaskForm initial={initial} workspaceId={workspaceId} assignmentId={assignmentId}
          requirements={requirements} existing={tasks} error={error}
          onCreated={(id) => {
            modify(undefined)
            setPicked(id)
            setMine(false)
            setShowForm(false)
            setEditing(null)
            void load()
          }}
          onError={setError}
        />
      </Dialog>}

      {!ready && !error && <p className="muted">正在读取任务…</p>}
      {ready && tasks.length === 0 && <div className="card empty">
        <Workflow size={34} /><h2>先添加第一项任务</h2>
        <p>指定负责人和工时，后续任务就能把它设为前置任务。</p>
        <button className="primary" onClick={() => setShowForm(true)}><Plus />新增任务</button>
      </div>}
      {tasks.length > 0 && <>
        <section className="card board">
          <div className="toolbar">
            <div className="segmented">
              <button aria-pressed={!list} onClick={() => setList(false)}><Workflow />依赖图</button>
              <button aria-pressed={list} onClick={() => setList(true)}><List />列表</button>
            </div>
            <label className="toggle"><input type="checkbox" checked={mine} onChange={e => {
              setMine(e.target.checked)
              setEditing(null)
            }} />{list ? '只看我的' : '突出我的'}（{myTasks.length}）</label>
            <span className="progress"><Meter done={done} total={tasks.length} />已完成 {done} / {tasks.length}</span>
          </div>
          {!active ? <p className="empty">目前没有分配给你的任务。</p> : list ?
            <div className="task-list">
              {source.map(t => <button key={t.id} aria-pressed={active.id === t.id} onClick={() => select(t.id)}>
                <div><strong>{t.title}</strong><p className="muted">{t.predecessors.length ?
                  '依赖 ' + t.predecessors.map(id => byId.get(id)?.title || '任务不可用').join('、') : '无前置任务'}</p></div>
                <Person id={t.personId} /><span>{formatDuration(t.durationSeconds)}</span>
                <span>{formatShanghai(t.deadline).slice(5)} 截止</span><TaskStatus task={t} />
              </button>)}
            </div> :
            <TaskGraph stages={stages} active={active} select={select} me={meId} mine={mine} />}
        </section>

        {active && <section className="card task-detail" aria-label="任务详情">
          <div className="between">
            <div className="row"><h2>{active.title}</h2><TaskStatus task={active} /></div>
            <div className="row">
            {manager && active.state === 'REVIEW' && <button disabled={busy || active.blocked} onClick={() => advance(active, 'IN_PROGRESS')}>退回修改</button>}
            {next && allowed && <button className="primary" onClick={() => advance(active)}
              disabled={busy || editing === active.id || active.blocked || (waiting.length > 0 && active.state !== 'TODO')}>
              {active.state === 'TODO' ? '开始任务' : active.state === 'IN_PROGRESS' ? '提交验收' : '验收通过'}<ArrowRight />
            </button>}
            </div>
          </div>
          <div className="row meta">
            <Person id={active.personId} mine={active.personId === meId} />
            {planned?.startAt && <strong>正式安排　{taskTime(planned)}</strong>}
            <span><CalendarDays />{formatShanghai(active.deadline)} 截止</span>
            <span><Clock3 />{formatDuration(active.durationSeconds)}</span>
            {(active.state === 'TODO' || (active.state==='IN_PROGRESS' && !planned?.startAt)) && allowed && editing !== active.id && <button className="link" disabled={busy} onClick={() => setEditing(active.id)}><PencilLine />修改工时</button>}
          </div>
          {editing === active.id && <form className="row duration-edit" onSubmit={(e) => {
            e.preventDefault()
            void saveDuration(active, Number(new FormData(e.currentTarget).get('hours')))
          }}>
            <input name="hours" aria-label="新工时（小时）" type="number" step="any" required
              min="0" max="24" defaultValue={active.durationSeconds / 3600} /> 小时
            <button disabled={busy} className="primary">保存工时</button>
            <button type="button" disabled={busy} onClick={() => setEditing(null)}>取消</button>
            <small>修改会使旧草案过期，正式计划需重新排程。</small>
          </form>}
          {active.blocked ? <p className="alert alert-warn">任务已阻塞，解除后才能推进。{active.blockedReason}</p> :
            waiting.length > 0 ? <p className="notice">还有 {waiting.length} 项前置任务未完成，全部完成后才能验收。</p> :
            active.state === 'REVIEW' && !manager && <p className="notice">已提交，等待管理者验收。</p>}
          {activeProgress && <p className="notice"><Clock3 />已补报：{progressSummary(activeProgress)}</p>}
          {active.personId === meId && active.state === 'IN_PROGRESS' && writable && <div className="progress-block">
            <div className="between">
              <div>
                <strong><Clock3 />进度与交接</strong>
                <p className="muted">{activeProgress ? '负责人可继续补报最新剩余工时与预计交接。' : '尚未补报。任务进行中，超时或交接未知时排程会暂停并提示补报。'}</p>
              </div>
              {!progressOpen && <button type="button" disabled={busy} onClick={() => { setProgressOpen(true); setProgressNotice('') }}>补报进度</button>}
            </div>
            {progressNotice && <p className="alert alert-ok" role="status">{progressNotice}</p>}
            {progressOpen && <ProgressReportForm key={active.id + ':' + taskInputVersion} task={active} current={activeProgress} inputVersion={taskInputVersion}
              onCancel={() => setProgressOpen(false)}
              onSaved={(next) => {
                setImpact(next)
                setTaskInputVersion(next.inputVersion)
                setProgressOpen(false)
                setProgressNotice('已保存补报；补报只更新进度，不会代替组长验收。')
                void load()
              }} />}
          </div>}
          <div className="relations">
            <div><small>前置任务</small>{active.predecessors.length ? active.predecessors.map(relatedTask) : '无'}</div>
            <div><small>后续任务</small>{successors.length ? successors.map(t => relatedTask(t.id)) : '无'}</div>
            {related.length > 0 && <div><small>关联要求</small>{related.map(r => <span key={r.id}>{r.text}</span>)}</div>}
          </div>
          <div className="row">
            {active.state==='TODO' && allowed && <button disabled={busy} onClick={()=>{modify(active);setShowForm(true)}}>编辑任务</button>}
            {active.state==='TODO' && manager && <button disabled={busy} onClick={()=>changeTask(active,true)}>删除任务</button>}
            {active.state==='IN_PROGRESS' && allowed && <button disabled={busy} onClick={()=>advance(active,'TODO')}>撤销开始</button>}
            {active.state==='REVIEW' && active.personId===meId && <button disabled={busy || active.blocked} onClick={()=>advance(active,'IN_PROGRESS')}>撤回验收</button>}
            {active.state==='DONE' && manager && <button disabled={busy} onClick={()=>advance(active,'IN_PROGRESS')}>重开任务</button>}
            {active.state!=='DONE' && (manager || active.personId===meId) && <button disabled={busy} onClick={()=>changeTask(active)}>{active.blocked?'解除阻塞':'标记阻塞'}</button>}
          </div>
          {active.state!=='DONE' && <p className="muted">{waiting.length>0 && '可以提前开始，前置任务完成后才能提交验收。'}{planned?.startAt?'修改排程信息后请重新生成计划。':'首次排程按剩余工时预留时间，待验收任务也会预留。'}</p>}
          {history.filter(h=>h.task_id===active.id).map(h=><p key={h.id}>{formatShanghai(h.created_at)} · {h.actor_id} · {h.action}　{h.reason}</p>)}
          <TaskEvidence key={active.id} task={active} />
        </section>}
        <ProgressImpactPanel impact={impact} tasks={tasks} onSelect={select} />
        <div className="between"><Link to="/workbench">← 返回工作台查看时间收集与验收进度</Link>
          <Link className="step-link" to="/plans">查看排程与计划 <ArrowRight /></Link></div>
      </>}
    </div>
  )
}

function TaskForm({
  initial,
  workspaceId,
  assignmentId,
  requirements,
  existing,
  onCreated,
  error,
  onError,
}: {
  initial?:Task
  workspaceId: string
  assignmentId: string
  requirements: Requirement[]
  existing: Task[]
  error: string | null
  onCreated: (id: string) => void
  onError: (message: string) => void
}) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const { me } = useAuth()
  const { group, assignment } = useAssignmentContext()
  const [personId, setPersonId] = useState(initial?.personId ?? me!.personId)
  const [hours, setHours] = useState(String(initial?initial.durationSeconds/3600:2))
  const limit = assignment.deadline ? toShanghaiInput(assignment.deadline) : undefined
  const [deadline, setDeadline] = useState(() => initial ? toShanghaiInput(initial.deadline) : limit ?? addDays(todayShanghai(), 7) + 'T23:59:00')
  const [predecessors, setPredecessors] = useState<string[]>(initial?.predecessors ?? [])
  const [requirementIds, setRequirementIds] = useState<string[]>(initial?.requirementIds ?? [])
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (!title.trim()) {
      onError('请填写任务名称')
      return
    }
    const durationSeconds = Math.round(Number(hours) * 3600)
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      onError('工时必须大于 0')
      return
    }
    setBusy(true)
    try {
      const result = await (initial?api.patch:api.post)<Task>(collaborationApi.tasks(workspaceId, assignmentId)+(initial?"/"+initial.id:""), {
        title: title.trim(),
        personId: personId.trim(),
        durationSeconds,
        deadline: deadline + '+08:00',
        predecessors,
        requirementIds,
      })
      onCreated(result.id)
    } catch (err) {
      onError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="create-task" onSubmit={e => { e.preventDefault(); void submit() }}>
      <label>任务名称<input required autoFocus value={title} placeholder="例如，整理实验图表" onChange={e => setTitle(e.target.value)} /></label>
      <div className="form-row">
        <label>负责人<select disabled={!canManage(group.role)} required value={personId} onChange={e => setPersonId(e.target.value)}>
          {group.members.map(m => <option key={m.id} value={m.id}>{m.login}{m.id === me?.personId && '（我）'}</option>)}
        </select></label>
        <label>预计工时（小时）<input type="number" required min="0" step="any" max="24" value={hours} onChange={e => setHours(e.target.value)} /></label>
        <label>截止时间（北京时间）<input type="datetime-local" step="1" max={limit} required value={deadline} onChange={e => setDeadline(e.target.value)} /></label>
      </div>
      <Choices label="前置任务" options={existing.filter(t=>t.id!==initial?.id).map(t => ({ id: t.id, text: t.title }))} selected={predecessors} change={setPredecessors} />
      <Choices label="关联要求" options={requirements} selected={requirementIds} change={setRequirementIds} />
      {error && <p role="alert" className="alert alert-error">{error}</p>}
      <div className="between"><small>新增任务会使旧草案过期。</small>
        <button className="primary" disabled={busy}>{busy ? '保存中…' : initial?'保存修改':'创建任务'}</button>
      </div>
    </form>
  )
}

function Choices({ label, options, selected, change }: {
  label: string; options: { id: string; text: string }[]; selected: string[]; change: (ids: string[]) => void
}) {
  if (!options.length) return null
  return <fieldset className="choices">
    <legend>{label} · 已选 {selected.length}</legend>
    {options.map(({ id, text }) => <label key={id}><input type="checkbox" checked={selected.includes(id)}
      onChange={e => change(e.target.checked ? [...selected, id] : selected.filter(i => i !== id))} />{text}</label>)}
  </fieldset>
}

function describe(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败'
  switch (err.code) {
    case 'DEPENDENCY_CYCLE':
      return '依赖会形成环，已拒绝。请检查前置任务。'
    case 'CROSS_ASSIGNMENT_DEPENDENCY':
      return '依赖不能跨作业。'
    case 'DEPENDENCY_DUPLICATE':
      return '前置任务重复。'
    case 'INVALID_STATE_TRANSITION':
      return '不允许的状态跳转：必须先进入上一阶段。'
    case 'PREDECESSOR_INCOMPLETE':
      return '前置任务尚未完成，不能推进到该状态。'
    case 'TASK_BLOCKED':
      return '任务被标记为阻塞，需先解除阻塞。'
    case 'REOPEN_REASON_REQUIRED':
      return '重新打开已完成任务必须填写理由。'
    case 'FORBIDDEN':
      return '只有小组管理者可以验收任务。'
    case 'STALE_INPUT':
      return '作业输入已变化，请刷新后再操作。'
    case 'NOT_IN_PROGRESS':
      return '任务已不在进行中，请刷新后核对状态。'
    case 'TASK_HAS_HISTORY': return '任务已有计划、成果或状态记录，不能删除。'
    case 'TASK_HAS_DEPENDENTS':
      return '还有任务依赖它，不能删除。'
    case 'NOT_FOUND':
      return '对象不存在或不属于本作业。'
    default:
      if (err.isAmbiguous) return '请求没有收到响应，请刷新确认。'
      return `操作失败（${err.code}）`
  }
}
