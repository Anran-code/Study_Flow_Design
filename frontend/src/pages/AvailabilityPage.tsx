import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CalendarDays, Check, Clock3, Copy, PenLine, RotateCcw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useBoard } from '../app/WorkbenchContext'
import { useAuth } from '../auth/AuthContext'
import { ApiError, api } from '../api/client'
import { availabilityApi } from '../api/endpoints'
import type {
  Availability,
  AvailabilityPreviewResult,
  AvailabilityUpdateResult,
  Interval,
} from '../api/types'
import { addDays, dateRange, formatDuration, formatShanghai, hours, shanghaiInstant, todayShanghai } from '../lib/time'

/**
 * UC-05 我的可用时间 (D-02).
 *
 * Three states must stay distinguishable and are never merged:
 *   UNKNOWN    — outside every confirmed coverage range
 *   FREE       — inside coverage with at least one window
 *   NO_TIME    — inside coverage with no window at all (explicitly "no time")
 *
 * Writing always goes through preview -> explicit confirmation -> PUT with the
 * version returned by preview. The server rejects a stale expectedVersion, so a
 * second tab cannot silently overwrite this one. After a 409 the preview is
 * invalidated (a new preview is required) instead of being replayed with the
 * newer version.
 *
 * Single-day edits remember the version they started from. A focus refresh may
 * fetch newer data, but the form keeps its input and stays on the old version
 * until the user explicitly compares it with the fresh data; only then can it
 * submit with the current version.
 */

type DayState = 'UNKNOWN' | 'FREE' | 'NO_TIME'

interface DayCell {
  dateKey: string
  state: DayState
  windows: Interval[]
}

import {toShanghaiInput} from '../lib/time'

const SLOT_START_HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]

function dayStateFor(dateKey: string, availability: Availability): DayCell {
  const dayStart = shanghaiInstant(dateKey, '00:00')
  const dayEnd = shanghaiInstant(addDays(dateKey, 1), '00:00')

  const covered = availability.coverage.some(
    (c) => new Date(c.startAt) <= new Date(dayStart) && new Date(c.endAt) >= new Date(dayEnd),
  )
  const windows = availability.windows.filter(
    (w) => Date.parse(w.startAt) < Date.parse(dayEnd) && Date.parse(w.endAt) > Date.parse(dayStart),
  ).map(w => ({
    startAt: Date.parse(w.startAt) < Date.parse(dayStart) ? dayStart : w.startAt,
    endAt: Date.parse(w.endAt) > Date.parse(dayEnd) ? dayEnd : w.endAt,
  }))
  return { dateKey, state: !covered ? 'UNKNOWN' : windows.length ? 'FREE' : 'NO_TIME', windows }
}

function stateLabel(state: DayState): string {
  if (state === 'FREE') return '已确认有空'
  if (state === 'NO_TIME') return '明确无空'
  return '未填写'
}

