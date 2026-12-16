import { canManage, useAuth } from '../auth/AuthContext'

/**
 * Explicit "not connected yet" state.
 *
 * D-01 owns backend/app/collaboration/. Until that migration lands these pages
 * must say so. Showing fake data here would let a demo claim a working flow that
 * does not save or re-read anything.
 */
export function NotConnected({ title, endpoint, planned }: { title: string; endpoint: string; planned: string[] }) {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          <p className="muted">该模块的页面结构已就绪，但服务端接口尚未接入。</p>
        </div>
      </header>
      <div className="alert alert-warn">
        <strong>未接入（D-01 待实现）</strong>
        <p>
          需要的接口：<code>{endpoint}</code>
        </p>
        <p>接入后此页面将改为真实读写。当前不展示任何模拟数据，以免被误认为已完成。</p>
      </div>
      <section className="card">
        <h2>接入后这里会提供</h2>
        <ul>
          {planned.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export function useCurrentWorkspace() {
  const { me, roleIn } = useAuth()
  const managed = me?.memberships.find((m) => canManage(m.role))
  const workspaceId = (managed ?? me?.memberships[0])?.workspace_id ?? 'group-a'
  return { workspaceId, role: roleIn(workspaceId) }
}
