/**
 * Domain types shared with the backend.
 *
 * Field names mirror the real HTTP payloads in backend/app/main.py,
 * backend/app/contracts.py and backend/app/plans.py. Where the collaboration
 * module does not exist yet, the type is marked NOT IMPLEMENTED so nobody
 * mistakes a local type for a working endpoint.
 */

// ---------------------------------------------------------------- identity --

export interface Membership {
  workspace_id: string
  role: 'LEADER' | 'MEMBER' | 'OWNER'
}

export interface Me {
  personId: string
  memberships: Membership[]
}

export interface LoginResponse {
  personId: string
  csrfToken: string
}

// ------------------------------------------------------------ availability --

/** ISO 8601 with an explicit offset, e.g. 2026-12-08T09:00:00+08:00 */
export type IsoInstant = string

export interface Interval {
  startAt: IsoInstant
  endAt: IsoInstant
}

export interface Availability {
  personId: string
  availabilityVersion: number
  /** Confirmed free windows. Empty list means "explicitly no time". */
  windows: Interval[]
  /** Ranges the person has actually confirmed. Outside coverage is UNKNOWN. */
  coverage: Interval[]
}

export interface AvailabilityUpdateBody {
  expectedVersion: number
  replaceRange: Interval
  windows: Interval[]
}

export interface AvailabilityUpdateResult extends Availability {
  affectedReservations: Array<{ assignmentId: string; startAt: IsoInstant; endAt: IsoInstant }>
  changed: boolean
}

export type PreviewMode = 'REPEAT' | 'COPY'

export interface AvailabilityPreviewBody {
  mode: PreviewMode
  sourceRange: Interval
  targetRange: Interval
  windows?: Interval[]
  overwrite?: boolean
}

export interface AvailabilityPreviewResult {
  expectedVersion: number
  replaceRange: Interval
  windows: Interval[]
  requiresConfirmation: true
}

export interface TeamMemberAvailability extends Availability {
  unknownRanges: Interval[]
  busyIntervals: Interval[]
}

export interface TeamAvailability {
  members: TeamMemberAvailability[]
}

// ------------------------------------------------------------------- plans --

export interface Revision {
  id: string
  assignment_id: string
  number: number
  proposal_id: string
  previous_id: string | null
  confirmed_by: string
  confirmed_at: IsoInstant
  summary: { previousRevisionId?: string | null; blockCount?: number }
}

export interface PlansResponse {
  currentRevisionId: string | null
  revisions: Revision[]
}

export interface PlanSlot {
  id: string
  revision_id: string
  task_id: string
  person_id: string
  start_at: IsoInstant
  end_at: IsoInstant
}

export interface PlanDetail {
  revision: Revision
  current: boolean
  blocks: PlanSlot[]
}

export interface ConfirmBody {
  proposalId: string
  expectedBasisToken: string
  expectedBasePlanRevisionId: string | null
}

export interface ConfirmReceipt {
  revisionId: string
  revisionNumber: number
  confirmedBy: string
  confirmedAt: IsoInstant
  changeSummary: { previousRevisionId?: string | null; blockCount?: number }
}

export interface Notification {
  event_id: string
  person_id: string
  revision_id: string
  created_at: IsoInstant
}

// --------------------------------------------------- collaboration (D-01) --
// NOT IMPLEMENTED YET. These endpoints are D-01 deliverables owned by 董泽福.
// Types below are the frozen contract to be implemented in
// backend/app/collaboration/ — pages are built against them, but until the
// migration lands the UI must show an explicit "未接入" state.

export type RequirementSource = 'ORIGINAL' | 'USER_SUPPLEMENT'

export interface Requirement {
  id: string
  assignmentId: string
  text: string
  source: RequirementSource
  /** Where the text came from when source=ORIGINAL. */
  origin: string | null
  confirmed: boolean
  createdAt: IsoInstant
}

export type TaskState = 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE'

export interface Task {
  id: string
  assignmentId: string
  title: string
  personId: string
  durationSeconds: number
  deadline: IsoInstant
  state: TaskState
  /** Task ids inside the same assignment; must stay acyclic. */
  predecessors: string[]
  requirementIds: string[]
  /** Independent flag: blocked is not a state. */
  blocked: boolean
  blockedReason?: string | null
}

// ------------------------------------------------- feedback (#9 / #10) --

export type PreferenceKind = 'PREFER' | 'AVOID'
export type PreferencePriority = 'NORMAL' | 'IMPORTANT'

export interface PreferenceWindow extends Interval {
  kind: PreferenceKind
  priority: PreferencePriority
}

export interface SchedulingPreference {
  windows: PreferenceWindow[]
  allowEarlier: boolean
  noticeMinutes: number
}

export interface MyPreferenceResponse {
  inputVersion: number
  preference: SchedulingPreference | null
}

export interface ProgressReport {
  remainingMinutes: number
  expectedHandoffAt: IsoInstant | null
  reportedAt?: IsoInstant
}

export interface ProgressImpactItem {
  taskId: string
  reason: string
  plannedEndAt: IsoInstant | null
  stateChangedAt: IsoInstant | null
  progress: ProgressReport | null
  affectedTaskIds: string[]
}

export interface ProgressImpact {
  inputVersion: number
  revisionId: string | null
  preferenceCount: number
  impacts: ProgressImpactItem[]
}

export type EvidenceKind = 'LINK' | 'FILE'

export interface Evidence {
  id: string
  assignmentId: string
  url: string
  filename?: string | null
  fileSize?: number | null
  kind: EvidenceKind
  label: string | null
  taskIds: string[]
  requirementIds: string[]
  /** null = not verified. A link existing is not a quality verdict. */
  verifiedAt: IsoInstant | null
  verifiedBy: string | null
  createdAt: IsoInstant
}

export interface CoverageReport {
  requirements: Array<{
    requirementId: string
    taskIds: string[]
    evidenceIds: string[]
    /** MISSING / UNVERIFIED / COVERED — never claims content quality. */
    status: 'MISSING' | 'UNVERIFIED' | 'COVERED'
  }>
}