export function AvailabilityPage() {
  const { me } = useAuth()
  const { current } = useBoard()
  const mine = current?.tasks.filter(t => t.personId === me?.personId && (t.state === 'TODO' || (t.state !== 'DONE' && !t.startAt))) ?? []
  const [availability, setAvailability] = useState<Availability | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const viewKey = 'sf.view.'+me!.personId
  const [weekStart, setWeekStart] = useState(()=>sessionStorage.getItem(viewKey)||monday())
  const [date, setDate] = useState(()=>sessionStorage.getItem(viewKey+'.date')||todayShanghai())
  useEffect(()=>{
    sessionStorage.setItem(viewKey,weekStart)
    sessionStorage.setItem(viewKey+'.date',date)
  },[viewKey,weekStart,date])

  // Only the newest read may update the page. A slow failing focus refresh must
  // not overwrite a newer success (or the other way round) and make the error
  // banner lie about data that is already fresh.
  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoadError(null)
    try {
      const result = await api.get<Availability>(availabilityApi.mine)
      if (seq === loadSeq.current) setAvailability(result)
    } catch (err) {
      if (seq !== loadSeq.current) return
      setLoadError(err instanceof ApiError ? `无法读取可用时间（${err.code}）` : '无法读取可用时间')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Re-read the version whenever the page regains focus.
  //
  // The operator clears an account between rounds with a script that bumps the
  // calendar version. If this tab still holds the old version, the participant's
  // next save is rejected with AVAILABILITY_VERSION_CONFLICT and their work is
  // lost. Refreshing on focus keeps the version current without touching the
  // grid selections the participant has already made.
  useEffect(() => {
    const onFocus = () => {
      void load()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  const weekDays = useMemo(() => dateRange(weekStart, addDays(weekStart, 6)), [weekStart])
  const cells = useMemo(
    () => (availability ? weekDays.map((d) => dayStateFor(d, availability)) : []),
    [availability, weekDays],
  )

  const home = monday()
  if (!availability) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <h1>我的可用时间</h1>
          </div>
        </header>
        {loadError ? (
          <div className="alert alert-error" role="alert">
            <strong>加载失败。</strong>
            {loadError}。
            <div className="actions">
              <button type="button" onClick={() => void load()}>
                重试
              </button>
            </div>
          </div>
        ) : (
          <div className="muted">加载中…</div>
        )}
      </div>
    )
  }

  return (
    <div className="page availability">
      <header className="page-header">
        <div>
          <h1>我的可用时间</h1>
          <p className="muted">点选或拖选空闲时段，再点取消。点日期可单独调整当天。</p>
        </div>
        <Link className="step-link" to="/plans">查看排程与计划 <ArrowRight /></Link>
      </header>
      {!!mine.length && <div className="row time-request">
        <CalendarDays />本作业有 {mine.length} 项待排任务，共 {formatDuration(mine.reduce((n,t) => n + t.durationSeconds, 0))}。
        最早截止于 {formatShanghai(new Date(Math.min(...mine.map(t => Date.parse(t.deadline)))).toISOString())}。
        保存后组长可查看忙闲情况。
      </div>}
      {loadError && (
        <div className="alert alert-error" role="alert">
          <strong>刷新失败。</strong>
          {loadError}。当前仍显示上次成功获取的数据（版本 v{availability.availabilityVersion}），你未保存的输入仍保留。
          <button type="button" onClick={() => void load()}>重试刷新</button>
        </div>
      )}
      <WeekEditor week={weekStart} cells={cells} availability={availability}
        selectedDate={weekDays.includes(date) ? date : weekStart} selectDate={setDate}
        navigate={target => { setDate(target === home ? todayShanghai() : target); setWeekStart(target) }}
        onSaved={load} />
    </div>
  )
}

function monday() {
  const today = todayShanghai()
  return addDays(today, -(new Date(today).getUTCDay() + 6) % 7)
}

function intervalText(w: Interval) {
  const end = formatShanghai(w.endAt, false)
  return formatShanghai(w.startAt, false) + '–' + (end === '00:00' ? '24:00' : end)
}

function at(day: string, hour: number) {
  return shanghaiInstant(day, String(hour).padStart(2, '0') + ':00')
}

function intersects(w: Interval, from: string, to: string) {
  return Date.parse(w.startAt) < Date.parse(to) && Date.parse(w.endAt) > Date.parse(from)
}

// Keep all untouched time, including fractional hours and windows outside the standard grid.
type Edits = Record<string, boolean>
function applyHours(cell: DayCell, edits: Edits) {
  let windows = cell.windows
  for (const h of SLOT_START_HOURS) {
    const startAt = at(cell.dateKey, h)
    const endAt = at(cell.dateKey, h + 1)
    if (!(startAt in edits)) continue
    windows = windows.flatMap(w => {
      if (!intersects(w, startAt, endAt)) return [w]
      const out: Interval[] = []
      if (Date.parse(w.startAt) < Date.parse(startAt)) out.push({ startAt: w.startAt, endAt: startAt })
      if (Date.parse(w.endAt) > Date.parse(endAt)) out.push({ startAt: endAt, endAt: w.endAt })
      return out
    })
    if (edits[startAt]) windows.push({ startAt, endAt })
  }
  const merged: Interval[] = []
  for (const w of [...windows].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))) {
    const last = merged.at(-1)
    if (last && Date.parse(last.endAt) === Date.parse(w.startAt)) last.endAt = w.endAt
    else merged.push({ ...w })
  }
  return merged
}

