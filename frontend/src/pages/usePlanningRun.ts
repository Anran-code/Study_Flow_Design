import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import type { Interval } from '../api/types'

export interface Run {
  runId: string
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'TIMED_OUT' | 'FAILED' | 'CANCELLED'
  proposalId: string | null
  error: { code: string } | null
  outcome: {
    kind: 'FEASIBLE' | 'NEEDS_INPUT' | 'NOT_FOUND' | 'INFEASIBLE'
    reason?: string
    violations?: { code: string }[]
  } | null
  diagnostics?: {
    algorithm?: string
    preference?: string
    model?: { status: string; reasonCode: string; calls: number }
  }
}

export interface PlanningBody {
  clientRequestId: string
  operation: 'GENERATE' | 'REPLAN'
  basePlanRevisionId: string | null
  planningBoundary: Interval & { source: 'USER_LIMIT' }
  algorithm: string
  preference: string | null
  assistantEnabled: boolean
  intentText: string
  expectedTaskIds?: string[]
  adjustTaskIds?: string[]
  expectedInputVersion?: number
}

// Keep an exact POST only until a run ID is known. After that recovery is read-only.
type Pending = { body: PlanningBody } | { runId: string }

function restore(key: string): Pending | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    return (saved?.body?.clientRequestId || saved?.runId) ? saved : null
  } catch {
    return null
  }
}

function rejected(err: ApiError) {
  switch (err.code) {
    case 'PLANNING_ALREADY_ACTIVE': return '已有排程正在进行，请稍后刷新草案与计划。'
    case 'PLANNING_BUSY': return '排程队列已满，请稍后重试。'
    case 'STALE_PROPOSAL': return '正式计划已更新，请刷新后重新排程。'
    case 'TASK_LIST_CHANGED': return '排程依据已变化，未生成草案。请刷新页面，核对任务、偏好和重排范围后再试。'
    case 'REQUEST_ID_REUSED': return '原请求与当前内容不一致，请刷新后核对草案。'
    case 'FORBIDDEN': return '当前账号没有排程权限，请联系管理者。'
    default: return '无法处理本次排程，请核对时间范围和任务后重试。'
  }
}

export function usePlanningRun(url: string, onReady: (id: string) => void) {
  const { me } = useAuth()
  const key = 'studyflow:planning:' + JSON.stringify([me?.personId, url])
  const [pending, setPending] = useState(() => restore(key))
  const [run, setRun] = useState<Run | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef<AbortController | null>(null)

  const remember = useCallback((request: Pending | null) => {
    setPending(request)
    try {
      if (request) sessionStorage.setItem(key, JSON.stringify(request))
      else sessionStorage.removeItem(key)
    } catch {
      // Storage can be disabled. In-memory retries are still available.
    }
  }, [key])

  const send = useCallback(async (request: Pending) => {
    if (inFlight.current) return
    const controller = new AbortController()
    inFlight.current = controller
    const timeout = window.setTimeout(() => controller.abort('timeout'), 12000)
    const options = { signal: controller.signal }
    setBusy(true)
    setError('')
    if ('body' in request) setRun(null)
    remember(request)
    try {
      const result = 'body' in request
        ? await api.post<Run>(url, request.body, options)
        : await api.get<Run>(url + '/' + encodeURIComponent(request.runId), options)
      if (controller.signal.aborted && controller.signal.reason !== 'timeout') return
      if (!result?.runId || !result.status) throw new Error('Incomplete planning response')
      setRun(result)
      if (result.status === 'QUEUED' || result.status === 'RUNNING') {
        remember({ runId: result.runId })
      } else {
        remember(null)
        if (result.proposalId) onReady(result.proposalId)
      }
    } catch (err) {
      if (controller.signal.aborted && controller.signal.reason !== 'timeout') return
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 &&
          err.status !== 401 && err.status !== 408 && err.code !== 'CSRF_FAILED') {
        remember(null)
        setError(rejected(err))
      } else {
        setError('body' in request
          ? '未收到创建结果。核实会沿用原请求，不会重复创建草案。'
          : '暂时无法读取进度。可用原运行编号继续查询。')
      }
    } finally {
      clearTimeout(timeout)
      inFlight.current = null
      setBusy(false)
    }
  }, [onReady, remember, url])

  useEffect(() => () => inFlight.current?.abort(), [])
  useEffect(() => {
    if (!pending || !('runId' in pending) || busy || error) return
    const timer = window.setTimeout(() => void send(pending), 1000)
    return () => clearTimeout(timer)
  }, [busy, error, pending, send])

  return {
    pending, busy, run, error, send,
    dismiss() {
      remember(null)
      setRun(null)
      setError('已停止核实。此操作不会取消已受理的排程，请先刷新草案再决定是否重新提交。')
    },
  }
}
