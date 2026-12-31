/**
 * Single request layer for every page.
 *
 * Contract (from docs/雍致鸣_实现交接.md and docs/接口与协作约定.md):
 *  - Session lives in an HttpOnly cookie; the client never touches it.
 *  - Every non-GET request must send X-CSRF-Token with the csrfToken from login.
 *  - Business errors are { error: { code, details }, requestId }.
 *  - No CORS: all calls go through the Vite same-origin proxy.
 */

export type ErrorDetails = unknown

export interface ApiErrorBody {
  error: { code: string; details?: ErrorDetails }
  requestId?: string
}

/** Mirrors the backend error codes documented in UC-08 and main.py. */
export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'CSRF_FAILED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'INVALID_CREDENTIALS'
  | 'CONSTRAINT_VIOLATION'
  | 'SCHEDULE_CONFLICT'
  | 'STALE_PROPOSAL'
  | 'PROPOSAL_NOT_CONFIRMABLE'
  | 'ALREADY_APPLIED'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'CONFIRMATION_RETRYABLE'
  | 'PLANNING_BUSY'
  | 'PLANNING_RETRYABLE'
  | 'REQUEST_ID_REUSED'
  | 'PLANNING_ALREADY_ACTIVE'
  | 'TASK_LIST_CHANGED'
  | 'STALE_INPUT'
  | 'NOT_IN_PROGRESS'
  | 'HANDOFF_TOO_EARLY'
  | 'HANDOFF_UNKNOWN'
  | 'HANDOFF_DELAYED'
  | 'HANDOFF_UNSCHEDULED'
  | 'REVIEW_OVERDUE'
  | 'REWORK_CHECK'
  | 'ADVANCE_RESTRICTED'
  | 'LOCAL_SCOPE'
  | 'AVAILABILITY_VERSION_CONFLICT'
  | 'INVALID_AVAILABILITY'
  | 'INVALID_PREVIEW_RANGE'
  | 'SOURCE_COVERAGE_INCOMPLETE'
  // D-01 collaboration module
  | 'REQUIREMENT_CONFIRMED'
  | 'REQUIREMENT_IN_USE'
  | 'DEPENDENCY_CYCLE'
  | 'DEPENDENCY_DUPLICATE'
  | 'CROSS_ASSIGNMENT_DEPENDENCY'
  | 'INVALID_STATE_TRANSITION'
  | 'PREDECESSOR_INCOMPLETE'
  | 'TASK_BLOCKED'
  | 'REOPEN_REASON_REQUIRED'
  | 'TASK_HAS_DEPENDENTS'
  | 'INVALID_ASSIGNMENT'
  | 'GROUP_NAME_REQUIRED'
  | 'ALREADY_MEMBER'
  | 'ALREADY_INVITED'
  | 'ACCOUNT_NOT_FOUND'
  | 'TASK_HAS_HISTORY'
  | 'UNKNOWN'

export class ApiError extends Error {
  readonly code: ApiErrorCode
  readonly status: number
  readonly details?: ErrorDetails
  readonly requestId?: string

  constructor(status: number, body?: ApiErrorBody) {
    const code = (body?.error?.code ?? 'UNKNOWN') as ApiErrorCode
    super(code)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.details = body?.error?.details
    this.requestId = body?.requestId
  }

  /** A request whose response never arrived: the outcome is genuinely unknown. */
  get isAmbiguous(): boolean {
    return this.status === 0
  }
}

let slot = sessionStorage.getItem('sf.slot')
let csrfToken = slot && sessionStorage.getItem('sf.csrf')
/** Notified when the server says the session is gone, so the app can route to login. */
let onUnauthenticated: (() => void) | null = null

export function setCsrfToken(token: string | null, id?: string): void {
  slot = id || null
  csrfToken = token
  if (slot && token) {
    sessionStorage.setItem('sf.slot', slot)
    sessionStorage.setItem('sf.csrf', token)
  } else {
    sessionStorage.removeItem('sf.slot')
    sessionStorage.removeItem('sf.csrf')
  }
}

export function getCsrfToken(): string | null {
  return csrfToken
}

export function setUnauthenticatedHandler(handler: (() => void) | null): void {
  onUnauthenticated = handler
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'
  binary?: boolean
  body?: unknown
  /** Extra headers, e.g. Idempotency-Key for plan confirmation. */
  headers?: Record<string, string>
  signal?: AbortSignal
}

/**
 * Endpoints that establish the session and therefore cannot carry a CSRF token.
 * The backend's login route checks Origin instead (see backend/app/main.py);
 * requiring a token here would make login impossible.
 */
const CSRF_EXEMPT = new Set(['/api/auth/login','/api/auth/register','/api/auth/recover'])

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers }

  const identity = slot
  if (path === '/api/auth/login') headers['X-StudyFlow-Tab'] = '1'
  else if (identity) headers['X-StudyFlow-Slot'] = identity
  if (options.body instanceof Blob) headers['Content-Type'] = 'application/octet-stream'
  else if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.binary) headers.Accept = 'application/octet-stream'
  if (method !== 'GET' && !CSRF_EXEMPT.has(path)) {
    if (!csrfToken) throw new ApiError(403, { error: { code: 'CSRF_FAILED' } })
    headers['X-CSRF-Token'] = csrfToken
  }

  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body instanceof Blob ? options.body : JSON.stringify(options.body),
      signal: options.signal,
    })
  } catch (cause) {
    // Network failure or abort: the request may or may not have reached the server.
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new ApiError(0)
  }

  if (identity !== slot) throw new DOMException('Session changed','AbortError')
  if (response.status === 204) return undefined as T

  if (response.ok && options.binary) return await response.blob() as T
  const text = await response.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }

  if (!response.ok) {
    if (response.status === 401) onUnauthenticated?.()
    throw new ApiError(response.status, (parsed as ApiErrorBody) ?? undefined)
  }
  return parsed as T
}

export const api = {
  download: (path: string) => request<Blob>(path, { binary: true }),
  get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'POST', body }),
  put: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'PUT', body }),
  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'PATCH', body }),
  del: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'DELETE' }),
}