type Mode = 'COPY' | 'REPEAT'

function WeekEditor({ week, cells, availability, selectedDate, selectDate, navigate, onSaved }: {
  week: string; cells: DayCell[]; availability: Availability; selectedDate: string
  selectDate: (date: string) => void; navigate: (date: string) => void; onSaved: () => Promise<void>
}) {
  const draftKey='sf.week.'+useAuth().me!.personId
  const [edits, setEdits] = useState<Edits>(()=>JSON.parse(sessionStorage.getItem(draftKey)||'{}'))
  useEffect(()=>{sessionStorage.setItem(draftKey,JSON.stringify(edits))},[draftKey,edits])
  const [preview, setPreview] = useState<{ mode: Mode; result: AvailabilityPreviewResult } | null>(null)
  const [busy, setBusy] = useState<'preview' | 'saving' | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const seq = useRef(0)
  const drag = useRef<{ date: string; start: number; value: boolean; before: Edits } | null>(null)
  const days = cells.map(c => c.dateKey)
  const from = at(week, 0)
  const to = at(addDays(week, 7), 0)
  const last = at(addDays(week, -7), 0)
  const canCopy = availability.coverage.some(c => Date.parse(c.startAt) <= Date.parse(last) && Date.parse(c.endAt) >= Date.parse(from))
  const edited = (day: string) => SLOT_START_HOURS.some(h => at(day, h) in edits)
  const dirty = days.some(edited)
  const working = cells.map(c => applyHours(c, edits))
  const shown = preview ? days.map(day => dayStateFor(day, {
    ...availability, windows: preview.result.windows, coverage: [preview.result.replaceRange],
  }).windows) : working
  const states = cells.map((cell, i): DayState => preview || edited(cell.dateKey)
    ? (shown[i].length ? 'FREE' : 'NO_TIME') : cell.state)
  const free = states.filter(state => state === 'FREE').length
  const unknown = states.filter(state => state === 'UNKNOWN').length
  const total = hours(shown.flat().reduce((sum, w) => sum + Date.parse(w.endAt) - Date.parse(w.startAt), 0) / 1000)

  useEffect(() => {
    const end = () => { drag.current = null }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
    }
  }, [])

  function reset() {
    ++seq.current
    setBusy(null)
    setPreview(null)
    setError('')
    setMessage('')
    drag.current = null
  }

  function clearWeek() {
    setEdits(old => Object.fromEntries(Object.entries(old).filter(([key]) => key < from || key >= to)))
  }

  function paint(date: string, hour: number, value: boolean, drawing?: NonNullable<typeof drag.current>) {
    const start = drawing?.start ?? hour
    const first = days.indexOf(drawing?.date ?? date)
    const last = days.indexOf(date)
    setEdits(prev => {
      const next = { ...(drawing?.before ?? prev) }
      for (const cell of cells.slice(Math.min(first, last), Math.max(first, last) + 1)) {
        for (let i = Math.min(start, hour); i <= Math.max(start, hour); i++) {
          const key = at(cell.dateKey, i)
          const saved = cell.windows.some(w => intersects(w, key, at(cell.dateKey, i + 1)))
          if (value === saved) delete next[key]
          else next[key] = value
        }
      }
      return next
    })
    setMessage('')
    setError('')
  }

  async function check(mode: Mode) {
    reset()
    if (mode === 'REPEAT' && !dirty) {
      setError('请先在周历中点选要调整的时段。')
      return
    }
    const request = seq.current
    const targetRange = { startAt: from, endAt: to }
    setBusy('preview')
    try {
      const result = await api.post<AvailabilityPreviewResult>(availabilityApi.preview, {
        mode, targetRange,
        sourceRange: mode === 'COPY' ? { startAt: last, endAt: from } : targetRange,
        ...(mode === 'REPEAT' ? { windows: working.flat() } : {}),
        // Only a direct edit of confirmed time should replace existing slots. Copy always preserves them.
        overwrite: mode === 'REPEAT' && availability.coverage.some(c =>
          Object.keys(edits).some(key => key >= from && key < to &&
            intersects(c, key, new Date(Date.parse(key) + 3600000).toISOString()))),
      })
      if (request !== seq.current) return
      if (result.expectedVersion !== availability.availabilityVersion) {
        await onSaved()
        if (request === seq.current) setError('可用时间已在其他会话更新。请核对后重新预览。')
        return
      }
      setPreview({ mode, result })
    } catch (err) {
      if (request === seq.current) setError(describeError(err))
    } finally {
      if (request === seq.current) setBusy(null)
    }
  }

  async function save() {
    if (!preview) return
    const { mode, result } = preview
    const { windows, expectedVersion, replaceRange } = result
    if (Date.parse(replaceRange.startAt) !== Date.parse(from) || Date.parse(replaceRange.endAt) !== Date.parse(to)) {
      reset()
      setError('周次已切换，请重新预览当前周。')
      return
    }
    setBusy('saving')
    setError('')
    try {
      const updated = await api.put<AvailabilityUpdateResult>(availabilityApi.mine, { expectedVersion, replaceRange, windows })
      clearWeek()
      setPreview(null)
      setMessage((mode === 'COPY' ? '已复用上周可用时间。' : '已保存并确认本周可用时间。') +
        (updated.affectedReservations.length ? updated.affectedReservations.length + ' 个已排定时间需要重排。' : ''))
      await onSaved()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AVAILABILITY_VERSION_CONFLICT') {
        setPreview(null)
        await onSaved()
        setError('可用时间已在其他会话更新。请核对最新数据后重新点「' + (mode === 'COPY' ? '检查上周并预览' : '预览') + '」。')
      } else setError(describeError(err))
    } finally {
      setBusy(null)
    }
  }

  const move = (day: string) => { reset(); navigate(day) }
  const saving = busy === 'saving'
  const copy = preview?.mode === 'COPY'
  return <div className="calendar-layout">
    <section className="card calendar">
      <div className="week-nav between">
        <strong><CalendarDays />{week} – {addDays(week, 6)}</strong>
        <div className="row">
          <button disabled={saving} onClick={() => move(addDays(week, -7))}>← 上一周</button>
          <button disabled={saving} onClick={() => move(monday())}>本周</button>
          <button disabled={saving} onClick={() => move(addDays(week, 7))}>下一周 →</button>
        </div>
      </div>
      <div className="calendar-scroll">
        <div className="week-grid">
          <div className="time-column">
            <small>北京时间</small>
            {SLOT_START_HOURS.map(h => <span key={h}>{at(week, h).slice(11, 16)}</span>)}
            <span>23:00</span>
          </div>
          {cells.map(({ dateKey: day, state }, i) => {
            const windows = shown[i]
            const touched = !preview && edited(day)
            const now = day === todayShanghai()
            const status = touched ? '未保存' : preview ? (windows.length ? '有空' : '无空') : state === 'UNKNOWN' ? '未填写' : state === 'NO_TIME' ? '明确无空' : ''
            return <div key={day} data-date={day} className={'day-col ' + (now ? 'today ' : '') + (!windows.length && status === '明确无空' ? 'no-time' : '')}>
              <button className="day-title" onClick={() => {
                selectDate(day)
                document.querySelector('.single-day')?.scrollIntoView({ block: 'nearest' })
              }} title={'调整 ' + day}>
                <span>{now ? '今天' : '周' + '一二三四五六日'[i]}</span><b>{day.slice(-2)}</b>
              </button>
              <div className="slots">
                {SLOT_START_HOURS.map(h => {
                  const start = at(day, h)
                  const on = windows.some(w => intersects(w, start, at(day, h + 1)))
                  return <button key={h} aria-pressed={on} className={'slot' + (edits[start] === false ? ' removed' : '')}
                    disabled={!!busy || !!preview} title={day + ' ' + h + ':00–' + (h + 1) + ':00'} aria-label={day + ' ' + h + '点'}
                    onPointerDown={e => {
                      if (e.button || e.pointerType === 'touch') return
                      drag.current = { date: day, start: h, value: !on, before: edits }
                      paint(day, h, !on)
                    }}
                    onPointerEnter={e => {
                      const d = drag.current
                      if (d && e.buttons === 1) paint(day, h, d.value, d)
                    }}
                    onClick={e => { if (!e.detail || (e.nativeEvent as PointerEvent).pointerType === 'touch') paint(day, h, !on) }}
                  />
                })}
                {windows.map(w => {
                  const offset = (iso: string) => (Date.parse(iso) - Date.parse(at(day, 8))) / 3600000
                  const y = Math.max(offset(w.startAt), 0)
                  const h = Math.min(15, offset(w.endAt)) - y
                  return h > 0 && <div key={w.startAt} className={'event' + (touched || preview ? ' pending' : '')}
                    style={{ top: y / 15 * 100 + '%', height: h / 15 * 100 + '%' }}>
                    {h >= 1 && <span>{intervalText(w)}</span>}
                    {h >= 2 && <b>{touched ? '待保存' : '有空'}</b>}
                  </div>
                })}
              </div>
              <small>{status || (hours(windows.reduce((n, w) => n + Date.parse(w.endAt) - Date.parse(w.startAt), 0) / 1000) + ' h')}</small>
            </div>
          })}
        </div>
      </div>
      <div className="calendar-key row"><span><i />已确认有空</span><span><i />待保存</span><span><i />明确无空</span><span><i />未填写</span></div>
    </section>
    {dirty && !preview && <button className="mobile-preview primary" onClick={() => {
      document.querySelector('.week-summary')?.scrollIntoView({ block: 'start' })
    }}>已调整 {days.filter(edited).length} 天，去预览 <ArrowRight /></button>}
    <div className="calendar-aside">
      <section className="card week-summary">
        <div className="between"><h2><Clock3 />{preview ? '预览结果' : dirty ? '尚未保存' : '本周概览'}</h2><small>版本 v{availability.availabilityVersion}</small></div>
        <div className="week-total"><strong>{total}</strong> 小时可用</div>
        <div className="day-counts">{cells.map((c, i) => <i key={c.dateKey} className={states[i]} title={c.dateKey + ' ' + stateLabel(states[i])} />)}</div>
        <p className="muted">{preview || dirty ? '有空' : '已确认有空'} {free} 天 · 明确无空 {7 - free - unknown} 天 · 未填写 {unknown} 天</p>
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        {message && <p className="alert alert-ok" role="status">{message}</p>}
        {preview ? <>
          <p className="notice">将确认范围 {formatShanghai(from)} 至 {formatShanghai(to)}。没有时段的日期将标为明确无空。</p>
          <div className="window-list">
            {shown.map((windows, i) => <div key={days[i]}><strong>{days[i]}</strong> {windows.map(intervalText).join('、') || '明确无空'}</div>)}
          </div>
          <button className="primary" disabled={saving} onClick={save}><Check />{copy ? '确认复用' : '确认并保存'}（版本 v{preview.result.expectedVersion}）</button>
          <button disabled={saving} onClick={reset}>返回编辑</button>
        </> : <>
          <div className="week-actions">
            <button className="primary" disabled={!!busy} onClick={() => check('REPEAT')}>{busy ? '处理中…' : '预览'}</button>
            {dirty && <button disabled={!!busy} onClick={() => { reset(); clearWeek() }}><RotateCcw />重置</button>}
          </div>
          <button disabled={!!busy || !canCopy || dirty} onClick={() => check('COPY')}><Copy />检查上周并预览</button>
          <small>{dirty ? '修改保留在本标签页。请预览后保存，或重置本周修改。' : canCopy ? '复用时仅填补未确认的日期。' : '上周未完整确认，暂时无法复用。'}</small>
        </>}
      </section>
      <SingleDayPanel key={selectedDate} weekDays={days} availability={availability} dateKey={selectedDate} setDateKey={selectDate}
        locked={!!preview || !!busy || edited(selectedDate)} onSaved={onSaved} />
    </div>
    <details className="card saved-week">
      <summary>查看已保存的全部时段（含 08:00 前和 23:00 后）</summary>
      <table><tbody>{cells.map(c => <tr key={c.dateKey}>
        <td>{c.dateKey}</td><td>{stateLabel(c.state)}</td><td>{c.windows.map(intervalText).join('、')}</td>
      </tr>)}</tbody></table>
    </details>
  </div>
}

