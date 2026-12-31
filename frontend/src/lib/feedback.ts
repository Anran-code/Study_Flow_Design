import type { ProgressReport } from '../api/types'
import { formatShanghai } from './time'

/** Short labels for the `progress-impact` reason codes (#9). */
export const impactLabels: Record<string, string> = {
  HANDOFF_UNKNOWN: '交接未知',
  HANDOFF_DELAYED: '预计延误',
  HANDOFF_UNSCHEDULED: '无计划时段',
  REVIEW_OVERDUE: '验收超时',
  REWORK_CHECK: '返工待核对',
  EARLY_ACCEPTED: '提前验收',
  LATE_ACCEPTED: '晚交验收',
  ACCEPTED: '已验收',
  AWAITING_REVIEW: '待验收',
  PROGRESS_REPORTED: '已补报',
  IN_PROGRESS: '进行中',
}

/** One-sentence explanation shown next to an impact. */
export const impactHelp: Record<string, string> = {
  HANDOFF_UNKNOWN: '进行中或超时任务没有可靠的交接时间；请负责人补报进度，或等待验收。',
  HANDOFF_DELAYED: '预计交接晚于原计划或已经超时；请核对剩余工作后再重排。',
  HANDOFF_UNSCHEDULED: '已补报进度，但任务没有计划时段；请先核对并验收该任务。',
  REVIEW_OVERDUE: '原定交接时间已过，仍在等待验收；请组长验收或退回。',
  REWORK_CHECK: '任务返工，原完成假设失效；请核对进度和受影响的后续任务。',
  EARLY_ACCEPTED: '提前验收通过；可核对后续成员是否愿意提前、是否有连续空闲。',
  LATE_ACCEPTED: '晚于原计划验收通过；未开始的后续任务需要重新核对。',
  ACCEPTED: '任务已验收通过。',
  AWAITING_REVIEW: '成员已提交，等待组长验收；提交不等于验收，不自动解锁后续。',
  PROGRESS_REPORTED: '负责人已补报剩余工时和预计交接时间。',
  IN_PROGRESS: '任务正在进行中。',
}

export function impactLabel(code: string): string {
  return impactLabels[code] ?? '进度待核对'
}

export function impactHelpText(code: string): string {
  return impactHelp[code] ?? '请核对任务状态、进度与交接时间。'
}

export function impactTone(code: string): 'ok' | 'pending' | 'warn' | 'unknown' {
  if (['EARLY_ACCEPTED', 'ACCEPTED', 'PROGRESS_REPORTED'].includes(code)) return 'ok'
  if (['AWAITING_REVIEW', 'IN_PROGRESS', 'LATE_ACCEPTED'].includes(code)) return 'pending'
  if (['HANDOFF_UNKNOWN', 'HANDOFF_DELAYED', 'HANDOFF_UNSCHEDULED', 'REVIEW_OVERDUE', 'REWORK_CHECK'].includes(code)) return 'warn'
  return 'unknown'
}

export function chipClass(code: string): string {
  return `chip chip-${impactTone(code)}`
}

/** Human-readable progress line; null expectedHandoffAt is "unknown", never "done". */
export function progressSummary(progress: ProgressReport | null): string {
  if (!progress) return '尚未补报'
  const eta = progress.expectedHandoffAt ? formatShanghai(progress.expectedHandoffAt) : '未知'
  const when = progress.reportedAt ? ` · ${formatShanghai(progress.reportedAt)} 补报` : ''
  return `剩余 ${progress.remainingMinutes} 分钟 · 预计交接 ${eta}${when}`
}

/** Convert a Shanghai wall-clock datetime-local value to the ISO instant the API expects. */
export function localToInstant(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const withSeconds = trimmed.length === 16 ? trimmed + ':00' : trimmed
  return withSeconds + '+08:00'
}

/** Convert an ISO instant to a Shanghai wall-clock `datetime-local` value (minutes). */
export function instantToLocal(value: string): string {
  return formatShanghai(value).replace(' ', 'T').slice(0, 16)
}
