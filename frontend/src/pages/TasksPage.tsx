import { useCallback, useEffect, useState } from 'react'
import { ApiError, api } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Requirement, Task, TaskState } from '../api/types'
import { canManage, useAuth } from '../auth/AuthContext'
import { formatDuration, formatShanghai } from '../lib/time'
import { useCurrentWorkspace } from './NotConnected'

/**
 * 任务与依赖 (D-01).
 *
 * The server rejects cycles, cross-assignment dependencies and illegal state
 * transitions; this page shows the result instead of guessing. Acceptance
 * (REVIEW -> DONE) is a manager action, so the button is hidden for members but
 * the server is what actually enforces it.
 */
const STATE_LABEL: Record<TaskState, string> = {
  TODO: '待开始',
  IN_PROGRESS: '进行中',
  REVIEW: '待验收',
  DONE: '已完成',
}

const NEXT_STATE: Record<TaskState, TaskState | null> = {
  TODO: 'IN_PROGRESS',
  IN_PROGRESS: 'REVIEW',
  REVIEW: 'DONE',
  DONE: null,
}

export function TasksPage() {
  const { workspaceId, role } = useCurrentWorkspace()
  const { me } = useAuth()
  const [editing, setEditing] = useState<string | null>(null)
  const assignmentId = `${workspaceId}-assignment`
  const [tasks, setTasks] = useState<Task[]>([])
  const [requirements, setRequirements] = useState<Requirement[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showForm, setShowForm] = useState(false)

  const load = useCallback(async () => {
    try {
      const [t, r] = await Promise.all([
        api.get<{ tasks: Task[] }>(collaborationApi.tasks(workspaceId, assignmentId)),
        api.get<{ requirements: Requirement[] }>(collaborationApi.requirements(workspaceId, assignmentId)),
      ])
      setTasks(t.tasks)
      setRequirements(r.requirements)
      setError(null)
    } catch (err) {
      setError(describe(err))
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    void load()
  }, [load])

  async function saveDuration(task: Task, hours: number) {
    const durationSeconds = Math.round(hours * 3600)
    if (durationSeconds < 1 || durationSeconds > 86400 || !Number.isFinite(durationSeconds)) {
      setError('请输入 1 秒到 24 小时之间的工时。')
      return
    }
    setBusy(true)
    try {
      if (durationSeconds !== task.durationSeconds) {
        await api.patch(collaborationApi.task(workspaceId, assignmentId, task.id), { durationSeconds })
        await load()
      }
      setEditing(null)
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  async function advance(task: Task) {
    const next = NEXT_STATE[task.state]
    if (!next) return
    setBusy(true)
    try {
      await api.post(collaborationApi.taskState(workspaceId, assignmentId, task.id), { state: next })
      await load()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>任务与依赖</h1>
          <p className="muted">
            依赖只能指向同一作业的任务，且不能成环。修改负责人、工时或依赖会使旧草案过期。
          </p>
        </div>
        <button onClick={() => setShowForm((v) => !v)}>{showForm ? '收起' : '新增任务'}</button>
      </header>

      {error && (
        <div className="alert alert-error">
          {error}
          <div className="actions">
            <button onClick={() => setError(null)}>关闭</button>
          </div>
        </div>
      )}

      {showForm && (
        <TaskForm
          workspaceId={workspaceId}
          assignmentId={assignmentId}
          requirements={requirements}
          existing={tasks}
          onCreated={() => {
            setShowForm(false)
            void load()
          }}
          onError={setError}
        />
      )}

      <section className="card">
        <h2>任务清单（{tasks.length}）</h2>
        {tasks.length === 0 ? (
          <p className="muted">还没有任务。</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>任务</th>
                <th>负责人</th>
                <th>工时</th>
                <th>截止</th>
                <th>依赖</th>
                <th>状态</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id}>
                  <td>{t.title ?? <code>{t.id}</code>}</td>
                  <td>{t.personId}</td>
                  <td>
                    {editing === t.id ? (
                      <form className="duration-edit" onSubmit={(e) => {
                        e.preventDefault()
                        void saveDuration(t, Number(new FormData(e.currentTarget).get('hours')))
                      }}>
                        <input name="hours" aria-label="新工时（小时）" type="number" step="any" required
                          min="0" max="24" defaultValue={t.durationSeconds / 3600} /> 小时
                        <button disabled={busy}>保存工时</button>
                        <button type="button" disabled={busy} onClick={() => setEditing(null)}>取消</button>
                      </form>
                    ) : (
                      <>
                        {formatDuration(t.durationSeconds)}
                        {t.state === 'TODO' && (canManage(role) || t.personId === me?.personId) && (
                          <button className="link" disabled={busy || editing !== null} onClick={() => setEditing(t.id)}>修改工时</button>
                        )}
                      </>
                    )}
                  </td>
                  <td>{formatShanghai(t.deadline)}</td>
                  <td>{t.predecessors.length === 0 ? '—' : t.predecessors.join(', ')}</td>
                  <td>
                    <span className={`chip chip-${t.state === 'DONE' ? 'ok' : t.state === 'TODO' ? 'unknown' : 'pending'}`}>
                      {STATE_LABEL[t.state]}
                    </span>
                    {t.blocked && <span className="chip chip-warn">阻塞</span>}
                  </td>
                  <td>
                    {NEXT_STATE[t.state] && (
                      <button onClick={() => advance(t)} disabled={busy || editing === t.id}>
                        推进到 {STATE_LABEL[NEXT_STATE[t.state]!]}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}

function TaskForm({
  workspaceId,
  assignmentId,
  requirements,
  existing,
  onCreated,
  onError,
}: {
  workspaceId: string
  assignmentId: string
  requirements: Requirement[]
  existing: Task[]
  onCreated: () => void
  onError: (message: string) => void
}) {
  const [title, setTitle] = useState('')
  const [personId, setPersonId] = useState('li')
  const [hours, setHours] = useState('2')
  const [deadline, setDeadline] = useState(() => new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10))
  const [predecessors, setPredecessors] = useState<string[]>([])
  const [requirementIds, setRequirementIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (!title.trim()) {
      onError('请填写任务名称')
      return
    }
    const durationSeconds = Math.round(Number(hours) * 3600)
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      onError('工时必须大于 0')
      return
    }
    setBusy(true)
    try {
      await api.post(collaborationApi.tasks(workspaceId, assignmentId), {
        title: title.trim(),
        personId,
        durationSeconds,
        deadline: `${deadline}T23:59:00+08:00`,
        predecessors,
        requirementIds,
      })
      onCreated()
    } catch (err) {
      onError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>新增任务</h2>
      <div className="form-row">
        <label style={{ flex: 1 }}>
          任务名称
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          负责人
          <input value={personId} onChange={(e) => setPersonId(e.target.value)} />
        </label>
        <label>
          预计工时（小时）
          <input type="number" min="0.5" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} />
        </label>
        <label>
          截止日期
          <input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </label>
      </div>

      <div className="form-row" style={{ marginTop: 10 }}>
        <label>
          前置任务
          <select
            multiple
            size={4}
            value={predecessors}
            onChange={(e) => setPredecessors(Array.from(e.target.selectedOptions, (o) => o.value))}
          >
            {existing.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title ?? t.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          关联要求
          <select
            multiple
            size={4}
            value={requirementIds}
            onChange={(e) => setRequirementIds(Array.from(e.target.selectedOptions, (o) => o.value))}
          >
            {requirements.map((r) => (
              <option key={r.id} value={r.id}>
                {r.text}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="actions">
        <button className="primary" onClick={submit} disabled={busy}>
          {busy ? '保存中…' : '创建任务'}
        </button>
        <span className="muted tiny">多选用 Ctrl / Shift 点击</span>
      </div>
    </section>
  )
}

function describe(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败'
  switch (err.code) {
    case 'DEPENDENCY_CYCLE':
      return '依赖会形成环，已拒绝。请检查前置任务。'
    case 'CROSS_ASSIGNMENT_DEPENDENCY':
      return '依赖不能跨作业。'
    case 'DEPENDENCY_DUPLICATE':
      return '前置任务重复。'
    case 'INVALID_STATE_TRANSITION':
      return '不允许的状态跳转：必须先进入上一阶段。'
    case 'PREDECESSOR_INCOMPLETE':
      return '前置任务尚未完成，不能推进到该状态。'
    case 'TASK_BLOCKED':
      return '任务被标记为阻塞，需先解除阻塞。'
    case 'REOPEN_REASON_REQUIRED':
      return '重新打开已完成任务必须填写理由。'
    case 'FORBIDDEN':
      return '只有小组管理者可以验收任务。'
    case 'TASK_HAS_DEPENDENTS':
      return '还有任务依赖它，不能删除。'
    case 'NOT_FOUND':
      return '对象不存在或不属于本作业。'
    default:
      if (err.isAmbiguous) return '请求没有收到响应，请刷新确认。'
      return `操作失败（${err.code}）`
  }
}
