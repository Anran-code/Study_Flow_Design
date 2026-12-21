import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../api/client'
import { collaborationApi, plansApi } from '../api/endpoints'
import type { ConfirmBody, ConfirmReceipt, Interval, PlanDetail, PlansResponse, Task } from '../api/types'
import { formatShanghai } from '../lib/time'
import { Reschedule } from './Reschedule'
import { DraftBlocks, type Block, type PlanDiff } from './DraftBlocks'
import { violationLabel } from '../lib/planning'

/**
 * 排程与计划确认 (D-02).
 *
 * Every documented failure mode gets its own explanation and its own next step.
 * They are never collapsed into one "排程失败" message:
 *   STALE_PROPOSAL / CONSTRAINT_VIOLATION / SCHEDULE_CONFLICT /
 *   PROPOSAL_NOT_CONFIRMABLE / ALREADY_APPLIED / IDEMPOTENCY_KEY_REUSED /
 *   FORBIDDEN / CONFIRMATION_RETRYABLE / network-unknown
 *
 * A failure with an unsettled outcome retains the original key and body.
 * Only explicit confirmation starts a new request.
 */

interface ProposalView {
  proposalId: string
  basisToken: string
  basePlanRevisionId: string | null
  status: 'PENDING' | 'APPLIED' | 'STALE' | 'WITHDRAWN'
  staleReasons?: string[]
  confirmBy: string | null
  planningBoundary: Interval
  runId: string | null
  blocks: Block[]
  diff: PlanDiff | null
}

interface PendingConfirmation {
  key: string
  body: ConfirmBody
}

type FailureKind =
  | 'STALE'
  | 'CONFLICT'
  | 'VIOLATION'
  | 'NOT_CONFIRMABLE'
  | 'ALREADY_APPLIED'
  | 'KEY_REUSED'
  | 'FORBIDDEN'
  | 'RETRYABLE'
  | 'UNKNOWN_OUTCOME'
  | 'GENERIC'

interface Failure {
  kind: FailureKind
  title: string
  detail: string
  nextStep: string
  violations?: string[]
  retry?: PendingConfirmation
}

const staleReasons: Record<string, string> = {
  INPUT_CHANGED: '作业要求或任务已变更',
  PLAN_CHANGED: '正式计划已更新',
  AVAILABILITY_CHANGED: '成员可用时间已更新',
  START_TIME_PASSED: '任务开始时间已过，请重新排程',
}

