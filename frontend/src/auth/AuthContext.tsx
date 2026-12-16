import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, getCsrfToken, setCsrfToken, setUnauthenticatedHandler } from '../api/client'
import { authApi } from '../api/endpoints'
import type { Me, LoginResponse } from '../api/types'

interface AuthState {
  me: Me | null
  loading: boolean
  login: (login: string, password: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
  /** Highest role the person holds in a workspace, or null when not a member. */
  roleIn: (workspaceId: string) => 'LEADER' | 'MEMBER' | 'OWNER' | null
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const next = await api.get<Me>(authApi.me)
      setMe(next)
    } catch {
      // 401 means "not logged in", which is a normal state, not an error page.
      setMe(null)
    }
  }, [])

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setCsrfToken(null)
      setMe(null)
    })
    // The CSRF token lives only in memory and is never persisted, so after a
    // page reload it is gone while the HttpOnly session cookie may still be
    // valid. Treating that as "logged in" would show the app while every write
    // fails with CSRF_FAILED — including logout.
    //
    // A CSRF-recovery endpoint would defeat the purpose of CSRF protection, so
    // instead: if a session cookie exists but we hold no token, end the session
    // and require a fresh login. The user re-enters the password; nothing they
    // had typed is lost because this runs on page load only.
    if (!getCsrfToken()) {
      // Best-effort: the server session may exist. It cannot be closed without
      // a token, so it simply expires. We drop the local view of it.
      setMe(null)
      setCsrfToken(null)
      setLoading(false)
      return () => setUnauthenticatedHandler(null)
    }
    refresh().finally(() => setLoading(false))
    return () => setUnauthenticatedHandler(null)
  }, [refresh])

  const login = useCallback(async (loginName: string, password: string) => {
    const result = await api.post<LoginResponse>(authApi.login, { login: loginName, password })
    setCsrfToken(result.csrfToken)
    await refresh()
  }, [refresh])

  const logout = useCallback(async () => {
    try {
      await api.post(authApi.logout)
    } finally {
      setCsrfToken(null)
      setMe(null)
    }
  }, [])

  const roleIn = useCallback(
    (workspaceId: string) => me?.memberships.find((m) => m.workspace_id === workspaceId)?.role ?? null,
    [me],
  )

  const value = useMemo(
    () => ({ me, loading, login, logout, refresh, roleIn }),
    [me, loading, login, logout, refresh, roleIn],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}

/** True when the person may manage the workspace (OWNER or LEADER). */
export function canManage(role: 'LEADER' | 'MEMBER' | 'OWNER' | null): boolean {
  return role === 'OWNER' || role === 'LEADER'
}
