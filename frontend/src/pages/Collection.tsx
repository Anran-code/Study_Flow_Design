import { useEffect, useState } from 'react'
import { CalendarDays, UserRoundPlus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import { availabilityApi, plansApi } from '../api/endpoints'
import type { Availability, TeamAvailability, Interval } from '../api/types'
import { Dialog, Person } from '../app/Shared'
import type { Assignment, Group, WorkItem } from '../app/WorkbenchContext'
import { formatShanghai, hours } from '../lib/time'

export interface TimeStatus {
  label: string
  note: string
  usable: boolean
  windows: string[]
  short: boolean
}

function duration(ranges: Interval[], from: number, to: number) {
  return ranges.reduce((total, r) =>
    total + Math.max(0, Math.min(to, Date.parse(r.endAt)) - Math.max(from, Date.parse(r.startAt))), 0)
}

// Calendar input, not a feasibility prediction. Other reservations, dependencies and
// contiguous time requirements are handled by the scheduling engine.
function measure(calendar: Availability | undefined, tasks: WorkItem[], deadline: string | null): TimeStatus {
  const end = Math.min(deadline ? Date.parse(deadline) : Infinity, Math.max(...tasks.map(t => Date.parse(t.deadline))))
  const start = Date.now()
  const empty = { usable: false, short: false, windows: [] }
  if (end <= start) return { ...empty, label: '已截止', note: '请核对截止时间' }
  if (!calendar || !duration(calendar.coverage, start, end)) return { ...empty, label: '未填写', note: '等待填写时间' }
  const free = duration(calendar.windows, start, end)
  const full = duration(calendar.coverage, start, end) >= end - start
  const need = tasks.reduce((n, t) => n + t.durationSeconds, 0)
  // An early task cannot use hours after its own deadline, even when the week total looks sufficient.
  let cumulative = 0
  const short = [...tasks].sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline)).some(t => {
    cumulative += t.durationSeconds
    return duration(calendar.windows, start, Math.min(end, Date.parse(t.deadline))) < cumulative * 1000
  })
  const windows = calendar.windows.flatMap(w => {
    const a = Math.max(start, Date.parse(w.startAt))
    const b = Math.min(end, Date.parse(w.endAt))
    if (a >= b) return []
    const first = formatShanghai(new Date(a).toISOString())
    const last = formatShanghai(new Date(b).toISOString())
    return [first.slice(5) + ' – ' + (first.slice(0, 10) === last.slice(0, 10) ? last.slice(11) : last.slice(5))]
  })
  return {
    usable: free > 0, short, windows,
    label: !free && full ? '明确无空' : short ? '时间不足' : full ? '已填写' : '部分填写',
    note: hours(free / 1000) + ' h 可用 / ' + hours(need) + ' h 任务',
  }
}

interface Readings {
  calendar: Map<string, TimeStatus>
  draft: boolean
  error: boolean
}

export function useCollection(project: Assignment, manager: boolean, user: string) {
  const [result, setResult] = useState<Readings | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const tasks = project.tasks.filter(t => (t.state === 'TODO' || (t.state !== 'DONE' && !t.startAt)) && (manager || t.personId === user))
    async function read() {
      const { id, workspaceId } = project
      const [members, draft] = await Promise.all([
        !tasks.length ? [] : manager
          ? api.get<TeamAvailability>(availabilityApi.team(workspaceId, id), options).then(r => r.members)
          : api.get<Availability>(availabilityApi.mine, options).then(c => [c]),
        manager && project.tasks.length
          ? api.get<{ proposals: { status: string }[] }>(plansApi.proposals(workspaceId, id), options)
            .then(r => r.proposals.some(p => p.status === 'PENDING'))
          : false,
      ])
      if (controller.signal.aborted) return
      const calendar = new Map<string, TimeStatus>()
      for (const pid of new Set(tasks.map(t => t.personId))) {
        calendar.set(pid, measure(members.find(m => m.personId === pid), tasks.filter(t => t.personId === pid), project.deadline))
      }
      setResult({ calendar, draft, error: false })
    }
    void read().catch(() => {
      if (!controller.signal.aborted) setResult({ calendar: new Map(), draft: false, error: true })
    })
    return () => controller.abort()
  }, [project, manager, user])
  return result
}