export function PlanPage({
  workspaceId,
  assignmentId,
  canConfirm,
}: {
  workspaceId: string
  assignmentId: string
  canConfirm: boolean
}) {
  const [plans, setPlans] = useState<PlansResponse | null>(null)
  const [proposals, setProposals] = useState<ProposalView[]>([])
  const [titles, setTitles] = useState(new Map<string, string>())
  const [deadline, setDeadline] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [detail, setDetail] = useState<PlanDetail | null>(null)
  const [receipt, setReceipt] = useState<ConfirmReceipt | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  const latestRead = useRef(0)
  const pending = proposals.filter((p) => p.status === 'PENDING')
  const stale = proposals.filter((p) => p.status === 'STALE')

  const activeProposal = plans?.revisions.find((r) => r.id === plans.currentRevisionId)?.proposal_id
  const previous = proposals.find((p) => p.proposalId === activeProposal) ?? stale[0] ?? pending[0]

  const load = useCallback(async (signal?: AbortSignal) => {
    // A completed run and a manual refresh can finish in the opposite order.
    const read = ++latestRead.current
    setLoading(true)
    try {
      const [result, drafts, tasks] = await Promise.all([
        api.get<PlansResponse>(plansApi.list(workspaceId, assignmentId), { signal }),
        api.get<{ proposals: ProposalView[] }>(plansApi.proposals(workspaceId, assignmentId), { signal }),
        api.get<{ tasks: Task[] }>(collaborationApi.tasks(workspaceId, assignmentId), { signal }),
      ])
      const current = result.currentRevisionId
        ? await api.get<PlanDetail>(plansApi.detail(workspaceId, assignmentId, result.currentRevisionId), { signal })
        : null
      if (signal?.aborted || read !== latestRead.current) return
      setPlans(result)
      setDetail(current)
      setProposals(drafts.proposals)
      const lastDeadline = Math.max(...tasks.tasks.map((t) => Date.parse(t.deadline)))
      setDeadline(Number.isFinite(lastDeadline) ? new Date(lastDeadline).toISOString() : '')
      setTitles(new Map(tasks.tasks.map((t) => [t.id, t.title || t.id])))
      setLoadFailed(false)
      return result
    } catch {
      if (!signal?.aborted && read === latestRead.current) setLoadFailed(true)
    } finally {
      if (!signal?.aborted && read === latestRead.current) setLoading(false)
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // Refresh once when the next draft expires. The server decides whether it is stale.
  useEffect(() => {
    const now = Date.now()
    const next = Math.min(...proposals
      .filter((p) => p.status === 'PENDING' && p.confirmBy)
      .map((p) => Date.parse(p.confirmBy!))
      .filter((time) => time >= now))
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => void load(), Math.min(next - now + 100, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [proposals, load])

  async function refresh() {
    const result = await load()
    // Another draft may have become current. Match the exact proposal in history.
    const proposalId = failure?.retry?.body.proposalId
    if (!proposalId) return
    const revision = result?.revisions.find((r) => r.proposal_id === proposalId)
    if (!revision) return
    setFailure(null)
    setReceipt({
      revisionId: revision.id, revisionNumber: revision.number, confirmedBy: revision.confirmed_by,
      confirmedAt: revision.confirmed_at, changeSummary: revision.summary,
    })
  }

  async function submit(request: PendingConfirmation) {
    setBusy(true)
    setReceipt(null)
    try {
      const result = await api.post<ConfirmReceipt>(plansApi.confirm(workspaceId, assignmentId), request.body, {
        headers: { 'Idempotency-Key': request.key },
      })
      setReceipt(result)
      setFailure(null)
      await load()
    } catch (err) {
      const f = toFailure(err)
      if (f.kind === 'UNKNOWN_OUTCOME' || f.kind === 'RETRYABLE') f.retry = request
      setFailure(f)
      if (f.kind === 'STALE' || f.kind === 'ALREADY_APPLIED' || f.kind === 'NOT_CONFIRMABLE') await load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>排程与计划确认</h1>
          <p className="muted">
            草案尚未生效。请核对任务、负责人和时间，管理者确认后才会占用正式时段。
          </p>
        </div>
        <button onClick={refresh} disabled={loading || busy}>
          {loading ? '加载中…' : '刷新草案与计划'}
        </button>
      </header>

      {loadFailed && <div className="alert alert-error">暂时无法更新草案和计划，请刷新后再确认。</div>}

      {!canConfirm && (
        <div className="alert alert-warn">
          你当前是普通成员，可以查看草案和正式计划，但不能确认。确认需由小组管理者完成。
        </div>
      )}

      {failure && (
        <FailurePanel
          failure={failure}
          busy={busy || loading}
          onReplay={submit}
          onDismiss={() => setFailure(null)}
          onRefresh={refresh}
        />
      )}

      {receipt && (
        <div className="alert alert-ok">
          已确认：正式版本 v{receipt.revisionNumber}，确认人 {receipt.confirmedBy}，时间{' '}
          {formatShanghai(receipt.confirmedAt)}。
        </div>
      )}

      {canConfirm && plans && (
        <Reschedule
          key={plans.currentRevisionId ?? 'initial'}
          url={plansApi.runs(workspaceId, assignmentId)}
          revisionId={plans.currentRevisionId}
          boundary={previous?.planningBoundary}
          deadline={deadline}
          disabled={busy || loading || loadFailed || !!failure?.retry}
          onReady={load}
        />
      )}

      <section className="card">
        <h2>待确认草案</h2>
        {loading || loadFailed ? (
          <p className="muted">{loading ? '正在读取草案…' : '未能获取最新草案。'}</p>
        ) : pending.length === 0 ? (
          <p className="muted">{stale.length ? '旧草案已过期，请根据最新信息重新排程。' : '暂无待确认草案。排程完成后可刷新查看。'}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>草案</th>
                <th>状态</th>
                <th>任务安排（北京时间）</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pending.map((p) => (
                <tr key={p.proposalId}>
                  <td>
                    <strong>{p.runId ? (p.basePlanRevisionId ? '重排草案' : '排程草案') : '演示样例'}</strong>
                    <div className="muted">{p.runId ? p.proposalId.slice(0, 8) : '非算法生成'}</div>
                    {p.basePlanRevisionId && p.diff && (
                      <div>调整 {p.diff.movedTaskCount} · 新增 {p.diff.changes.length - p.diff.movedTaskCount} · 移除 {p.diff.removed?.length ?? 0}</div>
                    )}
                  </td>
                  <td>
                    <ProposalStatus status={p.status} />
                    {p.confirmBy && <div className="muted">请在 {formatShanghai(p.confirmBy, true, true)} 前确认</div>}
                  </td>
                  <td>
                    <DraftBlocks blocks={p.blocks} diff={p.basePlanRevisionId ? p.diff : null} titles={titles} />
                  </td>
                  <td>
                    <button
                      disabled={busy || !canConfirm || !!failure?.retry}
                      onClick={() => submit({
                        key: crypto.randomUUID(),
                        body: {
                          proposalId: p.proposalId,
                          expectedBasisToken: p.basisToken,
                          expectedBasePlanRevisionId: p.basePlanRevisionId,
                        },
                      })}
                    >
                      确认
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {plans && stale.length > 0 && (
        <section className="card expired-drafts">
          <h2>过期草案（{stale.length}）</h2>
          <p className="muted">以下草案不能确认。重新排程只生成新草案，正式计划在人工确认前保持不变。</p>
          <div className="expired-list">
            {stale.map((p) => (
              <details key={p.proposalId}>
                <summary>
                  <ProposalStatus status={p.status} /> {p.runId ? p.proposalId.slice(0, 8) : '演示样例'} ·{' '}
                  {p.staleReasons?.map((code) => staleReasons[code]).filter(Boolean).join('、') || '排程依据已变化'}
                </summary>
                {p.blocks.map((b) => (
                  <div key={b.taskId}>
                    {titles.get(b.taskId) ?? b.taskId} · {b.personId} · {formatShanghai(b.startAt)} – {formatShanghai(b.endAt)}
                  </div>
                ))}
              </details>
            ))}
          </div>
          {!canConfirm && <p>请联系小组管理者重新排程。</p>}
        </section>
      )}

      <section className="card">
        <h2>当前正式计划</h2>
        {!plans && (loading || loadFailed) ? (
          <p className="muted">{loading ? '正在读取当前版本…' : '未能获取当前版本。'}</p>
        ) : !detail ? (
          <p className="muted">尚未生成正式计划。</p>
        ) : (
          <>
            <p>
              版本 <strong>v{detail.revision.number}</strong>，确认人 {detail.revision.confirmed_by}，
              {formatShanghai(detail.revision.confirmed_at)}
            </p>
            <table className="table">
              <thead>
                <tr>
                  <th>任务</th>
                  <th>负责人</th>
                  <th>时间</th>
                </tr>
              </thead>
              <tbody>
                {detail.blocks.map((b) => (
                  <tr key={b.id}>
                    <td>
                    {titles.get(b.task_id) ?? b.task_id}
                    </td>
                    <td>{b.person_id}</td>
                    <td>
                      {formatShanghai(b.start_at, true, true)} – {formatShanghai(b.end_at, true, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="card">
        <h2>历史版本</h2>
        {!plans ? (
          <p className="muted">{loading ? '正在读取历史版本…' : '未能获取历史版本。'}</p>
        ) : plans.revisions.length === 0 ? (
          <p className="muted">暂无历史。</p>
        ) : (
          <ul className="history">
            {plans.revisions.map((r) => (
              <li key={r.id}>
                v{r.number} · {formatShanghai(r.confirmed_at)} · {r.confirmed_by}
                {r.id === plans.currentRevisionId && <span className="tag">当前</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function ProposalStatus({ status }: { status: ProposalView['status'] }) {
  const map = {
    PENDING: { label: '待确认', cls: 'pending' },
    APPLIED: { label: '已生效', cls: 'ok' },
    STALE: { label: '已过期', cls: 'warn' },
    WITHDRAWN: { label: '已撤回', cls: 'muted' },
  } as const
  const s = map[status]
  return <span className={`chip chip-${s.cls}`}>{s.label}</span>
}

function FailurePanel({
  failure,
  busy,
  onReplay,
  onDismiss,
  onRefresh,
}: {
  failure: Failure
  busy: boolean
  onReplay: (request: PendingConfirmation) => void
  onDismiss: () => void
  onRefresh: () => void
}) {
  const retry = failure.retry
  return (
    <div className="alert alert-error failure" role="alert">
      <strong>{failure.title}</strong>
      <p>{failure.detail}</p>
      {failure.violations && failure.violations.length > 0 && (
        <ul>
          {failure.violations.map((v) => (
            <li key={v}>{violationLabel(v)}</li>
          ))}
        </ul>
      )}
      <p className="next">
        <strong>下一步：</strong>
        {failure.nextStep}
      </p>
      <div className="actions">
        {retry && (
          <button className="primary" onClick={() => onReplay(retry)} disabled={busy}>
            {busy ? '核实中…' : '用原请求核实是否已生效'}
          </button>
        )}
        {retry && <button onClick={onRefresh} disabled={busy}>刷新当前版本</button>}
        <button onClick={onDismiss} disabled={busy}>关闭</button>
      </div>
    </div>
  )
}

function toFailure(err: unknown): Failure {
  if (!(err instanceof ApiError)) {
    return {
      kind: 'GENERIC',
      title: '操作失败',
      detail: '发生未知错误。',
      nextStep: '刷新页面后重试。',
    }
  }
  if (err.isAmbiguous || err.status === 503 || err.code === 'CONFIRMATION_RETRYABLE') {
    return {
      kind: err.isAmbiguous ? 'UNKNOWN_OUTCOME' : 'RETRYABLE',
      title: err.isAmbiguous ? '请求没有收到响应，结果未知' : '服务暂时不可用，结果待核实',
      detail: '确认可能已经生效。用原请求再次核实，不会重复生成正式版本。',
      nextStep: '也可以刷新当前版本查看记录。关闭提示会放弃本次核实，不会撤销已经生效的计划。',
    }
  }
  switch (err.code) {
    case 'STALE_PROPOSAL':
      return {
        kind: 'STALE',
        title: '草案已过期',
        detail: '作业输入、正式计划或可用时间已变化，旧草案不能再确认。',
        nextStep: '重新生成草案后再确认。已有正式计划保持不变。',
      }
    case 'SCHEDULE_CONFLICT':
      return {
        kind: 'CONFLICT',
        title: '时段已被占用',
        detail: '该成员在这段时间已被其他小组或作业占用。',
        nextStep: '重新排程避让该时段，或与相关成员协商。',
      }
    case 'CONSTRAINT_VIOLATION': {
      const details = err.details as { violations?: string[] } | undefined
      if (details?.violations?.includes('PAST_OR_OUTSIDE_BOUNDARY')) {
        return {
          kind: 'STALE',
          title: '草案已过期',
          detail: '任务开始时间已过或超出规划范围，无法确认。',
          nextStep: '请检查时间范围并重新生成草案。已有正式计划保持不变。',
        }
      }
      return {
        kind: 'VIOLATION',
        title: '草案违反硬约束',
        detail: '草案通过了接口校验，但服务端复核时发现违规项。',
        nextStep: '请按提示补充或修正排程信息，再重新生成草案。',
        violations: details?.violations ?? [],
      }
    }
    case 'ALREADY_APPLIED': {
      const details = err.details as { revisionId?: string } | undefined
      return {
        kind: 'ALREADY_APPLIED',
        title: '该草案已经生效',
        detail: `草案此前已确认过${details?.revisionId ? `（版本 ${details.revisionId}）` : ''}，不会重复生效。`,
        nextStep: '请查看当前版本。如需变更，请生成新草案。',
      }
    }
    case 'IDEMPOTENCY_KEY_REUSED':
      return {
        kind: 'KEY_REUSED',
        title: '幂等键被用于不同内容',
        detail: '同一个请求键被用于了不同的确认内容，服务端拒绝执行。',
        nextStep: '确认当前状态后，以新的确认意图重新发起。',
      }
    case 'PROPOSAL_NOT_CONFIRMABLE':
      return {
        kind: 'NOT_CONFIRMABLE',
        title: '草案当前不可确认',
        detail: '草案已被撤回或处于不可确认的状态。',
        nextStep: '返回草案列表，选择待确认的草案。',
      }
    case 'FORBIDDEN':
      return {
        kind: 'FORBIDDEN',
        title: '没有确认权限',
        detail: '只有当前小组管理者或本人可以确认正式计划。',
        nextStep: '请管理员确认，或联系组长调整你的角色。',
      }
    default:
      return {
        kind: 'GENERIC',
        title: `操作失败（${err.code}）`,
        detail: err.requestId ? `请求编号 ${err.requestId}` : '发生未分类错误。',
        nextStep: '刷新页面后重试，仍失败请反馈请求编号。',
      }
  }
}
