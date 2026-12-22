import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { api } from '../api/client'
import type { Membership, Task } from '../api/types'
import { canManage, useAuth } from '../auth/AuthContext'

export interface Group {
  id: string
  name: string
  role: Membership['role']
  kind: 'PERSONAL' | 'GROUP'
  members: { id: string; login: string; role: Membership['role'] }[]
  pending: { id: string; login: string }[]
}

export type WorkItem = Omit<Task, 'requirementIds' | 'assignmentId'> & {
  startAt: string | null
  endAt: string | null
  blockedReason: string | null
}

export interface Assignment {
  id: string
  workspaceId: string
  title: string
  description: string | null
  deadline: string | null
  revision: number | null
  lifecycle: 'ACTIVE'|'COMPLETED'|'ARCHIVED'
  completedAt: string|null
  completedBy: string|null
  coveredCount: number
  requirementCount: number
  unconfirmed: number
  tasks: WorkItem[]
}

interface Snapshot {
  assignments: Assignment[]
  groups: Group[]
  invitations: { id: string; assignmentId: string; title: string; groupName: string; inviter: string }[]
}

interface Context extends Snapshot {
  group?: Group
  current?: Assignment
  select: (id: string) => void
  reload: () => Promise<void>
  loading: boolean
  error: string
}

const Board = createContext<Context | null>(null)

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  const { pathname } = useLocation()
  const key = 'studyflow:assignment:' + me!.personId
  const [chosen, setChosen] = useState(() => {
    try { return sessionStorage.getItem(key) } catch { return null }
  })
  const [data, setData] = useState<Snapshot | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const seq = useRef(0)
  const reload = useCallback(async () => {
    const ticket = ++seq.current
    setLoading(true)
    try {
      const result = await api.get<Snapshot>('/api/me/workbench')
      if (ticket !== seq.current) return
      result.assignments.forEach((p, i) => {
        p.title ||= '未命名作业 ' + (i + 1)
        p.tasks.forEach((t, n) => { t.title ||= '未命名任务 ' + (n + 1) })
      })
      setData(result)
      setError('')
    } catch {
      if (ticket === seq.current) setError('工作台更新失败，请重试。')
    } finally {
      if (ticket === seq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
    if (pathname !== '/workbench') return
    const refresh = () => { if (document.visibilityState === 'visible') void reload() }
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, 30000)
    return () => {
      window.removeEventListener('focus', refresh)
      clearInterval(timer)
    }
  }, [pathname, reload])

  function select(id: string) {
    setChosen(id)
    try { sessionStorage.setItem(key, id) } catch { /* This tab can still switch assignments. */ }
  }

  if (!data) return <div className="boot">{error ? <>
    {error} <button onClick={reload}>重试</button>
  </> : '正在打开工作台…'}</div>

  const manages = (a: Assignment) => data.groups.some(g => g.id === a.workspaceId && canManage(g.role))
  const current = data.assignments.find(a => a.id === chosen)
    ?? data.assignments.find(manages) ?? data.assignments[0]
  const group = data.groups.find(g => g.id === current?.workspaceId)
  return <Board.Provider value={{ ...data, current, group, select, reload, loading, error }}>
    {children}
  </Board.Provider>
}

export function useBoard() {
  const value = useContext(Board)
  if (!value) throw new Error('Missing workbench context')
  return value
}
