import type { AuthStatus } from '@/types/analytics'

const CF_SESSION_KEY = 'ph_cf_auth_session_v1'
const CF_PKCE_KEY = 'ph_cf_auth_pkce_v1'
const ACTIVE_PROJECT_KEY = 'ph_active_project_id_v1'

let activeProjectId = '1'
try {
  const stored = localStorage.getItem(ACTIVE_PROJECT_KEY)
  if (stored && stored.trim()) activeProjectId = stored.trim()
} catch {
  // ignore
}

export function getActiveProjectId(): string {
  return activeProjectId
}

export function setActiveProjectId(projectId: string) {
  const next = String(projectId || '1').trim() || '1'
  activeProjectId = next
  try {
    localStorage.setItem(ACTIVE_PROJECT_KEY, next)
  } catch {
    // ignore
  }
}

interface CfSession {
  access_token: string
  refresh_token: string
  expires_at?: number
  [key: string]: unknown
}

type AuthChangeListener = (status: AuthStatus) => void

let currentStatus: AuthStatus = {
  ok: true,
  authRequired: false,
  authMode: 'none',
  cfAuthUrl: null,
  googleEnabled: false,
  emailEnabled: false,
  googleRedirectUri: '',
  ingestKeyRequired: false,
  authenticated: false,
  forbidden: false,
  user: null,
  error: null,
}

let inflightRefresh: Promise<CfSession | null> | null = null
let inflightCallback: Promise<{ session?: CfSession; error?: string } | null> | null = null
const listeners = new Set<AuthChangeListener>()

export function subscribeAuthStatus(listener: AuthChangeListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emitStatus(next: AuthStatus) {
  currentStatus = next
  for (const listener of listeners) {
    listener(next)
  }
}

export function getAuthStatus(): AuthStatus {
  return currentStatus
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function generateCodeVerifier(length = 32): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return base64UrlEncode(bytes)
}

async function computeCodeChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64UrlEncode(new Uint8Array(digest))
}

function savePkceVerifier(verifier: string) {
  try {
    sessionStorage.setItem(CF_PKCE_KEY, verifier)
  } catch {
    // ignore storage errors
  }
  try {
    localStorage.setItem(CF_PKCE_KEY, verifier)
  } catch {
    // ignore storage errors
  }
}

function readPkceVerifier(): string {
  try {
    const v = sessionStorage.getItem(CF_PKCE_KEY)
    if (v) return v
  } catch {
    // ignore
  }
  try {
    return localStorage.getItem(CF_PKCE_KEY) || ''
  } catch {
    return ''
  }
}

function clearPkceVerifier() {
  try {
    sessionStorage.removeItem(CF_PKCE_KEY)
  } catch {
    // ignore
  }
  try {
    localStorage.removeItem(CF_PKCE_KEY)
  } catch {
    // ignore
  }
}

function getCfSession(): CfSession | null {
  try {
    const raw = localStorage.getItem(CF_SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.access_token === 'string' && typeof parsed.refresh_token === 'string') {
      return parsed as CfSession
    }
  } catch {
    // ignore
  }
  return null
}

function setCfSession(session: CfSession | null) {
  try {
    if (session) localStorage.setItem(CF_SESSION_KEY, JSON.stringify(session))
    else localStorage.removeItem(CF_SESSION_KEY)
  } catch {
    // ignore
  }
}

