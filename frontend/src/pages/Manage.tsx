import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth, canManage } from '../auth/AuthContext'
import { Dialog } from '../app/Shared'
import { useBoard } from '../app/WorkbenchContext'
import { formatShanghai,toShanghaiInput } from '../lib/time'

export function AccountTools(){
  const {select,assignments}=useBoard()
  const navigate=useNavigate()
  const [notes,setNotes]=useState<{event_id:string;revision_id:string;assignment_id:string;title:string;number:number;created_at:string}[]>()
  const [password,setPassword]=useState(false)
  async function change(form:FormData){
    const current=form.get('current'), password=form.get('password')
    try{
      const result=await api.post<{code:string}>('/api/auth/password',{current,password})
      prompt('口令已更新，请保存新恢复码并重新登录。旧恢复码已失效。',result.code)
      sessionStorage.removeItem('sf.slot')
      sessionStorage.removeItem('sf.csrf')
      location.reload()
    }catch{alert('修改失败，请确认原口令和网络连接。')}
  }
  return <div className="row">
    <a className="link" href="/login" target="_blank" rel="noopener noreferrer">另开账号</a>
    <button className="link" onClick={async()=>{try{setNotes(await api.get('/api/me/notifications'))}catch{alert('通知加载失败')}}}>计划通知</button>
    <button className="link" onClick={()=>setPassword(true)}>修改口令</button>
    {password && <Dialog title="修改口令" close={()=>setPassword(false)}>
      <form onSubmit={e=>{e.preventDefault();void change(new FormData(e.currentTarget))}}>
        <label>原口令<input required type="password" name="current" autoComplete="current-password"/></label>
        <label>新口令（至少 12 位）<input required minLength={12} maxLength={200} type="password" autoComplete="new-password" name="password"/></label>
        <button className="primary">修改并退出所有会话</button>
      </form></Dialog>}
    {notes && <Dialog title="计划通知" close={()=>setNotes(undefined)}>
      {!notes.length && <p>暂时没有计划发布通知。</p>}
      {notes.map(n=><p key={n.event_id}><button disabled={!assignments.some(a=>a.id===n.assignment_id)} onClick={()=>{select(n.assignment_id);navigate('/plans?revision='+encodeURIComponent(n.revision_id));setNotes(undefined)}}>{n.title} · 已发布第 {n.number} 版 · {formatShanghai(n.created_at)}</button></p>)}
    </Dialog>}
  </div>
}

export function Manage(){
  const {current,group,reload}=useBoard()
  const {me,refresh}=useAuth()
  const [open,setOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const [events,history]=useState<{id:number;action:string;actor_id:string;created_at:string;reason:string}[]>([])
  if(!current||!group)return null
  const a=current, manager=canManage(group.role), closed=a.lifecycle!=='ACTIVE'
  const base='/api/workspaces/'+a.workspaceId, path=base+'/assignments/'+a.id
  const ready=a.tasks.length>0 && a.tasks.every(t=>t.state==='DONE') && a.requirementCount>0 && !a.unconfirmed && a.coveredCount===a.requirementCount
  async function save(call:()=>Promise<unknown>){
    setBusy(true)
    try{await call();setOpen(false);await refresh();await reload()}
    catch{alert('操作未完成，请刷新状态。退出或移除前需先转交未完成任务，结束前需完成全部验收和核验。')}
    finally{setBusy(false)}
  }
  function transition(state:string){
    const reason=state==='ACTIVE'?prompt('请填写重开原因')?.trim():''
    if(state==='ACTIVE'?!reason:!confirm(state==='ARCHIVED'?'确认归档？':'确认结束作业并释放排程占用？结束后作业只读。'))return
    void save(()=>api.post(path+'/lifecycle',{state,reason}))
  }
  function update(data:FormData){
    const deadline=data.get('deadline')+'+08:00'
    const affected=a.tasks.filter(t=>Date.parse(t.deadline)>Date.parse(deadline))
    if(affected.length && (!a.deadline || Date.parse(deadline)!==Date.parse(a.deadline)))return alert('请先调整以下任务截止时间：'+affected.map(t=>t.title).join('、'))
    const title=String(data.get('title')).trim()
    if(title)void save(()=>api.patch(path,{title,description:data.get('description'),deadline}))
  }
  return <div className="row">
    {closed && <strong>{a.title} · {a.lifecycle==='ARCHIVED'?'已归档':'已结束'} · {a.completedBy} · {formatShanghai(a.completedAt!)} · {a.tasks.length} 项任务已验收 · {a.coveredCount} 项已核验</strong>}
    <button onClick={()=>{setOpen(true);api.get<typeof events>(path+'/events').then(history).catch(()=>alert('记录读取失败'))}}>作业与成员管理</button>
    {manager && !closed && ready && <button className="primary" disabled={busy} onClick={()=>transition('COMPLETED')}>结束作业</button>}
    {manager && a.lifecycle==='COMPLETED' && <button disabled={busy} onClick={()=>transition('ARCHIVED')}>归档</button>}
    {manager && closed && <button disabled={busy} onClick={()=>transition('ACTIVE')}>重开作业</button>}
    {open && <Dialog title="作业与成员管理" close={()=>setOpen(false)}>
      {manager && !closed ? <form onSubmit={e=>{e.preventDefault();update(new FormData(e.currentTarget))}}>
        <label>标题<input name="title" required maxLength={200} defaultValue={a.title}/></label>
        <label>说明<textarea name="description" maxLength={2000} defaultValue={a.description||''}/></label>
        <label>截止时间（北京时间）<input name="deadline" type="datetime-local" step="1" required defaultValue={a.deadline?toShanghaiInput(a.deadline):''}/></label>
        <p>修改截止时间后请重新排程。任务全部验收、要求全部确认且成果核验通过后，可在工作台结束作业。</p>
        <button disabled={busy}>保存作业</button>
      </form>:<p>{a.description}</p>}
      {group.kind==='GROUP' && group.members.map(m=>{
        const url=base+'/members/'+encodeURIComponent(m.id)
        return <p key={m.id} className="row">{m.login} · {m.role==='LEADER'?'组长':'成员'}
          {m.role==='MEMBER' && manager && <button disabled={busy} onClick={()=>confirm('将整个小组的组长权限转让给 '+m.login+'？') && save(()=>api.put(url+'/role',{role:'LEADER'}))}>转让组长</button>}
          {m.role==='MEMBER' && (manager||m.id===me?.personId) && <button disabled={busy} onClick={()=>confirm('确认让 '+m.login+' 退出整个小组？') && save(()=>api.del(url))}>{manager?'移除':'退出小组'}</button>}
        </p>})}
      <details><summary>变更记录</summary>{events.map(h=><p key={h.id}>{formatShanghai(h.created_at)} · {h.actor_id} · {h.action} {h.reason}</p>)}</details>
    </Dialog>}
  </div>
}
