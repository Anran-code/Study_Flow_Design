import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, api } from '../api/client'
import { availabilityApi } from '../api/endpoints'
import type {
  Availability,
  AvailabilityPreviewResult,
  AvailabilityUpdateResult,
  Interval,
} from '../api/types'
import { addDays, dateRange, formatShanghai, shanghaiInstant, todayShanghai } from '../lib/time'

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

const SLOT_START_HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]

function dayStateFor(dateKey: string, availability: Availability): DayCell {
  const dayStart = shanghaiInstant(dateKey, '00:00')
  const dayEnd = shanghaiInstant(addDays(dateKey, 1), '00:00')

  const covered = availability.coverage.some(
    (c) => new Date(c.startAt) <= new Date(dayStart) && new Date(c.endAt) >= new Date(dayEnd),
  )
  if (!covered) return { dateKey, state: 'UNKNOWN', windows: [] }

  const windows = availability.windows.filter(
    (w) => new Date(w.startAt) < new Date(dayEnd) && new Date(w.endAt) > new Date(dayStart),
  )
  return { dateKey, state: windows.length > 0 ? 'FREE' : 'NO_TIME', windows }
}

function stateLabel(state: DayState): string {
  if (state === 'FREE') return '已确认有空'
  if (state === 'NO_TIME') return '明确无空'
  return '未填写'
}

