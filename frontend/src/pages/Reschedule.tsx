import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, api } from '../api/client'
import type { Interval } from '../api/types'
import { violationLabel } from '../lib/planning'
import { toShanghaiInput } from '../lib/time'

interface Run {
  runId: string
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'TIMED_OUT' | 'FAILED' | 'CANCELLED'
  proposalId: string | null
  error: { code: string } | null
  outcome: {
    kind: 'FEASIBLE' | 'NEEDS_INPUT' | 'NOT_FOUND' | 'INFEASIBLE'
    reason?: string
    violations?: { code: string }[]
  } | null
}

function explain(run: Run) {
  if (run.status === 'TIMED_OUT') return '排程超时，请稍后再试。'
  if (run.status === 'CANCELLED') return '本次排程已取消。'
  if (run.error?.code === 'STALE_PROPOSAL') return '排程期间输入已变更，请刷新后重新排程。'
  const outcome = run.outcome
  if (outcome?.kind === 'NEEDS_INPUT') {
    const codes = new Set(outcome.violations?.map((v) => v.code))
    if (outcome.reason === 'FIXED_CONFLICT' || !codes.size) codes.add(outcome.reason ?? '')
    return [...codes].map(violationLabel).join('。')
  }
  if (outcome?.kind === 'NOT_FOUND') return '搜索预算内未找到方案，可以更换算法或调整时间范围。'
  if (outcome?.kind === 'INFEASIBLE') return '当前约束下没有可行排程，请检查任务工时、截止时间和可用时间。'
  return '未生成新草案，请刷新后重试。'
}

interface Props {
  url: string
  revisionId: string | null
  boundary: Interval
  disabled: boolean
  onReady: () => void
}

export function Reschedule({ url, revisionId, boundary, disabled, onReady }: Props) {
  const [submitting, setSubmitting] = useState(false)
  const [run, setRun] = useState<Run | null>(null)
  const [message, setMessage] = useState('')
  const active = run?.status === 'QUEUED' || run?.status === 'RUNNING'

  useEffect(() => {
    if (!run) return
    if (!active) {
      if (run.proposalId) onReady()
      else setMessage(explain(run))
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const next = await api.get<Run>(`${url}/${run.runId}`, { signal: controller.signal })
        if (!controller.signal.aborted) setRun(next)
      } catch {
        if (!controller.signal.aborted) {
          setRun(null)
          setMessage('排程已提交，暂时无法读取进度。请稍后刷新草案与计划。')
        }
      }
    }, 1000)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, run, url, onReady])

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const startAt = form.get('start') + '+08:00'
    const endAt = form.get('end') + '+08:00'
    setMessage('')
    setRun(null)
    if (Date.parse(endAt) <= Math.max(Date.now(), Date.parse(startAt))) {
      setMessage(violationLabel('INVALID_BOUNDARY'))
      return
    }
    setSubmitting(true)
    try {
      setRun(await api.post<Run>(url, {
        clientRequestId: crypto.randomUUID(),
        operation: revisionId ? 'REPLAN' : 'GENERATE',
        basePlanRevisionId: revisionId,
        planningBoundary: { startAt, endAt, source: 'USER_LIMIT' },
        preference: revisionId ? 'KEEP_CURRENT' : 'EARLY_FINISH',
        algorithm: form.get('algorithm'),
      }))
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PLANNING_ALREADY_ACTIVE') {
        setMessage('已有排程正在进行，请稍后刷新草案与计划。')
      } else if (err instanceof ApiError && err.code === 'PLANNING_BUSY') {
        setMessage('排程队列已满，请稍后重试。')
      } else if (err instanceof ApiError && err.code === 'STALE_PROPOSAL') {
        setMessage('正式计划已更新，请刷新后重新排程。')
      } else {
        setMessage('未能获取排程结果，请先刷新草案与计划，查看是否已生成。')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <details>
      <summary>重新排程</summary>
      <p className="muted">默认沿用最近过期草案的时间范围（北京时间）。请核对后选择算法，系统将读取最新任务和可用时间。</p>
      <form className="form-row" onSubmit={start} key={boundary.startAt + boundary.endAt}>
        <label>
          开始时间
          <input required type="datetime-local" step="1" name="start" defaultValue={toShanghaiInput(boundary.startAt)} />
        </label>
        <label>
          结束时间
          <input required type="datetime-local" step="1" name="end" defaultValue={toShanghaiInput(boundary.endAt)} />
        </label>
        <label>
          排程算法
          <select name="algorithm" required defaultValue="">
            <option value="" disabled>请选择算法</option>
            <option value="LIGHTWEIGHT">轻量排程</option>
            <option value="CP_SAT">CP-SAT</option>
          </select>
        </label>
        <button className="primary" disabled={disabled || submitting || active}>
          {active || submitting ? '排程中…' : '生成新草案'}
        </button>
      </form>
      {message && <p className="alert alert-warn" role="status">{message}</p>}
    </details>
  )
}