export function Collection({ project, group, status, invite, user, details, setDetails }: {
  details: boolean; setDetails: (value: boolean) => void
  project: Assignment; group: Group; status: Readings | null; invite: () => void; user: string
}) {
  return <section className="card collection" id="collection">
    <div className="between">
      <h2>成员与时间 <small>{group.members.length} 人</small></h2>
      {group.kind === 'GROUP' && <button className="link" onClick={invite}><UserRoundPlus />邀请成员</button>}
    </div>
    <p className="muted">统计待排任务截止前的空闲时长，实际排程还会避让已占时段。</p>
    {group.members.map(m => {
      const reading = status?.calendar.get(m.id)
      const jobs = project.tasks.filter(t => t.personId === m.id)
      return <div className="member-item" key={m.id}>
        <div><Person id={m.login} mine={m.id === user} />
          <small>{reading?.note ?? (jobs.length ? jobs.length + ' 项任务' : '尚未分配任务')}</small>
        </div>
        {reading ? <span className={'chip ' + (reading.short ? 'chip-warn' : reading.usable ? 'chip-ok' : 'chip-pending')}>{reading.label}</span> :
          <small>{jobs.length === 0 ? '未分配' : !status ? '统计中…' : status.error ? '读取失败' : '无需补填'}</small>}
      </div>
    })}
    {group.pending.map(p => <button key={p.id} className="member-item" onClick={invite}>
      <Person id={p.login} /><span className="chip chip-unknown">待接受邀请</span>
    </button>)}
    <button className="calendar-link" onClick={() => setDetails(true)}><CalendarDays />查看时段明细</button>
    {details && <Dialog title="时间收集明细" close={() => setDetails(false)}>
      <p className="muted">按待排任务统计至各自截止时间。组员在个人周历中保存后，这里会更新。下列时段均为北京时间。</p>
      {!status ? <p>正在统计…</p> : status.error ? <p role="alert">暂时无法读取，请返回工作台刷新。</p> :
        !status.calendar.size ? <p className="notice">没有待排的任务。分配任务后会自动统计负责人填写的时间。</p> :
        group.members.map(m => {
          const summary = status.calendar.get(m.id)
          if (!summary) return null
          const owned = project.tasks.filter(t => t.personId === m.id && (t.state === 'TODO' || (t.state !== 'DONE' && !t.startAt)))
          return <section className="calendar-reading" key={m.id}>
            <div className="between"><Person id={m.login} mine={m.id === user} />
              <strong>{summary.label} · {summary.note}</strong>
            </div>
            {owned.map(t => <div key={t.id} className="between">
              <span>{t.title}</span><small>{hours(t.durationSeconds)} h · {formatShanghai(t.deadline).slice(5)} 截止</small>
            </div>)}
            {summary.windows.length > 0 && <details>
              <summary>已填 {summary.windows.length} 段 · 最近 {summary.windows[0]}</summary>
              <div className="window-chips">{summary.windows.map(w => <span className="chip chip-ok" key={w}>{w}</span>)}</div>
            </details>}
            {summary.short && <p className="alert alert-warn">截止前的已填时长不足，请补充时间或调整分工。</p>}
          </section>
        })}
      <div className="actions">
        <Link to="/availability">填写我的时间</Link>
        <Link to="/tasks">调整任务</Link>
        <Link to="/plans">进入排程 →</Link>
      </div>
    </Dialog>}
  </section>
}

export function taskTime(t: WorkItem) {
  if (!t.startAt || !t.endAt) return '待排程'
  const end = formatShanghai(t.endAt)
  const start = formatShanghai(t.startAt)
  return start.slice(5) + ' – ' + (start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end.slice(5))
}
