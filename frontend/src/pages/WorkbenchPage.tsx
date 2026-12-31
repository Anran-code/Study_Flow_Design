import { Manage } from './Manage'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowRight, CalendarClock, CalendarDays, Check, ChevronRight, CircleCheck, Clock3,
  FileCheck2, FolderPlus, GitFork, Plus, RefreshCw, Users, UserRoundPlus,
} from 'lucide-react'
import { canManage, useAuth } from '../auth/AuthContext'
import { Person } from '../app/Shared'
import { useBoard, type Assignment, type Group, type WorkItem } from '../app/WorkbenchContext'
import { formatDuration, formatShanghai } from '../lib/time'
import { Collection, taskTime, useCollection } from './Collection'
import { CreateAssignment, Inbox, InviteMembers } from './GroupForms'

const stateLabel = { TODO: '待开始', IN_PROGRESS: '进行中', REVIEW: '待验收', DONE: '已完成' }

function condition(task: WorkItem, project: Assignment) {
  if (task.state === 'DONE') return '已验收'
  if (task.blocked) return task.blockedReason || '已阻塞'
  if (task.state === 'REVIEW') return '等待组长验收'
  const unfinished = project.tasks.filter(t => task.predecessors.includes(t.id) && t.state !== 'DONE')
  if (unfinished.length) return '可提前开始，提交前需等待 ' + unfinished.map(t => t.personId + ' 完成「' + t.title + '」').join('、')
  if (task.state === 'IN_PROGRESS') return '完成后提交验收'
  if (Date.parse(task.deadline) < Date.now()) return '已过截止时间'
  if (task.endAt && Date.parse(task.endAt) < Date.now()) return '计划时段已过，请更新进度'
  return task.startAt ? '按计划开始' : '暂无正式计划，可以提前开始'
}

export function WorkbenchPage() {
  const { current, group, reload, select, loading, error, assignments, groups } = useBoard()
  const [create, setCreate] = useState(false)
  const [invite, setInvite] = useState(false)
  return <div className="page home">
    <header className="page-header">
      <h1>作业工作台</h1>
      <div className="row home-actions">
        {!!current && <select aria-label="当前作业" value={current.id} onChange={e => select(e.target.value)}>
          {assignments.map(a => <option key={a.id} value={a.id}>
            {groups.find(g => g.id === a.workspaceId)?.name} · {a.title}{a.lifecycle==="ACTIVE"?"":a.lifecycle==="ARCHIVED"?"（已归档）":"（已结束）"}
          </option>)}
        </select>}
        <button className="icon refresh" disabled={loading} aria-label="刷新工作台" title="刷新工作台" onClick={reload}><RefreshCw /></button>
        <button className="primary" onClick={() => setCreate(true)}><Plus />新建作业</button>
      </div>
    </header>
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    <Inbox />
    {current && group ? <Project project={current} group={group} invite={() => setInvite(true)} />
      : <section className="card empty">
        <FolderPlus size={38} /><h2>从第一份作业开始</h2>
        <p>组长可以新建作业并邀请同学。收到邀请后，在这里接受即可加入。</p>
        <button className="primary" onClick={() => setCreate(true)}>创建第一份作业</button>
      </section>}
    {create && <CreateAssignment close={() => setCreate(false)} />}
    {invite && current && group && <InviteMembers group={group} assignment={current} close={() => setInvite(false)} />}
  </div>
}

