import { canManage } from '../auth/AuthContext'
import { useCurrentWorkspace } from '../pages/NotConnected'

export function useAssignmentContext() {
  const { workspaceId, role } = useCurrentWorkspace()
  if (!role) return null
  // Use the same assignment convention as the requirements and tasks pages.
  return { workspaceId, assignmentId: `${workspaceId}-assignment`, canConfirm: canManage(role) }
}
