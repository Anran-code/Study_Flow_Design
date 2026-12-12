import { useCallback, useEffect, useState } from 'react'
import { ApiError, api } from '../api/client'
import { collaborationApi } from '../api/endpoints'
import type { Evidence } from '../api/types'
import { formatShanghai } from '../lib/time'
import { useCurrentWorkspace } from './NotConnected'

/**
 * 交付完整性检查 (D-01).
 *
 * Requirement -> task -> evidence index. COVERED means a verified evidence item
 * is linked; it never claims the content itself is acceptable (BR-11).
 */
interface CoverageItem {
  requirementId: string
  text: string
  confirmed: boolean
  taskIds: string[]
  evidenceIds: string[]
  status: 'MISSING' | 'UNVERIFIED' | 'COVERED'
}

interface CoverageResponse {
  requirements: CoverageItem[]
  summary: { total: number; missing: number; unverified: number; covered: number }
}

const STATUS_LABEL = {
  MISSING: '缺少证据',
  UNVERIFIED: '待核验',
  COVERED: '已核验',
} as const

export function DeliveryPage() {
  const { workspaceId } = useCurrentWorkspace()
  const assignmentId = `${workspaceId}-assignment`
  const [coverage, setCoverage] = useState<CoverageResponse | null>(null)
  const [evidence, setEvidence] = useState<Evidence[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [c, e] = await Promise.all([
        api.get<CoverageResponse>(collaborationApi.coverage(workspaceId, assignmentId)),
        api.get<{ evidence: Evidence[] }>(collaborationApi.evidence(workspaceId, assignmentId)),
      ])
      setCoverage(c)
      setEvidence(e.evidence)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? `加载失败（${err.code}）` : '加载失败')
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    void load()
  }, [load])

  async function toggleVerify(item: Evidence) {
    setBusy(true)
    try {
      await api.post(collaborationApi.evidenceItem(workspaceId, assignmentId, item.id) + '/verification', {
        verified: item.verifiedAt === null,
      })
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? `操作失败（${err.code}）` : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>交付完整性检查</h1>
          <p className="muted">
            列出每条要求是否已有证据。已核验只表示负责人确认过该证据，不代表内容质量达标。
          </p>
        </div>
      </header>

      {error && <div className="alert alert-error">{error}</div>}

      {coverage && (
        <div className="legend">
          <span className="chip chip-none">缺少证据 {coverage.summary.missing}</span>
          <span className="chip chip-warn">待核验 {coverage.summary.unverified}</span>
          <span className="chip chip-ok">已核验 {coverage.summary.covered}</span>
          <span className="chip chip-unknown">共 {coverage.summary.total} 条要求</span>
        </div>
      )}

      <section className="card">
        <h2>要求覆盖情况</h2>
        {!coverage || coverage.requirements.length === 0 ? (
          <p className="muted">还没有要求，先去“作业要求确认”添加。</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>要求</th>
                <th>关联任务</th>
                <th>关联证据</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {coverage.requirements.map((item) => (
                <tr key={item.requirementId}>
                  <td>{item.text}</td>
                  <td>{item.taskIds.length === 0 ? <span className="muted">无任务</span> : item.taskIds.length}</td>
                  <td>{item.evidenceIds.length}</td>
                  <td>
                    <span
                      className={`chip chip-${
                        item.status === 'COVERED' ? 'ok' : item.status === 'UNVERIFIED' ? 'warn' : 'none'
                      }`}
                    >
                      {STATUS_LABEL[item.status]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>证据清单</h2>
        {evidence.length === 0 ? (
          <p className="muted">还没有证据。</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>证据</th>
                <th>核验</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {evidence.map((e) => (
                <tr key={e.id}>
                  <td>
                    <a href={e.url} target="_blank" rel="noreferrer">
                      {e.label ?? e.url}
                    </a>
                  </td>
                  <td>
                    {e.verifiedAt ? (
                      <span className="chip chip-ok">已核验 {formatShanghai(e.verifiedAt)}</span>
                    ) : (
                      <span className="chip chip-warn">未核验</span>
                    )}
                  </td>
                  <td>
                    <button onClick={() => toggleVerify(e)} disabled={busy}>
                      {e.verifiedAt ? '撤销核验' : '标记为已核验'}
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