function Project({ project: p, group, invite }: { project: Assignment; group: Group; invite: () => void }) {
  const { me } = useAuth()
  const navigate = useNavigate()
  const manager = canManage(group.role)
  const user = me!.personId
  const read = useCollection(p, manager, user)
  const [details, setDetails] = useState(false)
  const jobs = p.tasks
  const todo = jobs.filter(t => (t.state === 'TODO' || (t.state !== 'DONE' && !t.startAt)))
  const review = jobs.filter(t => t.state === 'REVIEW')
  const mine = jobs.filter(t => t.personId === user && t.state !== 'DONE')
  const upcoming = mine.find(t => t.state === 'IN_PROGRESS') ?? mine.find(t => t.state === 'TODO') ?? mine[0]
  const finished = jobs.filter(t => t.state === 'DONE').length
  const everyone = group.members.length
  const calendars = [...(read?.calendar.values() ?? [])]
  const ready = calendars.filter(c => c.usable && !c.short).length
  const needsTime = calendars.some(c => !c.usable || c.short)
  const allDone = !!jobs.length && finished === jobs.length
  const published = !!p.revision && todo.every(t => t.startAt)
  const assign = () => navigate('/tasks', { state: { create: true } })
  const roster = () => setDetails(true)
  const openTask = (t: WorkItem) => navigate('/tasks', { state: { taskId: t.id } })
  const go = (url: string) => () => navigate(url)
  const verified = p.requirementCount>0 && p.coveredCount===p.requirementCount && !p.unconfirmed
  const team = group.kind === 'GROUP'
  const stages = [
    ...(team ? [{ title: '邀请成员', detail: everyone + ' 人已加入', icon: Users, done: everyone > 1, run: invite }] : []),
    { title: '明确要求', detail: p.unconfirmed ? p.unconfirmed + ' 项待确认' : p.requirementCount + ' 项已确认',
      icon: FileCheck2, done: p.requirementCount > 0 && !p.unconfirmed, run: go('/requirements') },
    { title: '分配任务', detail: jobs.length + ' 项任务', icon: GitFork, done: !!jobs.length, run: jobs.length ? go('/tasks') : assign },
    { title: '收集时间', detail: !todo.length ? '暂无待排任务' : read && !read.error ? ready + ' / ' + calendars.length + ' 人时长足够' : '查看进度',
      icon: CalendarDays, done: !!jobs.length && (!todo.length || (!!calendars.length && !needsTime)), run: roster },
    { title: '排程发布', detail: read?.draft ? '草案待确认' : p.revision ? '已发布 v' + p.revision : '尚未发布',
      icon: CalendarClock, done: published && !read?.draft, run: go('/plans') },
    { title: '任务验收', detail: review.length ? review.length + ' 项待验收' : finished + ' 项已验收',
      icon: CircleCheck, done: allDone, run: review.length ? () => openTask(review[0]) : go('/delivery') },
    {title:'交付核验',detail:p.requirementCount?p.coveredCount+' / '+p.requirementCount+' 已核验':'尚未添加要求',icon:FileCheck2,done:verified,run:go('/delivery')},
  ]
  function nextAction() {
    if (allDone && (!manager || (p.requirementCount && !p.unconfirmed))) return {label:verified?'查看交付材料':'检查交付材料',run:go('/delivery')}
    if (!manager) {
      if (!upcoming) return { label: '填写我的时间', run: go('/availability') }
      const personal = read?.calendar.get(user)
      if (upcoming.state === 'TODO' && !upcoming.startAt && personal && (!personal.usable || personal.short)) {
        return { label: '补充可用时间', run: go('/availability') }
      }
      return { label: '查看我的任务', run: () => openTask(upcoming!) }
    }
    if (review.length) return { label: '验收任务', run: () => openTask(review[0]) }
    if (allDone) return {label:'补充或确认要求',run:go('/requirements')}
    if (team && everyone === 1 && !group.pending.length && !jobs.length) return { label: '邀请成员', run: invite }
    if (p.unconfirmed || (!p.requirementCount && !jobs.length)) return { label: '确认作业要求', run: go('/requirements') }
    if (!jobs.length) return { label: '分配第一项任务', run: assign }
    if (read?.draft) return { label: '查看并发布草案', run: go('/plans') }
    if (!published && needsTime) return { label: '查看时间缺口', run: roster }
    return { label: published ? '查看正式计划' : '生成排程草案', run: go('/plans') }
  }
  const action = nextAction()
  if (p.lifecycle!=='ACTIVE') return <Manage key={p.id} />

  return <>
    <Manage key={p.id}/>
    <section className="card project-card">
      <div className="project-banner">
        <div className="project-info">
          <div className="row"><strong>{group.name}</strong><span>·</span>{manager ? '管理者' : '成员'}
            {p.revision && <span className="live-badge">正式计划 v{p.revision}</span>}</div>
          <h2>{p.title}</h2>
          {p.description && <p className="project-note">{p.description}</p>}
          <div className="row project-meta"><CalendarClock />{p.deadline ? formatShanghai(p.deadline) + ' 截止' : '未设置作业截止时间'}
            <Users />{everyone} 人协作</div>
        </div>
        <div className="hero-action">
          {manager && <span>任务进度 <strong>{finished} / {jobs.length}</strong></span>}
          <button className="primary" onClick={action.run}>{action.label}<ArrowRight /></button>
        </div>
      </div>
      {manager ? <div className="workflow">
        {stages.map(({ title, detail, icon: Icon, done, run }, i) => (
          <button key={title} onClick={run} className={done ? 'complete' : ''}>
            <span className="stage-icon">{done ? <Check /> : <Icon />}</span>
            <span><strong>{title}</strong><small>{detail}</small></span>
            {i !== stages.length - 1 && <ChevronRight className="connector" />}
          </button>
        ))}
      </div> : <div className="personal-focus">
        <div><small>{upcoming ? '当前作业 · 我的下一项' : '当前作业'}</small>
          <strong>{upcoming?.title ?? (jobs.some(t => t.personId === user) ? '你的任务已全部验收' : '暂时没有分配给你的任务')}</strong>
          {upcoming && <p>{condition(upcoming, p)} · {formatShanghai(upcoming.deadline)} 截止</p>}
        </div>
        {upcoming && <div><small>正式时段 · 北京时间</small><strong>{taskTime(upcoming)}</strong></div>}
      </div>}
    </section>
    {read?.error && <div className="alert alert-warn">暂时无法更新时段或草案，请刷新工作台。</div>}
    <div className="work-columns">
      <WorkList project={p} user={user} manager={manager} />
      {manager ? <Collection project={p} group={group} status={read} invite={invite} user={user} details={details} setDetails={setDetails} />
        : <aside className="card member-side">
          <h2><Clock3 />我的可用时间</h2>
          <p>{read?.calendar.get(user)?.note ?? '可用时间由你本人维护，适用于所有小组。'}</p>
          <Link className="calendar-link" to="/availability">查看并填写时间 <ArrowRight /></Link>
          <h2><Users />小组成员</h2>
          {group.members.map(m => <div key={m.id} className="between">
            <Person id={m.login} mine={m.id === user} /><small>{canManage(m.role) ? '负责人' : '成员'}</small>
          </div>)}
          <Link to="/delivery">查看交付材料 →</Link>
        </aside>}
    </div>
    {manager && team && everyone === 1 && !!group.pending.length && <div className="notice row">
      <UserRoundPlus />等待 {group.pending.length} 位同学接受邀请，加入后即可指派任务。
    </div>}
  </>
}

