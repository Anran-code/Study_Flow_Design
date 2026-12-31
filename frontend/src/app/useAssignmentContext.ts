import { canManage } from '../auth/AuthContext'
import { useBoard } from './WorkbenchContext'

// AppShell routes users with no assignment back to the workbench.
export function useAssignmentContext() {
  const { current, group } = useBoard()
  if (!current || !group) throw new Error('No assignment selected')
  return {
    workspaceId: group.id, assignmentId: current.id, role: group.role,
    canConfirm: current.lifecycle === "ACTIVE" && canManage(group.role), group, assignment: current,
  }
}
