import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { LoginPage } from '../auth/LoginPage'
import { AppShell } from './AppShell'
import { AvailabilityPage } from '../pages/AvailabilityPage'
import { PlanPage } from '../pages/PlanPage'
import { RequirementsPage } from '../pages/RequirementsPage'
import { TasksPage } from '../pages/TasksPage'
import { DeliveryPage } from '../pages/DeliveryPage'
import { useAssignmentContext } from './useAssignmentContext'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth()
  if (loading) return <div className="boot">加载中…</div>
  if (!me) return <Navigate to="/login" replace />
  return <>{children}</>
}

function PlanRoute() {
  const ctx = useAssignmentContext()
  if (!ctx) return <p className="muted">加入空间后即可查看计划。</p>
  return (
    <PlanPage
      key={ctx.assignmentId}
      workspaceId={ctx.workspaceId}
      assignmentId={ctx.assignmentId}
      canConfirm={ctx.canConfirm}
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
            <AppShell />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/availability" replace />} />
        <Route path="availability" element={<AvailabilityPage />} />
        <Route path="plans" element={<PlanRoute />} />
        <Route path="requirements" element={<RequirementsPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="delivery" element={<DeliveryPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