async function refreshCfSession(): Promise<CfSession | null> {
  const session = getCfSession()
  if (!session?.refresh_token || !currentStatus.cfAuthUrl) return null
  if (inflightRefresh) return inflightRefresh
  inflightRefresh = (async () => {
    try {
      const res = await fetch(`${currentStatus.cfAuthUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setCfSession(null)
        }
        return null
      }
      const next = (await res.json()) as CfSession
      setCfSession(next)
      return next
    } catch {
      return null
    } finally {
      inflightRefresh = null
    }
  })()
  return inflightRefresh
}

async function getFreshAccessToken(): Promise<string> {
  const session = getCfSession()
  if (!session) return ''
  const nowSec = Math.floor(Date.now() / 1000)
  if (typeof session.expires_at === 'number' && session.expires_at - nowSec <= 60) {
    const refreshed = await refreshCfSession()
    return refreshed?.access_token || ''
  }
  return session.access_token
}

export async function startGoogleLogin(): Promise<void> {
  if (!currentStatus.cfAuthUrl) return
  const verifier = generateCodeVerifier(32)
  const challenge = await computeCodeChallengeS256(verifier)
  savePkceVerifier(verifier)
  const redirectTo = `${window.location.origin}${window.location.pathname}`
  const authorizeUrl = new URL(`${currentStatus.cfAuthUrl}/auth/v1/authorize`)
  authorizeUrl.searchParams.set('provider', 'google')
  authorizeUrl.searchParams.set('code_challenge', challenge)
  authorizeUrl.searchParams.set('code_challenge_method', 'S256')
  authorizeUrl.searchParams.set('redirect_to', redirectTo)
  window.location.assign(authorizeUrl.toString())
}

async function handleOAuthCallbackIfPresent(cfAuthUrl: string): Promise<{ session?: CfSession; error?: string } | null> {
  const parsed = new URL(window.location.href)
  const errParam = parsed.searchParams.get('error')
  const errDesc = parsed.searchParams.get('error_description')
  const code = parsed.searchParams.get('code')
  if (!errParam && !code) return null
  if (inflightCallback) return inflightCallback

  inflightCallback = (async () => {
    if (window.history?.replaceState) {
      const cleaned = new URL(window.location.href)
      cleaned.searchParams.delete('code')
      cleaned.searchParams.delete('error')
      cleaned.searchParams.delete('error_description')
      window.history.replaceState({}, document.title, cleaned.toString())
    }
    if (errParam) {
      clearPkceVerifier()
      return { error: errDesc || `Google 登录失败: ${errParam}` }
    }
    const verifier = readPkceVerifier()
    clearPkceVerifier()
    const res = await fetch(`${cfAuthUrl}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auth_code: code,
        ...(verifier ? { code_verifier: verifier } : {}),
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.access_token) {
      return { error: data?.message || data?.error || 'OAuth 授权码交换失败，请重试。' }
    }
    setCfSession(data as CfSession)
    return { session: data as CfSession }
  })()

  try {
    return await inflightCallback
  } finally {
    inflightCallback = null
  }
}

export async function signInWithPassword(email: string, password: string): Promise<AuthStatus> {
  if (!currentStatus.cfAuthUrl) {
    throw new Error('认证中心地址 (CF_AUTH_URL) 未配置')
  }
  const res = await fetch(`${currentStatus.cfAuthUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.access_token) {
    throw new Error(data?.message || data?.error_description || data?.error || '登录失败，请检查邮箱与密码。')
  }
  setCfSession(data as CfSession)

  const statusRes = await fetch('/api/auth/status', {
    headers: { Authorization: `Bearer ${data.access_token}` },
  })
  const statusData = (await statusRes.json().catch(() => ({}))) as AuthStatus
  if (!statusData.authenticated && !statusData.forbidden) {
    setCfSession(null)
    emitStatus({ ...currentStatus, ...statusData })
    throw new Error(statusData.error || '身份校验失败。')
  }
  const merged = { ...currentStatus, ...statusData }
  emitStatus(merged)
  return merged
}

export async function signOut(): Promise<void> {
  const session = getCfSession()
  if (session?.access_token && currentStatus.cfAuthUrl) {
    await fetch(`${currentStatus.cfAuthUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ scope: 'local' }),
    }).catch(() => {
      // ignore network errors on logout
    })
  }
  setCfSession(null)
  emitStatus({
    ...currentStatus,
    authenticated: false,
    forbidden: false,
    user: null,
    error: null,
  })
}

export async function bootstrapAuth(): Promise<AuthStatus> {
  const initialRes = await fetch('/api/auth/status')
  const initialStatus = (await initialRes.json()) as AuthStatus
  currentStatus = { ...currentStatus, ...initialStatus }

  let callbackError: string | null = null
  if (initialStatus.authMode === 'cf-d1-auth' && initialStatus.cfAuthUrl) {
    const cb = await handleOAuthCallbackIfPresent(initialStatus.cfAuthUrl)
    if (cb?.error) callbackError = cb.error
  }

  const headers = new Headers()
  if (initialStatus.authMode === 'cf-d1-auth') {
    const token = await getFreshAccessToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)
  }

  const finalRes = await fetch('/api/auth/status', { headers })
  const finalStatus = (await finalRes.json()) as AuthStatus
  const merged: AuthStatus = {
    ...currentStatus,
    ...finalStatus,
    error: callbackError || finalStatus.error || null,
  }
  emitStatus(merged)
  return merged
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {})
  if (!headers.has('X-Project-Id') && activeProjectId) {
    headers.set('X-Project-Id', activeProjectId)
  }
  if (currentStatus.authMode === 'cf-d1-auth') {
    const token = await getFreshAccessToken()
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`)
    }
  }

  let resp = await fetch(input, { ...init, headers })

  if (resp.status === 401 && currentStatus.authMode === 'cf-d1-auth' && !input.includes('/api/auth/status')) {
    const refreshed = await refreshCfSession()
    if (refreshed?.access_token) {
      const retryHeaders = new Headers(init.headers || {})
      retryHeaders.set('Authorization', `Bearer ${refreshed.access_token}`)
      resp = await fetch(input, { ...init, headers: retryHeaders })
    }
  }

  if ((resp.status === 401 || resp.status === 403) && !input.includes('/api/auth/status')) {
    const body = await resp.clone().json().catch(() => ({}))
    if (resp.status === 403) {
      emitStatus({
        ...currentStatus,
        authenticated: false,
        forbidden: true,
        user: body.user || currentStatus.user,
        error: body.error || '当前账号无权访问此看板。',
      })
    } else if (currentStatus.authRequired) {
      emitStatus({
        ...currentStatus,
        authenticated: false,
        forbidden: false,
        user: null,
        error: body.error || '会话已过期或未登录，请使用 Google 账号或邮箱密码登录。',
      })
    }
  }

  return resp
}
