import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CalendarDays, Clock3, Plus, SlidersHorizontal, X } from 'lucide-react'
import { ApiError, api } from '../api/client'
import { feedbackApi } from '../api/endpoints'
import type { MyPreferenceResponse, PreferenceKind, PreferencePriority, PreferenceWindow, SchedulingPreference } from '../api/types'
import { useAssignmentContext } from '../app/useAssignmentContext'
import { formatShanghai } from '../lib/time'
import { instantToLocal, localToInstant } from '../lib/feedback'

interface WindowDraft {
  key: string
  kind: PreferenceKind
  priority: PreferencePriority
  start: string
  end: string
}

function makeKeyRef() {
  let n = 0
  return () => `w${++n}`
}

function defaultWindow(kind: PreferenceKind): Omit<WindowDraft, 'key'> {
  const day = formatShanghai(new Date(Date.now() + 86400000).toISOString()).slice(0, 10)
  return kind === 'PREFER'
    ? { kind, priority: 'IMPORTANT', start: `${day}T09:30`, end: `${day}T10:30` }
    : { kind, priority: 'NORMAL', start: `${day}T12:00`, end: `${day}T13:00` }
}

function toDrafts(pref: SchedulingPreference | null, makeKey: () => string): WindowDraft[] {
  return (pref?.windows ?? []).map((w) => ({
    key: makeKey(), kind: w.kind, priority: w.priority, start: instantToLocal(w.startAt), end: instantToLocal(w.endAt),
  }))
}

function describe(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败，请稍后重试。'
  if (err.isAmbiguous) return '请求没有收到响应，请刷新确认是否已保存。'
  switch (err.code) {
    case 'STALE_INPUT': return '作业输入已变化（任务、日历、进度或偏好被更新）。'
    case 'FORBIDDEN': return '当前账号无权修改这份作业的偏好。'
    case 'NOT_FOUND': return '作业不存在或你已不是该小组成员。'
    default: return `保存失败（${err.code}）`
  }
}

