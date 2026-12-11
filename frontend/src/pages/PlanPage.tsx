import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../api/client'
import { plansApi } from '../api/endpoints'
import type { ConfirmBody, ConfirmReceipt, PlanDetail, PlansResponse } from '../api/types'
import { formatShanghai } from '../lib/time'

/**
 * 排程与计划确认 (D-02).
 *
 * Every documented failure mode gets its own explanation and its own next step.
 * They are never collapsed into one "排程失败" message:
 *   STALE_PROPOSAL / CONSTRAINT_VIOLATION / SCHEDULE_CONFLICT /
 *   PROPOSAL_NOT_CONFIRMABLE / ALREADY_APPLIED / IDEMPOTENCY_KEY_REUSED /
 *   FORBIDDEN / CONFIRMATION_RETRYABLE / network-unknown
 *
 * Response-loss recovery: the Idempotency-Key and request body are kept in a
 * ref. "核实原请求" replays the SAME key and SAME body, so a retry can only ever
 * return the original receipt. It never generates a fresh key.
 */

export interface ProposalView {
  proposalId: string
  basisToken: string
  basePlanRevisionId: string | null
  status: 'PENDING' | 'APPLIED' | 'STALE' | 'WITHDRAWN'
  /** Optional human-readable summary supplied by the planning module. */
  summary?: string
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
}