function SingleDayPanel({
  weekDays,
  dateKey, setDateKey, locked,
  availability,
  onSaved,
}: {
  weekDays: string[]
  dateKey: string
  setDateKey: (value: string) => void
  locked: boolean
  availability: Availability
  onSaved: () => Promise<void>
}) {
  const key='sf.day.'+useAuth().me!.personId+':'+dateKey
  const [saved]=useState(()=>JSON.parse(sessionStorage.getItem(key)||'null'))
  function initial(){
    const ranges=dayStateFor(dateKey,availability).windows.map(w=>({
      start:toShanghaiInput(w.startAt).slice(11),end:toShanghaiInput(w.endAt).slice(11)
    }))
    return ranges.length?ranges:[{start:'19:00',end:'21:00'}]
  }
  const [rows,setRows]=useState<{start:string;end:string}[]>(()=>saved?.rows??initial())
  const [noTime,setNoTime]=useState<boolean>(()=>saved?.noTime??dayStateFor(dateKey,availability).state==='NO_TIME')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  // The version this form is being edited against. It advances only when there
  // are no unsaved edits, or after the user has explicitly reviewed the newer
  // data — never automatically while they are typing. Submitting an edit with
  // the old version makes the server reject a silent overwrite with 409.
  const [baseVersion, setBaseVersion] = useState<number>(saved?.baseVersion??availability.availabilityVersion)
  const [dirty, setDirty] = useState(!!saved)
  useEffect(()=>{
    if(dirty)sessionStorage.setItem(key,JSON.stringify({rows,noTime,baseVersion}))
    else sessionStorage.removeItem(key)
  },[dirty,rows,noTime,key,baseVersion])

  const activeDate = dateKey
  useEffect(() => { setMessage(null); setError(null) }, [dateKey])

  useEffect(() => {
    if (!dirty) {
      setBaseVersion(availability.availabilityVersion)
      setRows(initial())
      setNoTime(dayStateFor(dateKey,availability).state==='NO_TIME')
    }
  }, [availability.availabilityVersion, dirty])

  const current = dayStateFor(activeDate, availability)
  const needsReview = dirty && availability.availabilityVersion !== baseVersion

  function edit(apply: () => void) {
    setMessage(null)
    setError(null)
    setDirty(true)
    apply()
  }

  async function onSave() {
    if (needsReview || locked || busy) return
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const instant=(s:string)=>s.length===5?shanghaiInstant(dateKey,s):dateKey+'T'+s+'+08:00'
      const windows:Interval[]=noTime?[]:rows.map(r=>({
        startAt:instant(r.start),endAt:['00:00','00:00:00'].includes(r.end)?shanghaiInstant(addDays(dateKey,1),'00:00'):instant(r.end)
      })).sort((a,b)=>Date.parse(a.startAt)-Date.parse(b.startAt))
      if(windows.some((w,i)=>!(Date.parse(w.startAt)<Date.parse(w.endAt)) || (i>0 && Date.parse(w.startAt)<Date.parse(windows[i-1].endAt)))){
        setError('请正确填写时段，结束须晚于开始，时段不能重叠。')
        return
      }
      // Replacing a single day must also extend coverage so the day becomes confirmed.
      const result = await api.put<AvailabilityUpdateResult>(availabilityApi.mine, {
        expectedVersion: baseVersion,
        replaceRange: {
          startAt: shanghaiInstant(activeDate, '00:00'),
          endAt: shanghaiInstant(addDays(activeDate, 1), '00:00'),
        },
        windows,
      })
      sessionStorage.removeItem(key)
      setDirty(false)
      setBaseVersion(result.availabilityVersion)
      setMessage(
        result.affectedReservations.length > 0
          ? `已保存单日调整。${result.affectedReservations.length} 个已排定时间需要重排。`
          : '已保存单日调整。',
      )
      await onSaved()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AVAILABILITY_VERSION_CONFLICT') {
        // Another session saved first. Keep the typed input, refresh the data,
        // and leave the form on its old base version: the user must review the
        // new data and explicitly allow an overwrite before saving again.
        await onSaved()
        setError('可用时间已在其他会话更新。你的输入仍保留；请先核对最新数据，再决定是否提交。')
      } else {
        await reportSaveError(err, setError, onSaved)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card single-day">
      <h2><PenLine />只改单日</h2>
      <p className="muted">{stateLabel(current.state)} {current.windows.map(intervalText).join('、')}</p>
      {needsReview && (
        <div className="alert alert-warn" role="status">
          <strong>
            可用时间已在其他会话更新（版本 v{baseVersion} → v{availability.availabilityVersion}）。
          </strong>
          <p>
            你尚未保存的单日输入仍保留，但它基于旧版本。请先核对当天最新数据。
            确认无误后再决定是否按你的输入提交，否则可能覆盖别人的修改。
          </p>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setBaseVersion(availability.availabilityVersion)
                setError(null)
              }}
            >
              我已核对最新数据，允许提交
            </button>
          </div>
        </div>
      )}

      <div className="form-row">
        <label>
          日期
          <select disabled={busy} value={activeDate} onChange={(e) => setDateKey(e.target.value)}>
            {weekDays.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        {!noTime && rows.map((row,i)=><div className="row" key={i}>
          {(['start','end'] as const).map(k=><label key={k}>{k==='start'?'开始':'结束'}
            <input disabled={busy} type="time" step="1" value={row[k]} onChange={e=>edit(()=>setRows(rows.map((r,j)=>i===j?{...r,[k]:e.target.value}:r)))}/>
          </label>)}
          <button disabled={busy} onClick={()=>edit(()=>setRows(rows.filter((_,j)=>i!==j)))}>删除时段</button>
        </div>)}
        {!noTime && <button disabled={busy} onClick={()=>edit(()=>setRows([...rows,{start:'',end:''}]))}>添加时段</button>}
        <small>结束填 00:00 表示当日午夜。{dirty?'草稿已在本标签页按日期保留。':''}</small>
        <label className="checkbox">
          <input disabled={busy} type="checkbox" checked={noTime} onChange={(e) => edit(() => setNoTime(e.target.checked))} />
          当天明确无空
        </label>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {message && <div className="alert alert-ok">{message}</div>}

      <div className="actions">
        <small>{locked ? '请先完成周历编辑。' : '保存会替换当天的全部时段。'}</small>
        {dirty && <button disabled={busy} onClick={()=>{setDirty(false);setError(null)}}>放弃单日草稿</button>}
        <button onClick={onSave} disabled={busy || needsReview || locked || (!noTime && !rows.length)} title={needsReview ? '请先核对最新数据' : undefined}>
          {busy ? '保存中…' : needsReview ? '请先核对最新数据' : '保存这一天'}
        </button>
      </div>
    </section>
  )
}

