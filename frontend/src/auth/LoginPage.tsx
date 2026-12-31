import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Brand } from '../app/Shared'
import { api, ApiError } from '../api/client'
import { useAuth } from './AuthContext'

export function LoginPage() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const [loginName, setLoginName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [mode, change] = useState('登录')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      if (mode !== '登录') {
        const recover = mode === '找回口令'
        const r = await api.post<{code:string}>('/api/auth/'+(recover?'recover':'register'),{
          login: loginName.trim(),password,...(recover?{code:code.trim()}:{})
        })
        window.prompt('操作成功，请复制并安全保存一次性恢复码。下次找回口令需要它。',r.code)
        change('登录')
        setCode('')
        setPassword('')
        return
      }
      await login(loginName, password)
      navigate('/', { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') setError('账号或口令不正确')
      else if (err instanceof ApiError && err.status === 0) setError('无法连接后端服务，请确认 API 已启动')
      else setError(`操作失败（${err instanceof ApiError ? err.code : '未知错误'}）`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={onSubmit}>
        <Brand />
        <h1>{mode}工作区</h1>
        {mode !== '登录' && <small>账号限 3–32 位字母、数字、下划线或短横线，新口令至少 12 位。</small>}
        {mode === '找回口令' && <label>一次性恢复码<input required value={code} onChange={e=>setCode(e.target.value)}/></label>}

        <label>
          账号
          <input
            value={loginName}
            onChange={(e) => setLoginName(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label>
          口令
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={mode === '登录'?1:12} maxLength={200} autoComplete={mode==='登录'?'current-password':'new-password'}
            required
          />
        </label>

        {error && <div className="alert alert-error">{error}</div>}

        <button type="submit" disabled={busy}>
          {busy ? '处理中…' : mode}
        </button>
        <div className="row">{['登录','注册','找回口令'].filter(m=>m!==mode).map(m=><button type="button" className="link" key={m} disabled={busy} onClick={()=>{change(m);setError(null);setPassword('')}}>{m}</button>)}</div>
        <p className="hint">演示账号　yong · dong · li</p>
      </form>
    </div>
  )
}