export function PlanPage({
  workspaceId,
  assignmentId,
  proposals,
  canConfirm,
}: {
  workspaceId: string
  assignmentId: string
  proposals: ProposalView[]
  canConfirm: boolean
}) {
  const [plans, setPlans] = useState<PlansResponse | null>(null)
  const [detail, setDetail] = useState<PlanDetail | null>(null)
  const [receipt, setReceipt] = useState<ConfirmReceipt | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<PendingConfirmation | null>(null)

  const load = useCallback(async () => {
    try {
      const result = await api.get<PlansResponse>(plansApi.list(workspaceId, assignmentId))
      setPlans(result)
      if (result.currentRevisionId) {
        setDetail(await api.get<PlanDetail>(plansApi.detail(workspaceId, assignmentId, result.currentRevisionId)))
      } else {
        setDetail(null)
      }
    } catch (err) {
      setFailure(toFailure(err))
    }
  }, [workspaceId, assignmentId])

  useEffect(() => {
    void load()
  }, [load])

  async function send(key: string, body: ConfirmBody) {
    return api.post<ConfirmReceipt>(plansApi.confirm(workspaceId, assignmentId), body, {
      headers: { 'Idempotency-Key': key },
    })
  }

  async function onConfirm(proposal: ProposalView) {
    setFailure(null)
    setReceipt(null)
    setBusy(true)
    const body: ConfirmBody = {
      proposalId: proposal.proposalId,
      expectedBasisToken: proposal.basisToken,
      expectedBasePlanRevisionId: proposal.basePlanRevisionId,
    }
    const key = crypto.randomUUID()
    pending.current = { key, body }
    try {
      const result = await send(key, body)
      setReceipt(result)
      pending.current = null
      await load()
    } catch (err) {
      const f = toFailure(err)
      setFailure(f)
      // Keep the original intent whenever the outcome is not settled:
      //  - UNKNOWN_OUTCOME: no response at all
      //  - RETRYABLE (503): the transaction may have committed before the error
      //    surfaced, so "retry" must replay the SAME key, never mint a new one.
      const settleable = f.kind !== 'UNKNOWN_OUTCOME' && f.kind !== 'RETRYABLE'
      if (settleable) pending.current = null
    } finally {
      setBusy(false)
    }
  }

  async function onReplay() {
    const saved = pending.current
    if (!saved) return
    setBusy(true)
    try {
      const result = await send(saved.key, saved.body)
      setReceipt(result)
      pending.current = null
      setFailure(null)
      await load()
    } catch (err) {
      setFailure(toFailure(err))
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
            草案不会占用正式时间。只有当前管理者或本人确认后，才会生成正式版本。
          </p>
        </div>
      </header>

      {!canConfirm && (
        <div className="alert alert-warn">
          你当前是普通成员，可以查看草案和正式计划，但不能确认。确认需由小组管理者完成。
        </div>
      )}

      {failure && (
        <FailurePanel
          failure={failure}
          canReplay={pending.current !== null}
          busy={busy}
          onReplay={onReplay}
          onDismiss={() => {
            setFailure(null)
            pending.current = null
          }}
          onRefresh={load}
        />
      )}

      {receipt && (
        <div className="alert alert-ok">
          已确认：正式版本 v{receipt.revisionNumber}，确认人 {receipt.confirmedBy}，时间{' '}
          {formatShanghai(receipt.confirmedAt)}。页面已刷新为当前版本。
        </div>
      )}

      <section className="card">
        <h2>待确认草案</h2>
        {proposals.length === 0 ? (
          <p className="muted">
            暂无草案。草案由排程模块（李一芃）生成；当前种子数据中的草案是集成夹具，不是算法输出。
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>草案</th>
                <th>状态</th>
                <th>说明</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {proposals.map((p) => (
                <tr key={p.proposalId}>
                  <td>
                    <code>{p.proposalId}</code>
                  </td>
                  <td>
                    <ProposalStatus status={p.status} />
                  </td>
                  <td className="muted">{p.summary ?? '—'}</td>
                  <td>
                    <button
                      disabled={busy || !canConfirm || p.status !== 'PENDING'}
                      onClick={() => onConfirm(p)}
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

      <section className="card">
        <h2>当前正式计划</h2>
        {!detail ? (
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
                      <code>{b.task_id}</code>
                    </td>
                    <td>{b.person_id}</td>
                    <td>
                      {formatShanghai(b.start_at)} – {formatShanghai(b.end_at, false)}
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
        {!plans || plans.revisions.length === 0 ? (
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
  canReplay,
  busy,
  onReplay,
  onDismiss,
  onRefresh,
}: {
  failure: Failure
  canReplay: boolean
  busy: boolean
  onReplay: () => void
  onDismiss: () => void
  onRefresh: () => void
}) {
  return (
    <div className="alert alert-error failure">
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
        {(failure.kind === 'UNKNOWN_OUTCOME' || failure.kind === 'RETRYABLE') && canReplay && (
          <button className="primary" onClick={onReplay} disabled={busy}>
            {busy ? '核实中…' : '用原请求核实是否已生效'}
          </button>
        )}
        {(failure.kind === 'UNKNOWN_OUTCOME' || failure.kind === 'RETRYABLE') && !canReplay && (
          <button onClick={onRefresh}>刷新当前版本</button>
        )}
        <button onClick={onDismiss}>关闭</button>
      </div>
    </div>
  )
}

function violationLabel(code: string): string {
  const map: Record<string, string> = {
    OUTSIDE_AVAILABILITY: '超出负责人已确认的可用时段',
    CANDIDATE_OVERLAP: '同一负责人存在时间重叠',
    DEPENDENCY_ORDER: '后继任务早于前置任务结束',
    DURATION_OR_DEADLINE: '工时与预计不符，或超过截止时间',
    WRONG_ASSIGNEE: '负责人与任务不一致',
    MISSING_TASKS: '草案遗漏了任务',
    UNKNOWN_OR_DUPLICATE_TASK: '任务重复或不属于本作业',
    FIXED_BLOCK_CHANGED: '已进行/已完成的任务被移动',
    INCOMPLETE_BASIS: '草案依据缺少参与成员的可用时间版本',
    PAST_OR_OUTSIDE_BOUNDARY: '时间已过去或超出规划边界',
    INVALID_TIME: '时间格式或区间无效',
    INVALID_DEPENDENCY: '依赖任务不存在',
  }
  return map[code] ?? code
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
  if (err.isAmbiguous) {
    return {
      kind: 'UNKNOWN_OUTCOME',
      title: '请求没有收到响应，结果未知',
      detail: '网络中断或服务无响应。确认可能已经生效，也可能没有，页面不会替你猜测。',
      nextStep: '用原请求键核实：相同键重放只会返回原回执，不会生成第二个版本。',
    }
  }
  switch (err.code) {
    case 'STALE_PROPOSAL':
      return {
        kind: 'STALE',
        title: '草案已过期',
        detail: '作业输入或可用时间在草案生成后发生了变化，旧草案不能再确认。',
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
      return {
        kind: 'VIOLATION',
        title: '草案违反硬约束',
        detail: '草案通过了接口校验，但服务端复核时发现违规项。',
        nextStep: '根据下列违规项修正候选后重新生成草案。',
        violations: details?.violations ?? [],
      }
    }
    case 'ALREADY_APPLIED': {
      const details = err.details as { revisionId?: string } | undefined
      return {
        kind: 'ALREADY_APPLIED',
        title: '该草案已经生效',
        detail: `草案此前已确认过${details?.revisionId ? `（版本 ${details.revisionId}）` : ''}，不会重复生效。`,
        nextStep: '刷新查看当前版本；如需变更请生成新草案。',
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
    case 'CONFIRMATION_RETRYABLE':
      // A 503 can be returned after the transaction committed but before the
      // response reached us (UC-08 contract), so this is NOT a settled failure.
      // Claiming "本次没有生效" would be wrong and would hide the recovery path.
      return {
        kind: 'RETRYABLE',
        title: '服务暂时不可用，结果待核实',
        detail:
          '数据库事务未能正常完成，但服务端可能已经提交。系统不会替你判断是否生效。',
        nextStep: '用原请求键核实：相同键重放只会返回原回执，不会生成第二个版本。',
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
