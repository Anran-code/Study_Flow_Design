import type { Interval } from '../api/types'
import { formatShanghai } from '../lib/time'

export type Block = Interval & { taskId: string; personId: string }
export interface PlanDiff {
  adjustTaskIds?: string[]
  preferenceSummary?: { participants: number; allMet: boolean; unmetKinds?: ('PREFER' | 'AVOID')[] }
  changes: Array<{ taskId: string; before: Block | null; after: Block }>
  removed?: Block[]
  movedTaskCount: number
}

function describe(block: Block) {
  const start = formatShanghai(block.startAt, true, true)
  const end = formatShanghai(block.endAt, true, true)
  const sameDay = start.slice(0, 10) === end.slice(0, 10)
  return `${block.personId} · ${start} – ${sameDay ? end.slice(11) : end}`
}

function changeType(before: Block, after: Block) {
  const duration = (b: Block) => Date.parse(b.endAt) - Date.parse(b.startAt)
  const reasons = []
  if (before.personId !== after.personId) reasons.push('负责人')
  if (Date.parse(before.startAt) !== Date.parse(after.startAt)) reasons.push('开始时间')
  if (duration(before) !== duration(after)) reasons.push('工时')
  return reasons.join('、') + '变更'
}

export function DraftBlocks({ blocks, diff, titles }: {
  blocks: Block[]
  diff: PlanDiff | null
  titles: Map<string, string>
}) {
  const title = (id: string) => titles.get(id) ?? id
  const row = (b: Block) => (
    <div key={b.taskId}>{title(b.taskId)}<div className="muted">{describe(b)}</div></div>
  )
  if (!diff) return <>{blocks.map(row)}</>
  const changed = new Set(diff.changes.map((c) => c.taskId))
  const same = blocks.filter((b) => !changed.has(b.taskId))
  const removed = diff.removed ?? []
  if (!changed.size && !removed.length) {
    return <><strong>与当前正式计划一致</strong>{blocks.map(row)}</>
  }
  return (
    <div className="plan-diff">
      {diff.changes.map(({ taskId, before, after }) => (
        <div key={taskId}>
          <strong>{title(taskId)}</strong>{' '}
          <span className="chip chip-pending">{before ? changeType(before, after) : '新增任务'}</span>
          {before && <div className="muted">原安排　{describe(before)}</div>}
          <div>新安排　{describe(after)}</div>
        </div>
      ))}
      {removed.map((b) => (
        <div key={b.taskId}>
          <strong>{title(b.taskId)}</strong> <span className="chip chip-warn">移出计划</span>
          <div className="muted">原安排　{describe(b)}</div>
        </div>
      ))}
      {same.length > 0 && (
        <details>
          <summary>查看 {same.length} 项未变动任务</summary>
          {same.map(row)}
        </details>
      )}
    </div>
  )
}