export function PreferencePage() {
  const { workspaceId, assignmentId, assignment } = useAssignmentContext()
  const writable = assignment.lifecycle === 'ACTIVE'
  const keyRef = useRef(makeKeyRef())
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [stale, setStale] = useState(false)
  const [version, setVersion] = useState(0)
  const [saved, setSaved] = useState<SchedulingPreference | null>(null)
  const [windows, setWindows] = useState<WindowDraft[]>([])
  const [allowEarlier, setAllowEarlier] = useState(false)
  const [noticeMinutes, setNoticeMinutes] = useState('0')
  const [dirty, setDirty] = useState(false)

  const applyServer = useCallback((r: MyPreferenceResponse) => {
    setVersion(r.inputVersion)
    setSaved(r.preference)
    setWindows(toDrafts(r.preference, () => keyRef.current()))
    setAllowEarlier(r.preference?.allowEarlier ?? false)
    setNoticeMinutes(String(r.preference?.noticeMinutes ?? 0))
    setDirty(false)
    setStale(false)
  }, [])

  const load = useCallback(async () => {
    setLoading(true); setError(''); setMessage('')
    try {
      const r = await api.get<MyPreferenceResponse>(feedbackApi.preference(workspaceId, assignmentId))
      applyServer(r)
      setLoaded(true)
    } catch (err) {
      setError(describe(err))
    } finally {
      setLoading(false)
    }
  }, [workspaceId, assignmentId, applyServer])

  useEffect(() => { void load() }, [load])

  function touch() { setDirty(true); setMessage(''); setError(''); setStale(false) }

  function refreshLatest() {
    void (async () => {
      setLoading(true); setError('')
      try {
        const r = await api.get<MyPreferenceResponse>(feedbackApi.preference(workspaceId, assignmentId))
        setVersion(r.inputVersion); setSaved(r.preference); setStale(false); setLoaded(true)
        setMessage(`已刷新到最新版本 v${r.inputVersion}；你的未保存编辑仍保留，请核对后重新保存。`)
      } catch (err) {
        setError(describe(err))
      } finally { setLoading(false) }
    })()
  }

  function addWindow(kind: PreferenceKind) {
    if (windows.length >= 32) { setError('最多保存 32 条偏好时段。'); return }
    setWindows([...windows, { key: keyRef.current(), ...defaultWindow(kind) }])
    touch()
  }

  function editWindow(key: string, patch: Partial<WindowDraft>) {
    setWindows(windows.map((w) => w.key === key ? { ...w, ...patch } : w))
    touch()
  }

  function removeWindow(key: string) {
    setWindows(windows.filter((w) => w.key !== key))
    touch()
  }

  function toggleEarlier(checked: boolean) {
    setAllowEarlier(checked)
    if (checked && Number(noticeMinutes) === 0) setNoticeMinutes('30')
    touch()
  }

  function handleWriteError(err: unknown) {
    if (err instanceof ApiError && err.code === 'STALE_INPUT') {
      setStale(true)
      setError('作业输入已变化（任务、日历、进度或偏好被更新）。你的编辑已保留、尚未保存；请刷新最新版本后核对再保存。')
      return
    }
    setError(describe(err))
  }

  async function save() {
    const mapped: PreferenceWindow[] = []
    for (const row of windows) {
      if (!row.start || !row.end) { setError('请填写每条偏好时段的开始和结束时间。'); return }
      const startAt = localToInstant(row.start)
      const endAt = localToInstant(row.end)
      if (Date.parse(startAt) >= Date.parse(endAt)) { setError('结束时间必须晚于开始时间。'); return }
      mapped.push({ kind: row.kind, priority: row.priority, startAt, endAt })
    }
    if (windows.length > 32) { setError('最多保存 32 条偏好时段。'); return }
    const n = Number(noticeMinutes)
    if (!Number.isInteger(n) || n < 0 || n > 10080) { setError('最短提前通知需为 0 到 10080 的整数分钟。'); return }
    setSaving(true); setError(''); setMessage('')
    try {
      const r = await api.put<MyPreferenceResponse>(feedbackApi.preference(workspaceId, assignmentId), {
        expectedInputVersion: version,
        preference: { windows: mapped, allowEarlier, noticeMinutes: n },
      })
      setVersion(r.inputVersion); setSaved(r.preference)
      if (r.preference) {
        setWindows(toDrafts(r.preference, () => keyRef.current()))
        setAllowEarlier(r.preference.allowEarlier)
        setNoticeMinutes(String(r.preference.noticeMinutes))
      }
      setDirty(false); setStale(false)
      setMessage(`已保存偏好（作业输入版本 v${r.inputVersion}）。旧草案已失效，请重新排程；已发布计划保持原状。`)
    } catch (err) {
      handleWriteError(err)
    } finally { setSaving(false) }
  }

  async function withdraw() {
    if (!saved) return
    if (!confirm('撤回已保存的排程偏好？撤回后不再参与本次排程，已发布计划保持原状。')) return
    setSaving(true); setError(''); setMessage('')
    try {
      const r = await api.put<MyPreferenceResponse>(feedbackApi.preference(workspaceId, assignmentId), {
        expectedInputVersion: version, preference: null,
      })
      setVersion(r.inputVersion); setSaved(null); setWindows([]); setAllowEarlier(false); setNoticeMinutes('0')
      setDirty(false); setStale(false)
      setMessage('已撤回偏好；不再参与排程，已发布计划保持原状。')
    } catch (err) {
      handleWriteError(err)
    } finally { setSaving(false) }
  }

  const status = stale ? '待刷新' : dirty ? '有未保存修改' : saved ? '已保存' : '未填写'
  const statusClass = stale ? 'chip chip-warn' : dirty ? 'chip chip-pending' : saved ? 'chip chip-ok' : 'chip chip-unknown'

  return <div className="page preference-page">
    <header className="page-header">
      <div>
        <h1>我的排程偏好</h1>
        <p className="muted">只影响你自己。没有可用时间时请先修改日历；偏好用于本次作业的排程，不能替代硬约束。</p>
      </div>
      <div className="row">
        <span className={statusClass} role="status">{loading && !loaded ? '读取中' : status}</span>
        <span className="chip chip-unknown">输入版本 v{version}</span>
      </div>
    </header>

    {!writable && <p className="notice">作业已结束或归档，偏好为只读，不能修改或撤回。</p>}
    <div className="notice"><strong>隐私：</strong>只有你本人能查看和修改偏好；组长只看到参与人数和影响类别，不会看到你的偏好明细。偏好通过结构化时段填写，系统不接收个人自由文本。</div>
    {error && <div className="alert alert-error between" role="alert">
      <span>{error}</span>
      {stale && <button type="button" onClick={refreshLatest} disabled={loading}>刷新最新版本</button>}
    </div>}
    {message && <div className="alert alert-ok" role="status">{message}</div>}

    {loading && !loaded && !error ? <p className="muted">正在读取偏好…</p> : loaded && <>
      <div className="preference-grid">
        <section className="card">
          <h2><CalendarDays />不可用时间</h2>
          <p className="muted">有课或已被其他作业占用的时间，请先在「我的可用时间」维护。这里的首选/避开时段只是软偏好，不能代替不可用日历。</p>
          <Link className="step-link" to="/availability">去我的可用时间 <ArrowRight /></Link>
        </section>
        <section className="card">
          <h2><Clock3 />调整意愿</h2>
          <label className="checkbox pref-check"><input type="checkbox" checked={allowEarlier} disabled={!writable || saving} onChange={(e) => toggleEarlier(e.target.checked)} />接受提前开始的建议</label>
          <p className="muted">仅针对你已有的任务。已填写偏好时默认不提前；不勾选时保留原时段。允许提前还需同时满足连续空闲和最短通知时间。</p>
          <div className="form-row">
            <label>最短提前通知（分钟）
              <input aria-label="最短提前通知（分钟）" type="number" min="0" max="10080" step="1" value={noticeMinutes}
                disabled={!writable || saving || !allowEarlier} onChange={(e) => { setNoticeMinutes(e.target.value); touch() }} />
            </label>
          </div>
          <small>0–10080 分钟；只有勾选「接受提前」后才参与提前安排校验。</small>
        </section>
      </div>

      <section className="card">
        <div className="between">
          <h2><SlidersHorizontal />偏好时段</h2>
          <span className="muted">{windows.length} / 32 条</span>
        </div>
        <p className="muted">首选时段：希望你的待办完整落入该时段；避开时段：希望你的待办不要与该时段重叠。端点相接不算重叠，已结束的时段不计分。每条规则最多计一次。</p>
        {windows.length === 0
          ? <p className="notice">还没有偏好时段。可以添加首选/避开时段，或只设置提前意愿；不填写偏好时保持「未填写」。</p>
          : <div className="pref-window-list">
            {windows.map((w) => <div className="pref-window-row" key={w.key}>
              <label>类型
                <select aria-label="偏好类型" value={w.kind} disabled={!writable || saving}
                  onChange={(e) => editWindow(w.key, { kind: e.target.value as PreferenceKind })}>
                  <option value="PREFER">首选时段</option>
                  <option value="AVOID">尽量避开</option>
                </select>
              </label>
              <label>优先级
                <select aria-label="优先级" value={w.priority} disabled={!writable || saving}
                  onChange={(e) => editWindow(w.key, { priority: e.target.value as PreferencePriority })}>
                  <option value="IMPORTANT">重要（2 分）</option>
                  <option value="NORMAL">一般（1 分）</option>
                </select>
              </label>
              <label>开始（北京时间）
                <input aria-label="开始时间" type="datetime-local" step={60} value={w.start} disabled={!writable || saving}
                  onChange={(e) => editWindow(w.key, { start: e.target.value })} />
              </label>
              <label>结束（北京时间）
                <input aria-label="结束时间" type="datetime-local" step={60} value={w.end} disabled={!writable || saving}
                  onChange={(e) => editWindow(w.key, { end: e.target.value })} />
              </label>
              <button type="button" className="icon pref-remove" aria-label="删除这条偏好" title="删除" disabled={!writable || saving}
                onClick={() => removeWindow(w.key)}><X /></button>
            </div>)}
          </div>}
        <div className="pref-toolbar">
          <button type="button" disabled={!writable || saving || loading || windows.length >= 32} onClick={() => addWindow('PREFER')}><Plus />添加首选时段</button>
          <button type="button" disabled={!writable || saving || loading || windows.length >= 32} onClick={() => addWindow('AVOID')}><Plus />添加避开时段</button>
        </div>
      </section>

      <section className="card">
        <div className="between pref-save-bar">
          <div>
            <h2>保存</h2>
            <p className="muted">保存后作业输入版本递增，旧草案失效，需要重新排程；已发布计划保持原状。撤回会移除当前偏好，也不再参与排程。</p>
          </div>
          <div className="row">
            {dirty && <button type="button" disabled={saving} onClick={() => void load()}>放弃修改</button>}
            {saved && <button type="button" disabled={saving || !writable} onClick={() => void withdraw()}>撤回偏好</button>}
            <button type="button" className="primary" disabled={!writable || saving || loading || !dirty} onClick={() => void save()}>
              {saving ? '保存中…' : saved ? '保存修改' : '保存偏好'}
            </button>
          </div>
        </div>
      </section>
    </>}
  </div>
}
