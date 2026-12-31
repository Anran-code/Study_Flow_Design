import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronDown, RefreshCw, Check, History, CalendarRange } from 'lucide-react'
import { useAuth } from '../auth/AuthContext'
import { Link, useSearchParams } from 'react-router-dom'
import { Timeline } from './Timeline'
import { ApiError, api } from '../api/client'
import { collaborationApi, plansApi } from '../api/endpoints'
import type { ConfirmBody, ConfirmReceipt, Interval, PlanDetail, PlansResponse, Task } from '../api/types'
import { formatShanghai } from '../lib/time'
import { Reschedule, ScheduleSource } from './Reschedule'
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
  aiResult?: string | null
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
  assignmentDeadline,
}: {
  workspaceId: string
  assignmentId: string
  canConfirm: boolean
  assignmentDeadline: string | null
}) {
  const { me } = useAuth()
  const [nextTask, setNextTask] = useState<Block | null>(null)
  const [params] = useSearchParams()
  const revision = params.get('revision')
  const [historical,view] = useState<PlanDetail|null>(null)
  useEffect(()=>{
    view(null)
    if (!revision) return
    const controller=new AbortController()
    api.get<PlanDetail>(plansApi.detail(workspaceId,assignmentId,revision),{signal:controller.signal})
      .then(view).catch(()=>{if(!controller.signal.aborted) alert('无法打开历史版本，请刷新核对。')})
    return ()=>controller.abort()
  },[workspaceId,assignmentId,revision])
  const [chosen, setChosen] = useState(canConfirm ? '' : 'current')
  const [plans, setPlans] = useState<PlansResponse | null>(null)
  const [proposals, setProposals] = useState<ProposalView[]>([])
  const [inputVersion, setInputVersion] = useState<number>()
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

  const draft = pending.find(p => p.proposalId === chosen) ?? pending[0]
  const formal = !!detail && (chosen === 'current' || !draft)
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
        api.get<{ tasks: Task[]; inputVersion: number }>(collaborationApi.tasks(workspaceId, assignmentId), { signal }),
      ])
      const current = result.currentRevisionId
        ? await api.get<PlanDetail>(plansApi.detail(workspaceId, assignmentId, result.currentRevisionId), { signal })
        : null
      if (signal?.aborted || read !== latestRead.current) return
      setPlans(result)
      setDetail(current)
      setProposals(drafts.proposals)
      const lastDeadline = Math.max(...tasks.tasks.map((t) => Date.parse(t.deadline)))
      setDeadline(assignmentDeadline ?? (Number.isFinite(lastDeadline) ? new Date(lastDeadline).toISOString() : ''))
      setInputVersion(tasks.inputVersion)
      setTitles(new Map(tasks.tasks.map((t, i) => [t.id, t.title || '未命名任务 ' + (i + 1)])))
      const open = new Set(tasks.tasks.filter(t => t.state !== 'DONE').map(t => t.id))
      const upcoming = current?.blocks.filter(b => b.person_id === me?.personId && open.has(b.task_id)
        && Date.parse(b.end_at) > Date.now()).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))[0]
      setNextTask(upcoming ? {
        taskId: upcoming.task_id, personId: upcoming.person_id, startAt: upcoming.start_at, endAt: upcoming.end_at,
      } : null)
      setLoadFailed(false)
      return result
    } catch {
      if (!signal?.aborted && read === latestRead.current) setLoadFailed(true)
    } finally {
      if (!signal?.aborted && read === latestRead.current) setLoading(false)
    }
  }, [workspaceId, assignmentId, me?.personId, assignmentDeadline])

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
    setChosen('current')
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
      setChosen('current')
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

  function showResult(id: string) {
    setChosen(id)
    setReceipt(null)
    void load()
    window.scrollTo({ top: 0 })
  }

  const planner = canConfirm && plans && (
    <Reschedule
      key={plans.currentRevisionId ?? 'initial'}
      url={plansApi.runs(workspaceId, assignmentId)}
      revisionId={plans.currentRevisionId}
      boundary={previous?.planningBoundary}
      deadline={deadline}
      titles={titles}
      inputVersion={inputVersion}
      disabled={busy || loading || loadFailed || !!failure?.retry}
      onReady={showResult}
    />
  )

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>排程与计划确认</h1>
          <p className="muted">{canConfirm ?
            draft ? '核对负责人和时段，确认后全组按新计划执行。' : detail ? '当前计划已生效。任务或空闲时间变化后，可重新排程。' : '用任务工时和成员的可用时间生成草案。'
            : '你可以查看安排，生成和确认计划由小组管理者操作。'}</p>
        </div>
        <button onClick={refresh} disabled={loading || busy}>
          <RefreshCw />{loading ? '加载中…' : '刷新草案与计划'}
        </button>
      </header>
      {loadFailed && <div className="alert alert-error">暂时无法更新草案和计划，请刷新后再确认。</div>}
      {!plans && loading && <p className="muted">正在读取计划…</p>}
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
        <div className="alert alert-ok" role="status">
          已确认：正式版本 v{receipt.revisionNumber}，确认人 {receipt.confirmedBy}，时间{' '}
          {formatShanghai(receipt.confirmedAt)}。组员可在工作台查看正式安排。 <Link to="/workbench">返回工作台 →</Link>
        </div>
      )}

      {plans && (draft || detail) && <section className="card plan-view">
        <div className="plan-tabs">
          <button disabled={!draft} aria-pressed={!formal} onClick={() => setChosen(draft?.proposalId ?? '')}>
            待确认草案 <b>{pending.length}</b>
          </button>
          <button disabled={!detail} aria-pressed={formal} onClick={() => setChosen('current')}>
            当前正式计划 {detail ? 'v' + detail.revision.number : '（暂无）'}
          </button>
        </div>
        {formal && detail ? <>
          <div className="row plan-status"><span className="chip chip-ok"><Check size={14} />已生效</span>
            {detail.revision.confirmed_by} 于 {formatShanghai(detail.revision.confirmed_at)} 确认
            <Link className="step-link" to="/tasks" state={nextTask ? { taskId: nextTask.taskId } : undefined}>
              {nextTask ? '我的安排 · ' + formatShanghai(nextTask.startAt).slice(5) + ' ' + titles.get(nextTask.taskId) : '查看任务'} <ArrowRight />
            </Link>
          </div>
          <Timeline key={detail.revision.id} titles={titles} blocks={detail.blocks.map(b => ({
            taskId: b.task_id, personId: b.person_id, startAt: b.start_at, endAt: b.end_at,
          }))} />
        </> : draft && <>
          <div className="row plan-status">
            {pending.length > 1 && <select aria-label="选择草案" value={draft.proposalId} onChange={e => setChosen(e.target.value)}>
              {pending.map((p, i) => <option key={p.proposalId} value={p.proposalId}>
                {p.runId ? '草案 ' + (i + 1) + ' · ' + p.proposalId.slice(0, 8) : '演示样例'}
              </option>)}
            </select>}
            <span className="chip chip-pending">{draft.runId ? (draft.basePlanRevisionId ? '重排草案' : '排程草案') : '演示样例 · 非算法生成'}</span>
            {draft.confirmBy && <span>请在 {formatShanghai(draft.confirmBy, true, true)} 前确认</span>}
          </div>
          {draft.aiResult && <ScheduleSource reason={draft.aiResult} count={draft.blocks.length} />}
          {draft.diff?.adjustTaskIds && <div className="schedule-source">局部重排从 {draft.diff.adjustTaskIds.map(id => titles.get(id) ?? id).join('、')} 开始，保留范围外的原安排。</div>}
          {draft.diff?.preferenceSummary && <div className="schedule-source" role="status">
            已考虑 {draft.diff.preferenceSummary.participants} 名成员的时段偏好。
            {draft.diff.preferenceSummary.allMet ? '本次全部满足。' : <>
              {draft.diff.preferenceSummary.unmetKinds?.includes('PREFER') && '部分首选时段没有排入完整任务。'}
              {draft.diff.preferenceSummary.unmetKinds?.includes('AVOID') && '部分任务仍与希望避开的时段重叠。'}
              系统先保证日历、依赖和截止时间，再优先改善满足率最低的成员。
            </>}
          </div>}
          <Timeline key={draft.proposalId} blocks={draft.blocks} titles={titles} />
          {draft.basePlanRevisionId && draft.diff && <div className="comparison">
            <h3>对比正式计划 · 调整 {draft.diff.movedTaskCount} · 新增 {draft.diff.changes.length - draft.diff.movedTaskCount} · 移除 {draft.diff.removed?.length ?? 0}</h3>
            <DraftBlocks blocks={draft.blocks} diff={draft.diff} titles={titles} />
          </div>}
          <div className="confirm-bar between">
            <span>{detail ? '确认后将替换当前正式计划。' : '草案尚未生效，确认后才会占用时段。'}{canConfirm && '本次确认包含全部 ' + draft.blocks.length + ' 项安排。'}</span>
            {canConfirm && <button disabled={loading||busy||!!failure?.retry} onClick={async()=>{
              if(!confirm('撤回此草案？已发布的计划不受影响。'))return
              setBusy(true)
              try{await api.post(plansApi.proposals(workspaceId,assignmentId)+'/'+draft.proposalId+'/withdraw')}
              catch{alert('草案状态可能已变化，请核对最新结果。')}
              finally{await load();setBusy(false)}
            }}>撤回草案</button>}
            {canConfirm && <button className="primary"  disabled={loading || loadFailed || busy || !!failure?.retry}
              onClick={() => { window.scrollTo({ top: 0 }); void submit({
                key: crypto.randomUUID(),
                body: { proposalId: draft.proposalId, expectedBasisToken: draft.basisToken, expectedBasePlanRevisionId: draft.basePlanRevisionId },
              }) }}>
              <Check />{loading ? '刷新中…' : '确认'}
            </button>}
          </div>
        </>}
      </section>}
      {plans && !detail && !draft && <div className="notice row">
        <CalendarRange />
        {stale.length ? '旧草案已过期，请根据最新信息重新排程。' : '暂无计划。'}
        {canConfirm ? <><Link to="/requirements">检查要求</Link><Link to="/tasks">检查任务</Link><Link to="/availability">填写时间</Link></> : '请联系小组管理者生成草案。'}
      </div>}
      {planner}

      {plans && stale.length > 0 && (
        <section className="card expired-drafts">
          <h2>过期草案（{stale.length}）</h2>

          <div className="expired-list">
            {stale.map((p) => (
              <details key={p.proposalId}>
                <summary>
                  <ProposalStatus status={p.status} /> {p.runId ? p.proposalId.slice(0, 8) : '演示样例'} ·{' '}
                  {p.staleReasons?.map((code) => staleReasons[code]).filter(Boolean).join('、') || '排程依据已变化'}
                </summary>
                {p.blocks.map((b) => (
                  <div className="archived" key={b.taskId}>
                    {titles.get(b.taskId) ?? b.taskId} · {b.personId} · {formatShanghai(b.startAt)} – {formatShanghai(b.endAt)}
                  </div>
                ))}
              </details>
            ))}
          </div>
          {!canConfirm && <p>请联系小组管理者重新排程。</p>}
        </section>
      )}

      {historical && <section className="card">
        <h2>版本 v{historical.revision.number} · {historical.current?'当前计划':'历史记录'}</h2>
        {historical.blocks.map(b=><p key={b.task_id}>{titles.get(b.task_id)} · {b.person_id} · {formatShanghai(b.start_at)} – {formatShanghai(b.end_at)}</p>)}
      </section>}
      {!!plans?.revisions.length && <details className="card history">
        <summary><History />历史版本（{plans.revisions.length}）<ChevronDown /></summary>
        {plans.revisions.slice().reverse().map(r => (
          <div className="space-row row" key={r.id}>
            <Link to={'/plans?revision='+encodeURIComponent(r.id)}>查看 v{r.number}</Link> {formatShanghai(r.confirmed_at)} · {r.confirmed_by}
            {r.id === plans.currentRevisionId && <span className="chip chip-ok">当前</span>}
          </div>
        ))}
      </details>}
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
