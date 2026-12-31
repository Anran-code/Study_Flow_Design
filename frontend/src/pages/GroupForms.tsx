import { useState, type FormEvent } from 'react'
import { Check, Plus, Send, UserRoundPlus } from 'lucide-react'
import { ApiError, api } from '../api/client'
import { Dialog, Person } from '../app/Shared'
import { useBoard, type Assignment, type Group } from '../app/WorkbenchContext'
import { canManage } from '../auth/AuthContext'
import { addDays, todayShanghai, toShanghaiInput } from '../lib/time'

function explain(e: unknown) {
  if (!(e instanceof ApiError)) return '操作失败，请稍后再试。'
  switch (e.code) {
    case 'ACCOUNT_NOT_FOUND': return '没有找到这个账号，请核对登录名。'
    case 'ALREADY_MEMBER': return '这位同学已在小组中，可以直接分配任务。'
    case 'ALREADY_INVITED': return '邀请已发出，等待对方接受。'
    case 'INVALID_ASSIGNMENT': return '请填写作业名称并选择未来的截止时间。'
    case 'GROUP_NAME_REQUIRED': return '请填写新小组的名称。'
    case 'FORBIDDEN': return '你没有管理该小组的权限。'
    case 'NOT_FOUND': return '邀请或作业已失效，请刷新工作台。'
    default: return '未能确认结果，请刷新工作台后核对。'
  }
}

export function CreateAssignment({ close }: { close: () => void }) {
  const { groups, group, reload, select } = useBoard()
  const available = groups.filter(g => canManage(g.role))
  const [wid, setWid] = useState(group && canManage(group.role) ? group.id : '')
  const existing = available.find(g => g.id === wid)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    try {
      const result = await api.post<Assignment>('/api/assignments', {
        title: form.get('title'), description: form.get('description'),
        deadline: form.get('deadline') + '+08:00',
        ...(wid ? { workspaceId: wid } : { groupName: form.get('groupName') }),
      })
      await reload()
      select(result.id)
      close()
    } catch (err) {
      setError(explain(err))
    } finally { setBusy(false) }
  }

  return <Dialog title="新建作业" close={() => { if (!busy) close() }}>
    <form className="board-form" onSubmit={submit}>
      <label>作业名称<input autoFocus required name="title" maxLength={200} placeholder="例如，软件工程项目答辩" /></label>
      <label>截止时间（北京时间）
        <input type="datetime-local" required name="deadline" min={toShanghaiInput(new Date().toISOString()).slice(0,16)}
          defaultValue={addDays(todayShanghai(), 7) + 'T18:00'} />
      </label>
      <label>作业说明<textarea rows={3} maxLength={2000} name="description" placeholder="填写交付内容、提交方式或协作约定" /></label>
      <label>负责小组<select value={wid} onChange={e => setWid(e.target.value)}>
        <option value="">新建小组并邀请成员</option>
        {available.map(g => <option key={g.id} value={g.id}>{g.name} · {g.members.length} 人</option>)}
      </select></label>
      {existing ? <div className="group-preview">
        <small>以下成员直接参与本次作业</small>
        <div className="row">{existing.members.map(m => <Person id={m.login} key={m.id} />)}</div>
      </div> : <label>新小组名称<input required name="groupName" maxLength={80} placeholder="例如，第 24 组" /></label>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <div className="actions"><button type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy}><Plus />{busy ? '创建中…' : '创建作业'}</button>
      </div>
    </form>
  </Dialog>
}

export function InviteMembers({ group, assignment, close }: {
  group: Group; assignment: Assignment; close: () => void
}) {
  const { reload } = useBoard()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [login, setLogin] = useState('')
  const path = '/api/workspaces/' + group.id + '/invitations'

  async function change(id?: string) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if (id) await api.del(path + '/' + id)
      else {
        await api.post(path, { assignmentId: assignment.id, login: login.trim() })
        setLogin('')
      }
      setMessage(id ? '已撤回邀请。' : '已发送站内邀请。请同学登录工作台接受。')
      await reload()
    } catch (err) {
      setError(explain(err))
      await reload()
    } finally { setBusy(false) }
  }

  return <Dialog title="邀请成员" close={close}>
    <p className="muted">接受后将加入「{group.name}」，可查看组内全部作业。</p>
    <form className="invite-row" onSubmit={e => { e.preventDefault(); void change() }}>
      <input autoFocus aria-label="成员登录名" placeholder="输入同学的 StudyFlow 登录名" value={login}
        maxLength={100} required onChange={e => setLogin(e.target.value)} />
      <button className="primary" disabled={!login.trim() || busy}><Send />发送邀请</button>
    </form>
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    <h3 className="subheading">已加入 · {group.members.length}</h3>
    <div className="row">{group.members.map(m => <Person key={m.id} id={m.login} />)}</div>
    {!!group.pending.length && <h3 className="subheading">等待接受 · {group.pending.length}</h3>}
    {group.pending.map(i => <div key={i.id} className="between pending-invite">
      <Person id={i.login} /><button className="link" disabled={busy} onClick={() => change(i.id)}>撤回邀请</button>
    </div>)}
    <div className="actions"><button onClick={close}>完成</button></div>
  </Dialog>
}

export function Inbox() {
  const { invitations, reload, select } = useBoard()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function reply(id: string, accept: boolean) {
    setBusy(true)
    setError('')
    try {
      const result = await api.post<{ assignmentId: string }>('/api/me/invitations/' + id, { accept })
      await reload()
      if (accept) select(result.assignmentId)
    } catch (err) {
      setError(explain(err))
      await reload()
    } finally { setBusy(false) }
  }
  return <>
    {error && <p className="alert alert-error">{error}</p>}
    {invitations.map(i => <section className="card between inbox" key={i.id}>
      <div className="row"><UserRoundPlus /><div>
        <strong>{i.inviter} 邀请你加入「{i.groupName}」</strong>
        <p className="muted">{i.title} · 接受后可查看该小组的所有作业。</p>
      </div></div>
      <div className="row">
        <button disabled={busy} onClick={() => reply(i.id, false)}>拒绝</button>
        <button disabled={busy} className="primary" onClick={() => reply(i.id, true)}><Check />接受邀请</button>
      </div>
    </section>)}
  </>
}
