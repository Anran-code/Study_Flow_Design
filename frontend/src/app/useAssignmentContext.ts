import { useEffect, useState } from 'react'
import { canManage, useAuth } from '../auth/AuthContext'
import type { ProposalView } from '../pages/PlanPage'

/**
 * Workspace/assignment context.
 *
 * The backend has no assignment-listing endpoint yet (D-01 owns it). Until it
 * lands, the context falls back to the seeded demo ids so the plan page can be
 * exercised against real data. The fallback is surfaced in the UI as
 * "种子演示数据", never hidden.
 */

export interface AssignmentContext {
  workspaceId: string
  assignmentId: string
  canConfirm: boolean
  proposals: ProposalView[]
  source: 'API' | 'SEED_FALLBACK'
}

const SEED_WORKSPACE = 'group-a'

export function useAssignmentContext(): AssignmentContext {
  const { me, roleIn } = useAuth()
  const [workspaceId, setWorkspaceId] = useState<string>('')

  useEffect(() => {
    if (!me || me.memberships.length === 0) return
    // Prefer a workspace the person can manage, else the first membership.
    const managed = me.memberships.find((m) => canManage(m.role))
    setWorkspaceId((managed ?? me.memberships[0]).workspace_id)
  }, [me])

  const resolved = workspaceId || SEED_WORKSPACE
  const isSeed = resolved === SEED_WORKSPACE

  return {
    workspaceId: resolved,
    assignmentId: `${resolved}-assignment`,
    canConfirm: canManage(roleIn(resolved)),
    proposals: isSeed ? SEED_PROPOSALS : [],
    source: isSeed ? 'SEED_FALLBACK' : 'API',
  }
}

/**
 * The seed script (scripts/seed_demo.py) inserts exactly one proposal per group
 * with basis token "demo-basis" and no base revision. These are explicit
 * integration fixtures, NOT solver output.
 */
const SEED_PROPOSALS: ProposalView[] = [
  {
    proposalId: 'group-a-proposal',
    basisToken: 'demo-basis',
    basePlanRevisionId: null,
    status: 'PENDING',
    summary: '种子集成夹具（非算法生成）',
  },
]
