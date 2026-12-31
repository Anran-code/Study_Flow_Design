import { api } from '../api/client'
import { useState, type FormEvent } from 'react'
import { Sparkles, WandSparkles } from 'lucide-react'
import type { Interval } from '../api/types'
import { violationLabel } from '../lib/planning'
import { formatShanghai, toShanghaiInput } from '../lib/time'
import { usePlanningRun, type Run } from './usePlanningRun'

function explain(run: Run) {
  if (run.status === 'TIMED_OUT') return '排程超时，请稍后再试。'
  if (run.status === 'CANCELLED') return '本次排程已取消。'
  if (run.error?.code === 'STALE_PROPOSAL') return '排程期间输入已变更，请刷新后重新排程。'
  const outcome = run.outcome
  if (outcome?.kind === 'NEEDS_INPUT') {
    const codes = new Set(outcome.violations?.map((v) => v.code))
    if (outcome.reason === 'FIXED_CONFLICT' || outcome.reason === 'LOCAL_SCOPE' || !codes.size) codes.add(outcome.reason ?? '')
    return [...codes].map(violationLabel).join('。')
  }
  if (outcome?.kind === 'NOT_FOUND') return '搜索预算内未找到方案，可以更换算法或调整时间范围。'
  if (outcome?.kind === 'INFEASIBLE') {
    return '当前约束下没有可行排程。自动排程含 5 分钟确认预留，请检查截止前的剩余可用时间是否足够完成任务。'
  }
  return '未生成新草案，请刷新后重试。'
}

const modelReasons: Record<string, string> = {
  AI_DISABLED: '服务端未启用 AI',
  EMPTY_INTENT: '没有填写偏好',
  INSUFFICIENT_TIME: '剩余排程时间不足以调用模型',
  CONFIGURATION_MISSING: '服务端未配置模型或密钥',
  CONFIGURATION_INVALID: '模型配置无效',
  BUDGET_UNAVAILABLE: '本次 AI 调用的预算不足',
  MODEL_TIMEOUT: '模型响应超时',
  PROVIDER_AUTH: '模型服务认证失败',
  PROVIDER_BALANCE: '模型服务账户余额不足',
  RATE_LIMITED: '模型服务繁忙',
  INVALID_MODEL_OUTPUT: '未能从模型回复中识别有效偏好',
  PROVIDER_ERROR: '模型服务暂不可用',
  NO_MOVABLE_TASKS: '所有任务的安排都已固定',
  AI_TASK_LIMIT: '可调整任务超过 12 项',
  NO_CANDIDATES: '部分任务没有可选时段',
  AI_SLOT_CONFLICT: 'AI 选择的时段违反任务依赖或存在冲突',
}

function slotFailure(reason: string) {
  return reason === 'INVALID_MODEL_OUTPUT' ? 'AI 返回的时段编号不完整或无效'
    : modelReasons[reason] ?? 'AI 未能生成可用方案'
}

export function ScheduleSource({ reason, count }: { reason: string; count: number }) {
  if (reason === 'LOCAL_PREFERENCE') return (
    <div className="schedule-source" role="status">系统根据成员偏好调整了 AI 建议的时段，请在确认前核对变化。</div>
  )
  if (reason !== 'VALID_SCHEDULE') return (
    <div className="schedule-source" role="status">
      <b className="chip chip-pending">轻量排程</b>{slotFailure(reason)}，已自动改用轻量排程。请核对安排是否符合你的偏好。
    </div>
  )
  return (
    <div className="schedule-source" role="status">
      <b className="chip chip-ok"><Sparkles />AI 智能排程</b>共 {count} 项安排，已通过时间、依赖与占用检查。请在确认前核对偏好。
    </div>
  )
}

function ModelResult({ run }: { run: Run }) {
  const model = run.diagnostics?.model
  if (!model || model.status === 'SKIPPED' || model.reasonCode === 'STRUCTURED_PREFERENCE') return null
  if (run.diagnostics?.algorithm) {
    if (run.proposalId || model.status === 'OK') return null
    return <p className="alert alert-warn" role="status">{slotFailure(model.reasonCode)}，已尝试轻量排程。</p>
  }
  const choice = run.diagnostics?.preference === 'KEEP_CURRENT' ? '尽量保留原安排' : '尽早完成'
  if (model.status === 'OK') return <p role="status">AI 识别的偏好为“{choice}”。</p>
  return (
    <p className="alert alert-warn" role="status">
      {modelReasons[model.reasonCode] ?? 'AI 偏好未采用'}，已按“{choice}”继续排程。
    </p>
  )
}

