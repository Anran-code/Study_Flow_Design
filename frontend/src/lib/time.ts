/** Time helpers. All display is Asia/Shanghai; all wire values keep their offset. */

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000

export function toIso(date: Date): string {
  return date.toISOString()
}

/** Parse an ISO instant; throws on invalid input instead of silently producing Invalid Date. */
export function parseInstant(value: string): Date {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) throw new Error(`无效时间：${value}`)
  return d
}

/** Format as Asia/Shanghai wall time, independent of the browser's local zone. */
export function formatShanghai(value: string, withDate = true, withSeconds = false): string {
  const d = new Date(new Date(value).getTime() + SHANGHAI_OFFSET_MS)
  const pad = (n: number) => String(n).padStart(2, '0')
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` + (withSeconds ? `:${pad(d.getUTCSeconds())}` : '')
  if (!withDate) return time
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${time}`
}

/** A datetime-local input has no zone. Preserve wall-clock seconds when editing. */
export function toShanghaiInput(value: string): string {
  return new Date(parseInstant(value).getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 19)
}

/** YYYY-MM-DD in Asia/Shanghai. */
export function shanghaiDateKey(value: string): string {
  return formatShanghai(value).slice(0, 10)
}

/** Build a Shanghai wall-clock instant, e.g. (2026-12-08, 09:00) -> ISO with +08:00. */
export function shanghaiInstant(dateKey: string, time: string): string {
  return `${dateKey}T${time}:00+08:00`
}

export function addDays(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function todayShanghai(): string {
  return shanghaiDateKey(new Date().toISOString())
}

export function hours(seconds: number): number {
  return Math.round((seconds / 3600) * 100) / 100
}

export function formatDuration(seconds: number): string {
  if (seconds % 360 === 0) return `${seconds / 3600} 小时`
  const minutes = Math.floor(seconds / 60)
  return (minutes ? minutes + ' 分钟' : '') + (seconds % 60 ? seconds % 60 + ' 秒' : '')
}

/** Inclusive list of YYYY-MM-DD keys from start to end. */
export function dateRange(startKey: string, endKey: string): string[] {
  const out: string[] = []
  let cur = startKey
  let guard = 0
  while (cur <= endKey && guard < 400) {
    out.push(cur)
    cur = addDays(cur, 1)
    guard++
  }
  return out
}

/** True when two [start,end) intervals overlap. Adjacent intervals do NOT overlap. */
export function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd)
}
