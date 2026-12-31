import { useState, type FormEvent } from 'react'
import { Clock3 } from 'lucide-react'
import { ApiError, api } from '../api/client'
import { feedbackApi } from '../api/endpoints'
import type { ProgressImpact, ProgressReport, Task } from '../api/types'
import { useAssignmentContext } from '../app/useAssignmentContext'
import { formatShanghai, toShanghaiInput } from '../lib/time'
import { chipClass, impactHelpText, impactLabel, localToInstant, progressSummary } from '../lib/feedback'

function describeProgressError(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败，请稍后重试。'
  if (err.isAmbiguous) return '请求没有收到响应，请刷新页面核对进度是否已保存。'
  switch (err.code) {
    case 'STALE_INPUT': return '作业输入已变化（任务状态、偏好或进度被更新），你的输入已保留；请刷新后重试。'
    case 'NOT_IN_PROGRESS': return '任务已不在进行中，上次补报已被清除；请刷新后核对状态。'
    case 'HANDOFF_TOO_EARLY': return '预计交接时间早于当前时间加剩余工时，请核对后填写。'
    case 'FORBIDDEN': return '只有任务负责人本人可以补报进度。'
    case 'TASK_BLOCKED': return '任务已阻塞，请先解除阻塞。'
    case 'NOT_FOUND': return '任务不存在或已不可访问。'
    default: return `补报失败（${err.code}）`
  }
}

export function ProgressReportForm({
  task,
  current,
  inputVersion,
  onSaved,
  onCancel,
}: {
  task: Task
  current: ProgressReport | null
  inputVersion: number
  onSaved: (impact: ProgressImpact) => void
  onCancel: () => void
}) {
  const { workspaceId, assignmentId } = useAssignmentContext()
  const [remaining, setRemaining] = useState(current?.remainingMinutes?.toString() ?? '')
  const [handoff, setHandoff] = useState(current?.expectedHandoffAt ? toShanghaiInput(current.expectedHandoffAt).slice(0, 16) : '')
  const [unknown, setUnknown] = useState(current ? current.expectedHandoffAt === null : false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    const minutes = Number(remaining)
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      setError('剩余工时需为 1 到 10080 的整数分钟。')
      return
    }
    if (!unknown && !handoff) {
      setError('请填写预计可交接时间，或勾选「暂时无法估计」。')
      return
    }
    const expectedHandoffAt = unknown ? null : localToInstant(handoff)
    if (expectedHandoffAt) {
      const earliest = Date.now() + minutes * 60_000
      if (Date.parse(expectedHandoffAt) < earliest) {
        setError('预计交接时间不能早于当前时间加剩余工时。')
        return
      }
    }
    setBusy(true); setError('')
    try {
      const impact = await api.put<ProgressImpact>(feedbackApi.taskProgress(workspaceId, assignmentId, task.id), {
        expectedInputVersion: inputVersion,
        remainingMinutes: minutes,
        expectedHandoffAt,
      })
      onSaved(impact)
    } catch (err) {
      setError(describeProgressError(err))
    } finally { setBusy(false) }
  }

  return <form className="progress-form" onSubmit={submit}>
    <div className="between">
      <strong>补报剩余工时与预计交接</strong>
      <small>只会更新进度；不会代替组长验收。</small>
    </div>
    <div className="form-row">
      <label>剩余工时（分钟）
        <input aria-label="剩余工时（分钟）" type="number" min="1" max="10080" step="1" required
          value={remaining} disabled={busy} onChange={(e) => { setRemaining(e.target.value); setError('') }} />
      </label>
      <label>预计可交接时间（北京时间）
        <input aria-label="预计可交接时间" type="datetime-local" step={60} value={handoff}
          disabled={busy || unknown} onChange={(e) => { setHandoff(e.target.value); setError('') }} />
      </label>
    </div>
    <label className="checkbox"><input type="checkbox" checked={unknown} disabled={busy}
      onChange={(e) => { setUnknown(e.target.checked); setError('') }} />暂时无法估计（标记为「交接时间未知」）</label>
    <p className="muted">补报只代表预计，不构成验收。提交验收或任务状态变化后会清除上次补报；交接时间未知时，排程不会猜测后续开工时间，而是提示补报或等待验收。</p>
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    <div className="row">
      <button type="submit" className="primary" disabled={busy}>{busy ? '保存中…' : '保存补报'}</button>
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </form>
}

export function ProgressImpactPanel({
  impact,
  tasks,
  onSelect,
}: {
  impact: ProgressImpact | null
  tasks: Task[]
  onSelect?: (taskId: string) => void
}) {
  if (!impact) return null
  const titles = new Map(tasks.map((t) => [t.id, t.title]))
  const people = new Map(tasks.map((t) => [t.id, t.personId]))
  return <section className="card progress-impact" aria-label="进度与交接影响">
    <div className="between">
      <div>
        <h2><Clock3 />进度与交接影响</h2>
        <p className="muted">本组可见当前进度、交接与影响；已有 {impact.preferenceCount} 名成员填写排程偏好（不显示偏好明细）。</p>
      </div>
      <span className="chip chip-unknown">{impact.impacts.length} 项</span>
    </div>
    {impact.impacts.length === 0
      ? <p className="muted">当前没有需要提示的进度或交接影响。</p>
      : <div className="impact-list">
        {impact.impacts.map((item) => {
          const title = titles.get(item.taskId) ?? item.taskId
          return <div className="impact-row" key={item.taskId}>
            <div className="between">
              <div className="row">
                <strong>{title}</strong>
                <span className={chipClass(item.reason)}>{impactLabel(item.reason)}</span>
              </div>
              {onSelect && <button type="button" className="link" onClick={() => onSelect(item.taskId)}>查看任务</button>}
            </div>
            <p>{impactHelpText(item.reason)}</p>
            <p className="muted">
              负责人 {people.get(item.taskId) ?? '—'} · 计划结束 {item.plannedEndAt ? formatShanghai(item.plannedEndAt) : '未排程'} · 状态变化 {item.stateChangedAt ? formatShanghai(item.stateChangedAt) : '—'}
            </p>
            {item.progress && <p>已补报：{progressSummary(item.progress)}</p>}
            {item.affectedTaskIds.length > 0 && <p className="muted">
              影响后续：{item.affectedTaskIds.map((id) => titles.get(id) ?? id).join('、')}
            </p>}
          </div>
        })}
      </div>}
  </section>
}