/**
 * Show a save error, and on a version conflict also pull the current version.
 *
 * A conflict means the account changed underneath this tab — typically the
 * experiment operator cleared it between rounds. Without re-reading, every
 * further save would be rejected the same way and the page would look broken.
 * Re-fetching here makes the next attempt succeed.
 */
async function reportSaveError(
  err: unknown,
  setError: (message: string) => void,
  reload?: () => Promise<void>,
): Promise<void> {
  setError(describeError(err))
  if (err instanceof ApiError && err.code === 'AVAILABILITY_VERSION_CONFLICT' && reload) {
    await reload()
  }
}

function describeError(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败，请重试'
  switch (err.code) {
    case 'AVAILABILITY_VERSION_CONFLICT':
      return '你的可用时间已在别处被修改，页面数据已过期。请刷新后重新填写，避免覆盖别人的修改。'
    case 'INVALID_AVAILABILITY':
      return '时段无效：开始必须早于结束，且不能超出允许范围。'
    case 'INVALID_PREVIEW_RANGE':
      return '预览范围无效：来源必须是完整 7 天，目标不超过 366 天。'
    case 'SOURCE_COVERAGE_INCOMPLETE':
      return '来源周尚未完整确认，无法复用。请先确认上周。'
    case 'CSRF_FAILED':
      return '会话校验失败，请重新登录。'
    case 'UNAUTHENTICATED':
      return '登录已过期，请重新登录。'
    default:
      if (err.isAmbiguous) return '请求没有收到响应，结果未知。请刷新确认是否已保存。'
      return `操作失败（${err.code}）`
  }
}
