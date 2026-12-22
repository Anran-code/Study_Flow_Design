import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, CalendarClock, ChartNoAxesGantt, List, UserRound } from 'lucide-react'
import { Person, tone } from '../app/Shared'
import { useAuth } from '../auth/AuthContext'
import { addDays, formatShanghai, shanghaiDateKey, shanghaiInstant, todayShanghai } from '../lib/time'
import type { Block } from './DraftBlocks'

const hour = 3600000
const clock = (iso: string) => formatShanghai(iso, false, Date.parse(iso) % 60000 !== 0)
const label = (n: number) => String(n).padStart(2, '0') + ':00'
function range(b: Block) {
  const end = shanghaiDateKey(b.endAt)
  return clock(b.startAt) + ' – ' + (end !== shanghaiDateKey(b.startAt) ? end.slice(5) + ' ' : '') + clock(b.endAt)
}

function Day({ day, rows, titles, list }: { day: string; rows: Block[]; titles: Map<string, string>; list: boolean }) {
  const { me } = useAuth()
  const midnight = Date.parse(shanghaiInstant(day, '00:00'))
  const offset = (iso: string) => (Date.parse(iso) - midnight) / hour
  const start = Math.floor(Math.min(...rows.map(b => offset(b.startAt))))
  const end = Math.ceil(Math.max(...rows.map(b => offset(b.endAt))))
  const span = Math.max(1, end - start)
  const step = Math.ceil(span / 6)
  const ticks = Array.from({ length: Math.ceil(span / step) }, (_, i) => start + i * step)
    .filter(t => end - t >= step * 0.65)
  const position = (n: number) => 100 * (n - start) / span + '%'
  const weekday = '日一二三四五六'[new Date(day).getUTCDay()]
  return <section className="day-plan">
    <div className="timeline-row timeline-head">
      <h3><CalendarClock />{day.replaceAll('-', '.')}　周{weekday}{day === todayShanghai() && ' · 今天'}</h3>
      {!list && <div className="ruler">{[...ticks, end].map(t =>
        <span key={t} style={{ left: position(t) }}>{label(t)}</span>)}</div>}
      <small>北京时间</small>
    </div>
    {rows.map((b, index) => {
      const begin = offset(b.startAt)
      const finish = offset(b.endAt)
      return <div key={b.taskId + index} className={'timeline-row ' + tone(b.personId)}>
        <div className="block-name">{titles.has(b.taskId) ?
          <Link to="/tasks" state={{ taskId: b.taskId }}><strong>{titles.get(b.taskId)}</strong> <ArrowUpRight size={14} /></Link> : '历史任务'}
          <Person id={b.personId} mine={me?.personId === b.personId} /></div>
        {!list && <div className="track" aria-hidden="true">
          {[...ticks, end].map(t => <i key={t} style={{ left: position(t) }} />)}
          <div className="bar" style={{ left: position(begin), width: 100 * (finish - begin) / span + '%' }} />
        </div>}
        <span className="time-range">{range(b)}</span>
      </div>
    })}
  </section>
}

export function Timeline({ blocks, titles }: { blocks: Block[]; titles: Map<string, string> }) {
  const [mine, setMine] = useState(false)
  const [list, setList] = useState(false)
  const { me } = useAuth()
  const personal = blocks.filter(b => b.personId === me?.personId)
  const groups = new Map<string, Block[]>()
  const sorted = [...(mine ? personal : blocks)].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
  for (const block of sorted) {
    // Split only the visual bars at local midnight. The list retains the exact interval.
    let day = shanghaiDateKey(block.startAt)
    let startAt = block.startAt
    do {
      const next = addDays(day, 1)
      const limit = shanghaiInstant(next, '00:00')
      const endAt = !list && Date.parse(limit) < Date.parse(block.endAt) ? limit : block.endAt
      if (!groups.has(day)) groups.set(day, [])
      groups.get(day)!.push({ ...block, startAt, endAt })
      if (endAt === block.endAt) break
      startAt = endAt
      day = next
    } while (true)
  }
  return <div className={list ? 'timeline list' : 'timeline'}>
    <div className="toolbar">
      <div className="segmented">
        <button aria-pressed={!list} onClick={() => setList(false)}><ChartNoAxesGantt />时间轴</button>
        <button aria-pressed={list} onClick={() => setList(true)}><List />清单</button>
      </div>
      <label className="toggle"><input type="checkbox" checked={mine} onChange={e => setMine(e.target.checked)} />只看我的（{personal.length}）</label>
      <small className="trailing"><UserRound size={15} />{new Set(sorted.map(b => b.personId)).size} 人 · {sorted.length} 项安排</small>
    </div>
    {!sorted.length && <p className="empty">{mine ? '你在这份计划中没有安排。' : '暂无任务安排。'}</p>}
    {[...groups].map(([day, rows]) => <Day day={day} key={day} rows={rows} titles={titles} list={list} />)}
  </div>
}
