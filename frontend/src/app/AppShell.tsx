import { AccountTools } from '../pages/Manage'
import { useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ArrowUpRight, BookOpen, LayoutDashboard, CalendarDays, CalendarRange, ClipboardCheck, FileCheck2, GitFork, Layers, LogOut, Menu, ChevronDown, X, SlidersHorizontal } from 'lucide-react'
import { canManage, useAuth } from '../auth/AuthContext'
import { useBoard } from './WorkbenchContext'
import { Brand, Dialog, Person } from './Shared'

const routes = [
  { to: '/workbench', Icon: LayoutDashboard, title: '作业工作台', hint: '创建或切换作业，邀请同学，查看待办与验收进度。' },
  { to: '/availability', Icon: CalendarDays, title: '我的可用时间', hint: '填好自己有空的时段，让系统知道什么时候能安排任务。' },
  { to: '/preferences', Icon: SlidersHorizontal, title: '我的排程偏好', hint: '填写希望优先或避开的时段、是否接受提前及最短通知；只影响你自己。' },
  { to: '/requirements', Icon: FileCheck2, title: '作业要求确认', hint: '录入作业要求，管理者逐项确认后才能排程。' },
  { to: '/tasks', Icon: GitFork, title: '任务与依赖', hint: '拆分任务，指定负责人、工时和先后顺序。' },
  { to: '/plans', Icon: CalendarRange, title: '排程与计划确认', hint: '管理者生成草案并确认，成员按生效计划推进任务。' },
  { to: '/delivery', Icon: ClipboardCheck, title: '交付完整性检查', hint: '按要求检查缺失的材料，打开证据后再核验。' },
]

export function AppShell() {
  const { me, logout } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { current, assignments, group, groups, select, invitations } = useBoard()
  const needsAssignment = !['/','/availability','/workbench'].includes(pathname)
  const closed = needsAssignment && current && current.lifecycle!=='ACTIVE'
  const role = group?.role ?? null
  const [guide, setGuide] = useState(false)
  const [menu, setMenu] = useState(false)
  const [spaces, setSpaces] = useState(false)

  async function onLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className="shell">
      <div className="mobile-bar"><Brand /><button className="icon" aria-label="打开导航" onClick={() => setMenu(true)}><Menu /></button></div>
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}
      <aside className={'sidebar' + (menu ? ' open' : '')}>
        <div className="between"><Brand /><button className="icon menu-close" aria-label="关闭导航" onClick={() => setMenu(false)}><X /></button></div>
        <button className="workspace" aria-label="切换作业" title={current?.title} onClick={() => setSpaces(true)}>
          <Layers /><span>{current?.title ?? '选择作业'}</span><ChevronDown size={15} />
        </button>
        <nav aria-label="工作区">
          {routes.map(({ to, Icon, title }, index) => (
            <div key={to}>
              {index === 3 && <div className="eyebrow">小组协作</div>}
              <NavLink to={to} onClick={() => setMenu(false)}><Icon />{title}{!index && invitations.length > 0 && <b className="mail-count">{invitations.length}</b>}</NavLink>
            </div>
          ))}
        </nav>

        <AccountTools/>
        <button className="guide" onClick={() => setGuide(true)}>
          <BookOpen /> 使用指南 <ArrowUpRight size={16} />
        </button>
        <div className="account">
          <Person id={me!.personId} /><span className="muted">{canManage(role) ? '管理者' : '成员'}</span>
          <button aria-label="退出登录" title="退出登录" className="icon" onClick={onLogout}><LogOut /></button>
        </div>
      </aside>
      <main key={pathname + (current?.id ?? '')} className="main">
        {pathname !== '/workbench' && <div className="trail">
          <Link to="/workbench">作业工作台</Link><span>/</span>
          <button className="link" onClick={() => setSpaces(true)}>{current?.title || '选择作业'}<ChevronDown /></button>
        </div>}
        {closed && <p className="notice">作业已结束 · 只读。管理者可返回工作台重开。</p>}
        {needsAssignment && !current ? <Navigate to="/workbench" replace /> : <Outlet />}
      </main>
      {guide && <Dialog title="如何使用 StudyFlow" close={() => setGuide(false)}>
        <div className="guide-list">
          {routes.map(({ to, hint, title }, i) => (
            <Link key={to} to={to} onClick={() => { setGuide(false); setMenu(false) }}>
              <b>{i + 1}</b><div><strong>{title}</strong><p className="muted">{hint}</p></div><ArrowUpRight />
            </Link>
          ))}
        </div>
      </Dialog>}
      {spaces && <Dialog title="切换作业" close={() => setSpaces(false)}>
        <div className="switch-list">
          {assignments.map(a => {
            const g = groups.find(w => w.id === a.workspaceId)!
            return <button key={a.id} aria-pressed={current?.id === a.id} onClick={() => {
              select(a.id)
              setSpaces(false)
              setMenu(false)
              navigate('/workbench')
            }}>
              <strong>{a.title}</strong><small>{g.name} · {canManage(g.role) ? '组长' : '成员'}</small>
            </button>
          })}
          {!assignments.length && <p className="muted">还没有作业，请前往工作台新建或接受小组邀请。</p>}
        </div>
      </Dialog>}
    </div>
  )
}