export function AvailabilityPage() {
  const [availability, setAvailability] = useState<Availability | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [weekStart, setWeekStart] = useState<string>(() => {
    const today = todayShanghai()
    const d = new Date(`${today}T00:00:00Z`)
    const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
    return addDays(today, -dow)
  })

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

  const counts = useMemo(() => {
    return {
      free: cells.filter((c) => c.state === 'FREE').length,
      noTime: cells.filter((c) => c.state === 'NO_TIME').length,
      unknown: cells.filter((c) => c.state === 'UNKNOWN').length,
    }
  }, [cells])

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
    <div className="page">
      <header className="page-header">
        <div>
          <h1>我的可用时间</h1>
          <p className="muted">
            只影响你本人的安排；其他成员只能看到忙闲，看不到你的私人事项。
          </p>
        </div>
        <div className="version-badge">版本 v{availability.availabilityVersion}</div>
      </header>

      {loadError && (
        <div className="alert alert-error" role="alert">
          <strong>刷新失败。</strong>
          {loadError}。当前仍显示上次成功获取的数据（版本 v{availability.availabilityVersion}），你未保存的输入仍保留。
          <div className="actions">
            <button type="button" onClick={() => void load()}>
              重试刷新
            </button>
          </div>
        </div>
      )}

      <div className="legend">
        <span className="chip chip-free">已确认有空 {counts.free} 天</span>
        <span className="chip chip-none">明确无空 {counts.noTime} 天</span>
        <span className="chip chip-unknown">未填写 {counts.unknown} 天</span>
      </div>

      <section className="card">
        <div className="week-nav">
          <button onClick={() => setWeekStart(addDays(weekStart, -7))}>← 上一周</button>
          <strong>
            {weekStart} ~ {addDays(weekStart, 6)}
          </strong>
          <button onClick={() => setWeekStart(addDays(weekStart, 7))}>下一周 →</button>
        </div>

        <table className="week-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>状态</th>
              <th>已确认时段</th>
            </tr>
          </thead>
          <tbody>
            {cells.map((cell) => (
              <tr key={cell.dateKey} className={`row-${cell.state.toLowerCase()}`}>
                <td>{cell.dateKey}</td>
                <td>
                  <span className={`chip chip-${cell.state === 'FREE' ? 'free' : cell.state === 'NO_TIME' ? 'none' : 'unknown'}`}>
                    {stateLabel(cell.state)}
                  </span>
                </td>
                <td className="windows">
                  {cell.windows.length === 0
                    ? '—'
                    : cell.windows.map((w, i) => (
                        <span key={i} className="window">
                          {formatShanghai(w.startAt, false)}–{formatShanghai(w.endAt, false)}
                        </span>
                      ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <EditWeekPanel weekDays={weekDays} onSaved={load} />

      <ReusePanel weekStart={weekStart} availability={availability} onSaved={load} />

      <SingleDayPanel weekDays={weekDays} availability={availability} onSaved={load} />
    </div>
  )
}

// ---------------------------------------------------------------- edit week --

function EditWeekPanel({
  weekDays,
  onSaved,
}: {
  weekDays: string[]
  onSaved: () => Promise<void>
}) {
  const [selected, setSelected] = useState<Record<string, Set<number>>>({})
  // A preview belongs to the week it was requested for.  Storing the week with
  // the preview makes it invalid in the same render in which weekDays changes
  // (an effect alone would leave one frame where the old confirm button is
  // still live).  The sequence/ref pair also discards a late preview response.
  const weekKey = weekDays[0]
  const [previewState, setPreviewState] = useState<{ week: string; result: AvailabilityPreviewResult } | null>(null)
  const preview = previewState?.week === weekKey ? previewState.result : null
  const previewSeq = useRef(0)
  const currentWeek = useRef(weekKey)
  currentWeek.current = weekKey
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)

  function setPreview(result: AvailabilityPreviewResult | null) {
    setPreviewState(result ? { week: weekKey, result } : null)
  }

  useEffect(() => {
    // A new week invalidates the old preview, any in-flight preview request
    // and the busy state that old request may have left behind.
    previewSeq.current += 1
    setPreviewState(null)
    setError(null)
    setSavedMessage(null)
    setBusy(false)
  }, [weekKey])

  function toggle(dateKey: string, hour: number) {
    setPreview(null)
    setSavedMessage(null)
    setSelected((prev) => {
      const next = { ...prev }
      const set = new Set(next[dateKey] ?? [])
      if (set.has(hour)) set.delete(hour)
      else set.add(hour)
      next[dateKey] = set
      return next
    })
  }

  function buildWindows(): Interval[] {
    const out: Interval[] = []
    for (const day of weekDays) {
      const set = selected[day]
      if (!set || set.size === 0) continue
      const sorted = [...set].sort((a, b) => a - b)
      let start = sorted[0]
      let prev = sorted[0]
      for (let i = 1; i <= sorted.length; i++) {
        const cur = sorted[i]
        if (i === sorted.length || cur !== prev + 1) {
          out.push({
            startAt: shanghaiInstant(day, `${String(start).padStart(2, '0')}:00`),
            endAt: shanghaiInstant(day, `${String(prev + 1).padStart(2, '0')}:00`),
          })
          if (i < sorted.length) start = cur
        }
        prev = cur
      }
    }
    return out
  }

  async function onPreview() {
    setError(null)
    setSavedMessage(null)
    const windows = buildWindows()
    if (windows.length === 0) {
      setError('请先点选至少一个时间段')
      return
    }
    const seq = ++previewSeq.current
    const forWeek = weekKey
    setBusy(true)
    try {
      const result = await api.post<AvailabilityPreviewResult>(availabilityApi.preview, {
        mode: 'REPEAT',
        // A full week is the source; the backend expands it onto the target range.
        sourceRange: {
          startAt: shanghaiInstant(forWeek, '00:00'),
          endAt: shanghaiInstant(addDays(forWeek, 7), '00:00'),
        },
        targetRange: {
          startAt: shanghaiInstant(forWeek, '00:00'),
          endAt: shanghaiInstant(addDays(forWeek, 7), '00:00'),
        },
        windows,
        overwrite: false,
      })
      // A late response from a previous week must not resurrect its confirm
      // button, and must not replace a newer preview.
      if (seq !== previewSeq.current || currentWeek.current !== forWeek) return
      setPreviewState({ week: forWeek, result })
    } catch (err) {
      if (seq !== previewSeq.current || currentWeek.current !== forWeek) return
      void reportSaveError(err, setError, onSaved)
    } finally {
      if (seq === previewSeq.current && currentWeek.current === forWeek) setBusy(false)
    }
  }

  async function onConfirm() {
    if (!preview) return
    // Belt-and-braces before any PUT: the preview must be for the week that is
    // displayed right now, and its target range must be that whole week.
    const shownWeek = currentWeek.current
    const expectedStart = shanghaiInstant(shownWeek, '00:00')
    const expectedEnd = shanghaiInstant(addDays(shownWeek, 7), '00:00')
    if (previewState?.week !== shownWeek || preview.replaceRange.startAt !== expectedStart || preview.replaceRange.endAt !== expectedEnd) {
      setPreviewState(null)
      setError('周次已切换，旧预览已失效，请重新预览当前周。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api.put<AvailabilityUpdateResult>(availabilityApi.mine, {
        expectedVersion: preview.expectedVersion,
        replaceRange: preview.replaceRange,
        windows: preview.windows,
      })
      setPreview(null)
      setSelected({})
      setSavedMessage(
        result.affectedReservations.length > 0
          ? `已保存。注意：${result.affectedReservations.length} 个已排定时间落在新时段之外，需要重排。`
          : '已保存并确认本周可用时间。',
      )
      await onSaved()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AVAILABILITY_VERSION_CONFLICT') {
        // Another session saved first, so this preview is based on an old
        // version. Swapping in the new version would silently overwrite that
        // session's change, so drop the preview, keep the chosen slots, refresh
        // the data, and require a fresh preview before another attempt.
        setPreview(null)
        await onSaved()
        setError('可用时间已在其他会话更新。你点选的时段仍保留，请核对最新数据后重新点「预览」，再确认保存。')
      } else {
        await reportSaveError(err, setError, onSaved)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>填写本周可用时间</h2>
      <p className="muted">点选每天有空的时段，先预览再确认。未覆盖的日期保持“未填写”，不会当作有空。</p>

      <div className="grid-scroll">
        <table className="grid-table">
          <thead>
            <tr>
              <th>日期</th>
              {SLOT_START_HOURS.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weekDays.map((day) => (
              <tr key={day}>
                <th>{day.slice(5)}</th>
                {SLOT_START_HOURS.map((h) => {
                  const on = selected[day]?.has(h) ?? false
                  return (
                    <td key={h}>
                      <button
                        type="button"
                        className={`slot ${on ? 'slot-on' : ''}`}
                        aria-pressed={on}
                        aria-label={`${day} ${h}点`}
                        onClick={() => toggle(day, h)}
                      />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {savedMessage && <div className="alert alert-ok">{savedMessage}</div>}

      <div className="actions">
        <button onClick={onPreview} disabled={busy}>
          {busy ? '处理中…' : '预览'}
        </button>
        {preview && (
          <button className="primary" onClick={onConfirm} disabled={busy}>
            确认并保存（版本 v{preview.expectedVersion}）
          </button>
        )}
      </div>

      {preview && (
        <div className="preview-box">
          <h3>预览结果</h3>
          <p className="muted">
            将确认范围 {formatShanghai(preview.replaceRange.startAt)} ~{' '}
            {formatShanghai(preview.replaceRange.endAt)}，共 {preview.windows.length} 个时段。
            确认前不会写入。
          </p>
          <ul className="window-list">
            {preview.windows.map((w, i) => (
              <li key={i}>
                {formatShanghai(w.startAt)} – {formatShanghai(w.endAt, false)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

// --------------------------------------------------------------- reuse week --

function ReusePanel({
  weekStart,
  availability,
  onSaved,
}: {
  weekStart: string
  availability: Availability
  onSaved: () => Promise<void>
}) {
  const lastWeekStart = addDays(weekStart, -7)
  const weekKey = weekStart
  const [previewState, setPreviewState] = useState<{ week: string; result: AvailabilityPreviewResult } | null>(null)
  const preview = previewState?.week === weekKey ? previewState.result : null
  const previewSeq = useRef(0)
  const currentWeek = useRef(weekKey)
  currentWeek.current = weekKey
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  function setPreview(result: AvailabilityPreviewResult | null) {
    setPreviewState(result ? { week: weekKey, result } : null)
  }

  useEffect(() => {
    // The copied target week changed: retire the old preview and any response
    // that may still be in flight for it.
    previewSeq.current += 1
    setPreviewState(null)
    setError(null)
    setMessage(null)
    setBusy(false)
  }, [weekKey])

  const sourceCovered = availability.coverage.some(
    (c) =>
      new Date(c.startAt) <= new Date(shanghaiInstant(lastWeekStart, '00:00')) &&
      new Date(c.endAt) >= new Date(shanghaiInstant(weekStart, '00:00')),
  )

  async function onCheck() {
    setError(null)
    setMessage(null)
    const seq = ++previewSeq.current
    const forWeek = weekKey
    setBusy(true)
    try {
      const result = await api.post<AvailabilityPreviewResult>(availabilityApi.preview, {
        mode: 'COPY',
        sourceRange: {
          startAt: shanghaiInstant(addDays(forWeek, -7), '00:00'),
          endAt: shanghaiInstant(forWeek, '00:00'),
        },
        targetRange: {
          startAt: shanghaiInstant(forWeek, '00:00'),
          endAt: shanghaiInstant(addDays(forWeek, 7), '00:00'),
        },
        overwrite: false,
      })
      if (seq !== previewSeq.current || currentWeek.current !== forWeek) return
      setPreviewState({ week: forWeek, result })
    } catch (err) {
      if (seq !== previewSeq.current || currentWeek.current !== forWeek) return
      void reportSaveError(err, setError, onSaved)
    } finally {
      if (seq === previewSeq.current && currentWeek.current === forWeek) setBusy(false)
    }
  }

  async function onConfirm() {
    if (!preview) return
    const shownWeek = currentWeek.current
    const expectedStart = shanghaiInstant(shownWeek, '00:00')
    const expectedEnd = shanghaiInstant(addDays(shownWeek, 7), '00:00')
    if (previewState?.week !== shownWeek || preview.replaceRange.startAt !== expectedStart || preview.replaceRange.endAt !== expectedEnd) {
      setPreviewState(null)
      setError('周次已切换，旧复用预览已失效，请重新检查上周并预览。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api.put<AvailabilityUpdateResult>(availabilityApi.mine, {
        expectedVersion: preview.expectedVersion,
        replaceRange: preview.replaceRange,
        windows: preview.windows,
      })
      setPreview(null)
      setMessage(
        result.affectedReservations.length > 0
          ? `已复用上周安排。${result.affectedReservations.length} 个已排定时间需要重排。`
          : '已复用上周可用时间。',
      )
      await onSaved()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AVAILABILITY_VERSION_CONFLICT') {
        // Same rule as the week editor: the preview was computed against an old
        // version, so it must not be replayed. Refresh and ask for a new check.
        setPreview(null)
        await onSaved()
        setError('可用时间已在其他会话更新。请核对最新数据后重新点「检查上周并预览」，再确认复用。')
      } else {
        await reportSaveError(err, setError, onSaved)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>复用上周</h2>
      <p className="muted">
        把上周（{lastWeekStart} 起）已确认的时段复制到本周。已有的确认范围会被保留，不会被静默覆盖。
      </p>
      {!sourceCovered && (
        <div className="alert alert-warn">
          上周尚未完整确认，复用前请先确认上周可用时间，或手动填写本周。
        </div>
      )}
      {error && <div className="alert alert-error">{error}</div>}
      {message && <div className="alert alert-ok">{message}</div>}
      <div className="actions">
        <button onClick={onCheck} disabled={busy || !sourceCovered}>
          {busy ? '检查中…' : '检查上周并预览'}
        </button>
        {preview && (
          <button className="primary" onClick={onConfirm} disabled={busy}>
            确认复用（{preview.windows.length} 个时段）
          </button>
        )}
      </div>
      {preview && (
        <ul className="window-list">
          {preview.windows.map((w, i) => (
            <li key={i}>
              {formatShanghai(w.startAt)} – {formatShanghai(w.endAt, false)}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ---------------------------------------------------------------- single day --

function SingleDayPanel({
  weekDays,
  availability,
  onSaved,
}: {
  weekDays: string[]
  availability: Availability
  onSaved: () => Promise<void>
}) {
  const [dateKey, setDateKey] = useState(weekDays[0])
  const [startTime, setStartTime] = useState('19:00')
  const [endTime, setEndTime] = useState('21:00')
  const [noTime, setNoTime] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  // The version this form is being edited against. It advances only when there
  // are no unsaved edits, or after the user has explicitly reviewed the newer
  // data — never automatically while they are typing. Submitting an edit with
  // the old version makes the server reject a silent overwrite with 409.
  const [baseVersion, setBaseVersion] = useState(availability.availabilityVersion)
  const [dirty, setDirty] = useState(false)

  // The date select only lists the displayed week. After switching weeks the
  // old date is no longer an option; browsers then *show* the first option while
  // the state still held the previous week's date — and the PUT wrote there.
  // Follow the new week immediately, and submit the same derived date the select
  // shows (so there is no render/effect window where they can disagree).
  const activeDate = weekDays.includes(dateKey) ? dateKey : weekDays[0]

  useEffect(() => {
    if (!weekDays.includes(dateKey)) {
      setDateKey(weekDays[0])
      setMessage(null)
      setError(null)
    }
  }, [dateKey, weekDays])

  useEffect(() => {
    if (!dirty) setBaseVersion(availability.availabilityVersion)
  }, [availability.availabilityVersion, dirty])

  const current = dayStateFor(activeDate, availability)
  const needsReview = dirty && availability.availabilityVersion !== baseVersion

  function edit(apply: () => void) {
    setDirty(true)
    apply()
  }

  async function onSave() {
    if (needsReview) return
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const windows: Interval[] = noTime
        ? []
        : [
            {
              startAt: shanghaiInstant(activeDate, startTime),
              endAt: shanghaiInstant(activeDate, endTime),
            },
          ]
      if (!noTime && startTime >= endTime) {
        setError('结束时间必须晚于开始时间')
        setBusy(false)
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
    <section className="card">
      <h2>只改单日</h2>
      <p className="muted">
        当天当前状态：<strong>{stateLabel(current.state)}</strong>。修改只影响这一天。
      </p>

      {needsReview && (
        <div className="alert alert-warn" role="status">
          <strong>
            可用时间已在其他会话更新（版本 v{baseVersion} → v{availability.availabilityVersion}）。
          </strong>
          <p>
            你尚未保存的单日输入仍保留，但它基于旧版本。上方表格已经是该账号的最新数据，请先核对；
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
          <select value={activeDate} onChange={(e) => edit(() => setDateKey(e.target.value))}>
            {weekDays.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label>
          开始
          <input
            type="time"
            value={startTime}
            onChange={(e) => edit(() => setStartTime(e.target.value))}
            disabled={noTime}
          />
        </label>
        <label>
          结束
          <input
            type="time"
            value={endTime}
            onChange={(e) => edit(() => setEndTime(e.target.value))}
            disabled={noTime}
          />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={noTime} onChange={(e) => edit(() => setNoTime(e.target.checked))} />
          当天明确无空
        </label>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {message && <div className="alert alert-ok">{message}</div>}

      <div className="actions">
        <button onClick={onSave} disabled={busy || needsReview} title={needsReview ? '请先核对最新数据' : undefined}>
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
