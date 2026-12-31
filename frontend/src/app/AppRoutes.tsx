import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { LoginPage } from '../auth/LoginPage'
import { AppShell } from './AppShell'
import { AvailabilityPage } from '../pages/AvailabilityPage'
import { PlanPage } from '../pages/PlanPage'
import { RequirementsPage } from '../pages/RequirementsPage'
import { TasksPage } from '../pages/TasksPage'
import { DeliveryPage } from '../pages/DeliveryPage'
import { PreferencePage } from '../pages/PreferencePage'
import { WorkbenchProvider } from './WorkbenchContext'
import { WorkbenchPage } from '../pages/WorkbenchPage'
import { useAssignmentContext } from './useAssignmentContext'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth()
  if (loading) return <div className="boot">加载中…</div>
  if (!me) return <Navigate to="/login" replace />
  return <>{children}</>
}

function PlanRoute() {
  const ctx = useAssignmentContext()
  return (
    <PlanPage
      key={ctx.assignmentId}
      workspaceId={ctx.workspaceId}
      assignmentId={ctx.assignmentId}
      canConfirm={ctx.canConfirm}
      assignmentDeadline={ctx.assignment.deadline}
    />
  )
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <WorkbenchProvider><AppShell /></WorkbenchProvider>
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/workbench" replace />} />
        <Route path="workbench" element={<WorkbenchPage />} />
        <Route path="availability" element={<AvailabilityPage />} />
        <Route path="preferences" element={<PreferencePage />} />
        <Route path="plans" element={<PlanRoute />} />
        <Route path="requirements" element={<RequirementsPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="delivery" element={<DeliveryPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
