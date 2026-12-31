/**
 * Endpoint definitions for the backend modules.
 *
 * Every path here is taken from backend/app/main.py (implemented) or from
 * docs/接口与协作约定.md (frozen contract, not yet implemented). Anything in
 * the second group must render as "未接入" in the UI, never as a fake success.
 */

const base = '/api'

export const authApi = {
  login: `${base}/auth/login`,
  logout: `${base}/auth/logout`,
  me: `${base}/me`,
}

export const availabilityApi = {
  mine: `${base}/me/availability`,
  preview: `${base}/me/availability/preview`,
  team: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/availability`,
}

export const plansApi = {
  runs: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/planning-runs`,
  proposals: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/plan-proposals`,
  confirm: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/plan-confirmations`,
  list: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/plans`,
  detail: (wid: string, aid: string, rid: string) => `${base}/workspaces/${wid}/assignments/${aid}/plans/${rid}`,
  notifications: `${base}/me/notifications`,
}

export const feedbackApi = {
  preference: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/my-preference`,
  progressImpact: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/progress-impact`,
  taskProgress: (wid: string, aid: string, tid: string) =>
    `${base}/workspaces/${wid}/assignments/${aid}/tasks/${tid}/progress`,
}

export const collaborationApi = {
  assignments: (wid: string) => `${base}/workspaces/${wid}/assignments`,
  assignment: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}`,
  requirements: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/requirements`,
  requirement: (wid: string, aid: string, rid: string) =>
    `${base}/workspaces/${wid}/assignments/${aid}/requirements/${rid}`,
  tasks: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/tasks`,
  task: (wid: string, aid: string, tid: string) => `${base}/workspaces/${wid}/assignments/${aid}/tasks/${tid}`,
  taskState: (wid: string, aid: string, tid: string) =>
    `${base}/workspaces/${wid}/assignments/${aid}/tasks/${tid}/state`,
  evidence: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/evidence`,
  evidenceItem: (wid: string, aid: string, eid: string) =>
    `${base}/workspaces/${wid}/assignments/${aid}/evidence/${eid}`,
  coverage: (wid: string, aid: string) => `${base}/workspaces/${wid}/assignments/${aid}/coverage`,
}