interface Props {
  url: string
  revisionId: string | null
  boundary?: Interval
  deadline: string
  titles: Map<string, string>
  inputVersion: number | undefined
  disabled: boolean
  onReady: (id: string) => void
}

export function Reschedule({ url, revisionId, boundary, deadline, titles, inputVersion, disabled, onReady }: Props) {
  const { busy, pending, run, error, send, dismiss } = usePlanningRun(url, onReady)
  const [smart, setSmart] = useState(false)
  const taskIds = Array.from(titles.keys()).sort()
  const [intent, setIntent] = useState({ text: '', ids: taskIds, version: inputVersion })
  // An automatic refresh must not silently rebind numbers already in the text.
  const changed = !!intent.text.trim() && (intent.version !== inputVersion || intent.ids.length !== taskIds.length ||
    intent.ids.some((id, index) => id !== taskIds[index]))
  const [invalid, setInvalid] = useState('')
  const waiting = !!pending && !busy && (!!error || 'body' in pending)
  const active = waiting ? null : pending
  const usePrevious = boundary && Date.parse(boundary.endAt) > Date.now()
  const [openedAt] = useState(() => new Date().toISOString())
  const start = usePrevious ? boundary.startAt : openedAt
  const end = usePrevious ? boundary.endAt : deadline

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || disabled || busy || (smart && changed)) return
    const form = new FormData(event.currentTarget)
    const adjustTaskIds = form.getAll('adjustTask').map(String)
    const startAt = form.get('start') + '+08:00'
    const endAt = form.get('end') + '+08:00'
    if (Date.parse(endAt) <= Math.max(Date.now(), Date.parse(startAt))) {
      setInvalid(violationLabel('INVALID_BOUNDARY'))
      return
    }
    const ai = smart || form.get('preference') === 'AI'
    const intentText = smart ? intent.text.trim() : ai ? String(form.get('intent')).trim() : ''
    if (ai && !intentText) {
      setInvalid('请简述你的排程偏好。')
      return
    }
    setInvalid('')
    void send({ body: {
      clientRequestId: crypto.randomUUID(),
      operation: revisionId ? 'REPLAN' : 'GENERATE',
      basePlanRevisionId: revisionId,
      planningBoundary: { startAt, endAt, source: 'USER_LIMIT' },
      algorithm: smart ? 'AI' : String(form.get('algorithm')),
      preference: ai ? null : String(form.get('preference')),
      assistantEnabled: ai,
      intentText,
      ...(revisionId && adjustTaskIds.length > 0 && { adjustTaskIds, expectedInputVersion: inputVersion }),
      ...(smart && { expectedTaskIds: intent.ids, expectedInputVersion: intent.version }),
    } })
  }

  return (
    <section className="card planner">
      <div className="between">
        <h2><WandSparkles />{revisionId ? '重新排程' : '首次排程'}</h2>
        <div className="schedule-modes" role="group" aria-label="排程方式">
          <button type="button" aria-pressed={!smart} disabled={disabled || !!pending || busy}
            onClick={() => { setSmart(false); setInvalid('') }}>常规排程</button>
          <button type="button" aria-pressed={smart} disabled={disabled || !!pending || busy}
            onClick={() => { setSmart(true); setInvalid('') }}><Sparkles />AI 智能排程</button>
        </div>
      </div>
      <p className="muted">北京时间 · 预留 5 分钟计算和确认。{revisionId ? '保留固定时段，确认前原计划继续生效。' : '生成后可先查看，再确认生效。'}</p>
      <form onSubmit={submit}>
        <fieldset className="form-row" disabled={disabled || !!pending || busy}>
          <label>
            开始时间
            <input required type="datetime-local" step="1" name="start" defaultValue={toShanghaiInput(start)} />
          </label>
          <label>
            结束时间
            <input required type="datetime-local" step="1" name="end" defaultValue={end ? toShanghaiInput(end) : ''} />
          </label>
          {revisionId && <details className="schedule-prompt" key={revisionId}>
            <summary>局部重排（可选）</summary>
            <small>勾选进度有变化的任务，只调整它们和后续任务中尚未开始的部分。其余安排保持原样。不勾选时重排全部未开始的任务。</small>
            <div className="row">
              {taskIds.map((id, i) => <label key={id} className="checkbox">
                <input type="checkbox" name="adjustTask" value={id} />T{i + 1} {titles.get(id)}
              </label>)}
            </div>
          </details>}
          {smart ? (
            <div className="schedule-prompt">
              <label>希望怎样安排任务？
                <textarea name="intent" rows={2} value={intent.text} readOnly={changed}
                  onChange={e => setIntent({ text: e.target.value, ids: taskIds, version: inputVersion })}
                  required maxLength={2000} placeholder="例如，尽量下午做，整理记录和绘图之间留一天讨论，周五前完成。" />
              </label>
              {changed && <div role="alert" className="alert alert-warn">
                作业要求或任务已更新，原名称或编号可能已变化。请核对后重新填写。
                <button type="button" onClick={() => setIntent({ text: '', ids: taskIds, version: inputVersion })}>清空旧偏好</button>
              </div>}
              {titles.size > 0 && <div className="row">
                <small>点选任务插入编号。重名、纯数字或短名称请用编号区分。</small>
                {taskIds.map((id, i) => {
                  const text = (intent.text + ' T' + (i + 1) + ' ').trimStart()
                  return (
                    <button key={id} type="button" disabled={changed || text.length > 2000}
                      onClick={() => setIntent({ text, ids: taskIds, version: inputVersion })}>
                      <b>T{i + 1}</b>{titles.get(id)}
                    </button>
                  )
                })}
              </div>}
              <small>模型会收到你的描述、任务及成员编号、工时、依赖和候选时段。请勿填写隐私信息。超过 12 项可调整任务或 AI 不可用时，自动改用轻量排程。</small>
            </div>
          ) : <>
            <label>
              排程算法
              <select name="algorithm" required defaultValue="LIGHTWEIGHT">
                <option value="LIGHTWEIGHT">轻量排程</option>
                <option value="CP_SAT">CP-SAT</option>
              </select>
            </label>
            <Preference replan={!!revisionId} />
          </>}
          <button className="primary" disabled={smart && changed}>{active ? '排程中…' : smart ? '生成 AI 草案' : '生成新草案'}</button>
        </fieldset>
      </form>
      {invalid && <p className="alert alert-error" role="alert">{invalid}</p>}
      {active && <p role="status">{'body' in active ? '正在提交…' : run?.status === 'RUNNING' ? '正在计算任务安排…' : '已受理，正在等待排程结果…'}</p>}
      {pending && 'runId' in pending && <button type="button" onClick={async()=>{
        try{await api.post(url+'/'+pending.runId+'/cancel')}
        catch{alert('运行状态已变化或网络异常，请核对最新结果。')}
        if(waiting) void send(pending)
      }}>取消排程</button>}
      {waiting && pending ? (
        <div className="alert alert-warn" role="alert">
          {error || '上一次排程的结果尚未核实。请用原请求继续。'}
          {'body' in pending && (
            <div>
              {pending.body.algorithm === 'AI' ? 'AI 智能排程' : pending.body.algorithm === 'LIGHTWEIGHT' ? '轻量排程' : 'CP-SAT'} ·{' '}
              {formatShanghai(pending.body.planningBoundary.startAt, true, true)} –{' '}
              {formatShanghai(pending.body.planningBoundary.endAt, true, true)}
              {pending.body.algorithm !== 'AI' && pending.body.assistantEnabled && ' · 已选择 AI 解析偏好'}
            </div>
          )}
          <div className="actions">
            <button className="primary" disabled={disabled} onClick={() => void send(pending)}>
              {'body' in pending ? '用原请求核实排程' : '继续查询进度'}
            </button>
            <button onClick={dismiss}>停止核实</button>
          </div>
        </div>
      ) : error && <p className="alert alert-warn" role="alert">{error}</p>}
      {run && !pending && !error && (
        <>
          <ModelResult run={run} />
          {!run.proposalId && <p className="alert alert-warn" role="status">{explain(run)}</p>}
        </>
      )}
    </section>
  )
}

function Preference({ replan }: { replan: boolean }) {
  const [ai, setAi] = useState(false)
  return (
    <>
      <label>
        排程偏好
        <select name="preference" defaultValue={replan ? 'KEEP_CURRENT' : 'EARLY_FINISH'}
          onChange={(e) => setAi(e.target.value === 'AI')}>
          {replan && <option value="KEEP_CURRENT">尽量保留原安排</option>}
          <option value="EARLY_FINISH">尽早完成</option>
          <option value="AI">AI 解析偏好</option>
        </select>
      </label>
      {ai && (
        <label className="planner-intent">
          偏好描述
          <input name="intent" required maxLength={2000} placeholder={replan ? '例如，尽量不调整原来的安排' : '例如，尽量提前完成'} />
          <span>仅将这句话发给配置的模型，请勿填写隐私信息。AI 仅识别偏好，服务不可用时自动采用默认规则。</span>
        </label>
      )}
    </>
  )
}
