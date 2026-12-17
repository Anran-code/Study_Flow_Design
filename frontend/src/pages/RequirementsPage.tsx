import { useCallback, useEffect, useState } from 'react'
import { ApiError, api } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Requirement } from '../api/types'
import { useCurrentWorkspace } from './NotConnected'

/**
 * 作业要求确认 (D-01).
 *
 * A requirement keeps its origin and stays unconfirmed until someone with
 * authority confirms it. Only confirmed requirements are formal planning input
 * (BR-02), so the list shows both and never hides the difference.
 */
export function RequirementsPage() {
  const { workspaceId } = useCurrentWorkspace()
  const assignmentId = `${workspaceId}-assignment`
  const [requirements, setRequirements] = useState<Requirement[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [source, setSource] = useState<'ORIGINAL' | 'USER_SUPPLEMENT'>('USER_SUPPLEMENT')
  const [origin, setOrigin] = useState('')

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ requirements: Requirement[] }>(
        collaborationApi.requirements(workspaceId, assignmentId),
      )
      setRequirements(result.requirements)
      setError(null)
    } catch (err) {
      setError(describe(err))
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    void load()
  }, [load])

  async function onCreate() {
    if (!text.trim()) {
      setError('请填写要求内容')
      return
    }
    if (source === 'ORIGINAL' && !origin.trim()) {
      setError('来自原文的要求必须填写出处，否则无法追溯')
      return
    }
    setBusy(true)
    try {
      await api.post(collaborationApi.requirements(workspaceId, assignmentId), {
        text: text.trim(),
        source,
        origin: origin.trim() || null,
      })
      setText('')
      setOrigin('')
      await load()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  async function onToggleConfirm(req: Requirement) {
    setBusy(true)
    try {
      await api.post(collaborationApi.requirement(workspaceId, assignmentId, req.id) + '/confirmation', {
        confirmed: !req.confirmed,
      })
      await load()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  const confirmed = requirements.filter((r) => r.confirmed).length

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>作业要求确认</h1>
          <p className="muted">
            只要有一项要求未确认，就不能生成或重排草案。请管理者全部确认后再排程，已有正式计划不受影响。
            原文要求必须标注出处，用户补充的要求单独标识。
          </p>
        </div>
        <div className="version-badge">
          已确认 {confirmed} / {requirements.length}
        </div>
      </header>

      {error && <div className="alert alert-error">{error}</div>}
      {confirmed < requirements.length && (
        <div className="alert alert-warn" role="status">
          还有 {requirements.length - confirmed} 项要求待确认。确认后，这些要求才会作为正式输入，才能继续排程。
        </div>
      )}

      <section className="card">
        <h2>新增要求</h2>
        <div className="form-row">
          <label style={{ flex: 1 }}>
            要求内容
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="例如：提交不少于 3000 字的报告" />
          </label>
          <label>
            来源
            <select value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
              <option value="USER_SUPPLEMENT">用户补充</option>
              <option value="ORIGINAL">来自原文</option>
            </select>
          </label>
          {source === 'ORIGINAL' && (
            <label>
              出处
              <input value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="例如：作业说明第 2 段" />
            </label>
          )}
        </div>
        <div className="actions">
          <button className="primary" onClick={onCreate} disabled={busy}>
            {busy ? '保存中…' : '添加要求'}
          </button>
        </div>
      </section>

      <section className="card">
        <h2>要求清单</h2>
        {requirements.length === 0 ? (
          <p className="muted">还没有要求。</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>要求</th>
                <th>来源</th>
                <th>状态</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {requirements.map((r) => (
                <tr key={r.id}>
                  <td>{r.text}</td>
                  <td>
                    {r.source === 'ORIGINAL' ? (
                      <span className="chip chip-unknown">原文 · {r.origin}</span>
                    ) : (
                      <span className="chip chip-unknown">用户补充</span>
                    )}
                  </td>
                  <td>
                    <span className={`chip chip-${r.confirmed ? 'ok' : 'pending'}`}>
                      {r.confirmed ? '已确认' : '待确认'}
                    </span>
                  </td>
                  <td>
                    <button onClick={() => onToggleConfirm(r)} disabled={busy}>
                      {r.confirmed ? '取消确认' : '确认'}
                    </button>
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

function describe(err: unknown): string {
  if (!(err instanceof ApiError)) return '操作失败'
  if (err.code === 'FORBIDDEN') return '只有小组管理者可以确认要求。'
  if (err.code === 'REQUIREMENT_CONFIRMED') return '已确认的要求不能直接修改，请新增一条要求。'
  if (err.isAmbiguous) return '请求没有收到响应，请刷新确认是否已保存。'
  return `操作失败（${err.code}）`
}
