import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { canManage, useAuth } from '../auth/AuthContext'

export function AppShell() {
  const { me, logout, roleIn } = useAuth()
  const navigate = useNavigate()

  async function onLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  const workspaces = me?.memberships ?? []

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <strong>StudyFlow</strong>
          <span className="muted">第 24 组 · Part III</span>
        </div>

        <nav>
          <NavLink to="/availability">我的可用时间</NavLink>
          <NavLink to="/plans">排程与计划确认</NavLink>
          <NavLink to="/requirements">作业要求确认</NavLink>
          <NavLink to="/tasks">任务与依赖</NavLink>
          <NavLink to="/delivery">交付完整性检查</NavLink>
        </nav>

        <div className="workspaces">
          <h4>我的空间</h4>
          {workspaces.length === 0 && <p className="muted">未加入任何空间</p>}
          {workspaces.map((w) => (
            <div key={w.workspace_id} className="workspace-row">
              <code>{w.workspace_id}</code>
              <span className={`role role-${w.role.toLowerCase()}`}>
                {w.role === 'LEADER' || w.role === 'OWNER' ? '管理者' : '成员'}
              </span>
              {canManage(roleIn(w.workspace_id)) && <span className="muted tiny">可确认</span>}
            </div>
          ))}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <span className="muted">当前用户：{me?.personId}</span>
          <button className="link" onClick={onLogout}>
            退出登录
          </button>
        </header>
        <Outlet />
      </main>
    </div>
  )
}