function WorkList({ project, user, manager }: { project: Assignment; user: string; manager: boolean }) {
  const { assignments, select } = useBoard()
  const navigate = useNavigate()
  const [mode, setMode] = useState<'team' | 'mine' | 'review'>(manager ? 'team' : 'mine')
  const rows = assignments.filter(p=>p.lifecycle==="ACTIVE").flatMap(p => p.tasks.map(task => ({ p, task })))
  const personal = rows.filter(({ task }) => task.personId === user && task.state !== 'DONE')
    .sort((a,b) => Date.parse(a.task.startAt ?? a.task.deadline) - Date.parse(b.task.startAt ?? b.task.deadline))
  const team = rows.filter(({ p }) => p.id === project.id)
  const review = team.filter(({ task }) => task.state === 'REVIEW')
  const shown = mode === 'mine' ? personal : mode === 'review' ? review : team
  return <section className="card work-list">
    <div className="between">
      <h2>{mode === 'mine' ? '我的待办' : mode === 'review' ? '等待验收' : '作业分工'}</h2>
      <div className="segmented">
        <button aria-pressed={mode === 'team'} onClick={() => setMode('team')}>本作业</button>
        <button aria-pressed={mode === 'mine'} onClick={() => setMode('mine')}>我的 {personal.length}</button>
        {manager && <button aria-pressed={mode === 'review'} onClick={() => setMode('review')}>待验收 {review.length}</button>}
      </div>
    </div>
    {mode === 'mine' && <small>所有作业的未完成任务 · 北京时间</small>}
    {!shown.length && <div className="empty">
      <GitFork size={30} /><p>{mode === 'review' ? '没有等待验收的任务' : mode === 'mine' ? '暂时没有待办任务' : '这份作业还没有任务'}</p>
      {manager && !team.length && <button onClick={() => navigate('/tasks', { state: { create: true } })}><Plus />新增任务</button>}
    </div>}
    {shown.map(({ p, task: t }) => (
      <button className="work-row" key={t.id} onClick={() => {
        select(p.id)
        navigate('/tasks', { state: { taskId: t.id } })
      }}>
        <div className="work-title">
          <strong>{t.title}</strong>
          {mode === 'mine' && <small>{p.title}</small>}
          <div className="row"><Person id={t.personId} mine={t.personId === user} /><small>{formatDuration(t.durationSeconds)}</small>
            <span className={'task-state state-' + t.state}>{stateLabel[t.state]}</span>
          </div>
          {(t.blocked || mode === 'mine' || t.predecessors.some(id => p.tasks.find(x => x.id === id)?.state !== 'DONE')) &&
            <small>{condition(t, p)}</small>}
        </div>
        <div className="work-time"><strong>{taskTime(t)}</strong><small>{formatShanghai(t.deadline).slice(5)} 截止</small></div>
        <ChevronRight />
      </button>
    ))}
    <div className="between work-links">
      <Link to="/tasks">查看任务依赖 <ArrowRight /></Link>
      <Link to="/plans">查看排程与计划 <ArrowRight /></Link>
    </div>
  </section>
}
