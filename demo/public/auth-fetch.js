;(function () {
    const CF_SESSION_KEY = 'ph_cf_auth_session_v1'
    const CF_PKCE_KEY = 'ph_cf_auth_pkce_v1'
    const ADMIN_TOKEN_KEY = 'ph_admin_token'
    const nativeFetch = window.fetch.bind(window)

    let authConfig = {
        authRequired: false,
        authMode: 'admin-token',
        cfAuthUrl: '',
        googleEnabled: false,
        googleRedirectUri: '',
        authenticated: false,
        forbidden: false,
        user: null,
        error: null,
    }
    let inflightRefresh = null
    let inflightCallback = null
    let modalEl = null
    let userPillEl = null

    function base64UrlEncode(bytes) {
        let binary = ''
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i])
        }
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    }

    function generateCodeVerifier(length = 32) {
        const bytes = new Uint8Array(length)
        crypto.getRandomValues(bytes)
        return base64UrlEncode(bytes)
    }

    async function computeCodeChallengeS256(verifier) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
        return base64UrlEncode(new Uint8Array(digest))
    }

    function savePkceVerifier(verifier) {
        try {
            sessionStorage.setItem(CF_PKCE_KEY, verifier)
        } catch {}
        try {
            localStorage.setItem(CF_PKCE_KEY, verifier)
        } catch {}
    }

    function readPkceVerifier() {
        try {
            const v = sessionStorage.getItem(CF_PKCE_KEY)
            if (v) return v
        } catch {}
        try {
            return localStorage.getItem(CF_PKCE_KEY) || ''
        } catch {
            return ''
        }
    }

    function clearPkceVerifier() {
        try {
            sessionStorage.removeItem(CF_PKCE_KEY)
        } catch {}
        try {
            localStorage.removeItem(CF_PKCE_KEY)
        } catch {}
    }

    function getAdminToken() {
        try {
            return sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''
        } catch {
            return ''
        }
    }

    function setAdminToken(token) {
        try {
            if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token.trim())
            else sessionStorage.removeItem(ADMIN_TOKEN_KEY)
        } catch {}
    }

    function getCfSession() {
        try {
            const raw = localStorage.getItem(CF_SESSION_KEY)
            if (!raw) return null
            const parsed = JSON.parse(raw)
            if (parsed && typeof parsed.access_token === 'string' && typeof parsed.refresh_token === 'string') {
                return parsed
            }
        } catch {}
        return null
    }

    function setCfSession(session) {
        try {
            if (session) localStorage.setItem(CF_SESSION_KEY, JSON.stringify(session))
            else localStorage.removeItem(CF_SESSION_KEY)
        } catch {}
    }

    async function refreshCfSession() {
        const current = getCfSession()
        if (!current?.refresh_token || !authConfig.cfAuthUrl) return null
        if (inflightRefresh) return inflightRefresh
        inflightRefresh = (async () => {
            try {
                const res = await nativeFetch(
                    `${authConfig.cfAuthUrl}/auth/v1/token?grant_type=refresh_token`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ refresh_token: current.refresh_token }),
                    }
                )
                if (!res.ok) {
                    if (res.status === 401 || res.status === 403) setCfSession(null)
                    return null
                }
                const next = await res.json()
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

    async function getFreshAccessToken() {
        const session = getCfSession()
        if (!session) return ''
        const nowSec = Math.floor(Date.now() / 1000)
        if (typeof session.expires_at === 'number' && session.expires_at - nowSec <= 60) {
            const refreshed = await refreshCfSession()
            return refreshed?.access_token || ''
        }
        return session.access_token
    }

    async function startGoogleLogin() {
        if (!authConfig.cfAuthUrl) return
        const verifier = generateCodeVerifier(32)
        const challenge = await computeCodeChallengeS256(verifier)
        savePkceVerifier(verifier)
        const redirectTo = `${window.location.origin}${window.location.pathname}`
        const authorizeUrl = new URL(`${authConfig.cfAuthUrl}/auth/v1/authorize`)
        authorizeUrl.searchParams.set('provider', 'google')
        authorizeUrl.searchParams.set('code_challenge', challenge)
        authorizeUrl.searchParams.set('code_challenge_method', 'S256')
        authorizeUrl.searchParams.set('redirect_to', redirectTo)
        window.location.assign(authorizeUrl.toString())
    }

    async function handleOAuthCallbackIfPresent() {
        if (!authConfig.cfAuthUrl) return null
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
            const res = await nativeFetch(`${authConfig.cfAuthUrl}/auth/v1/token?grant_type=pkce`, {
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
            setCfSession(data)
            return { session: data }
        })()
        try {
            return await inflightCallback
        } finally {
            inflightCallback = null
        }
    }

    async function signOut() {
        const session = getCfSession()
        if (session?.access_token && authConfig.cfAuthUrl) {
            await nativeFetch(`${authConfig.cfAuthUrl}/auth/v1/logout`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({ scope: 'local' }),
            }).catch(() => {})
        }
        setCfSession(null)
        setAdminToken('')
        window.location.reload()
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
    }

    function renderUserPill(user) {
        const container = document.querySelector('.topbar-controls')
        if (!container || !user || !user.email) return
        if (!userPillEl) {
            userPillEl = document.createElement('div')
            userPillEl.id = 'ph-user-pill'
            userPillEl.style.cssText =
                'display:inline-flex;align-items:center;gap:8px;padding:4px 10px;border-radius:999px;background:rgba(15,23,42,0.85);border:1px solid #334155;color:#e2e8f0;font-size:12px;'
            container.appendChild(userPillEl)
        }
        const avatarHtml = user.avatarUrl
            ? `<img src="${escapeHtml(user.avatarUrl)}" alt="" style="width:20px;height:20px;border-radius:50%;object-fit:cover;" />`
            : ''
        userPillEl.innerHTML = `
            ${avatarHtml}
            <span style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(user.email)}</span>
            <button id="ph-logout-btn" type="button" style="background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:12px;padding:0 2px;">退出</button>
        `
        userPillEl.querySelector('#ph-logout-btn').addEventListener('click', () => {
            void signOut()
        })
    }

    const googleIconSvg = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" style="flex-shrink:0;">
        <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"/>
        <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"/>
        <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"/>
        <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"/>
    </svg>`

    function ensureAuthModal(message, options = {}) {
        if (!modalEl) {
            modalEl = document.createElement('div')
            modalEl.id = 'ph-auth-modal'
            modalEl.style.cssText =
                'position:fixed;inset:0;background:rgba(2,6,23,0.86);backdrop-filter:blur(6px);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;'
            document.body.appendChild(modalEl)
        }
        modalEl.style.display = 'flex'

        if (authConfig.authMode === 'cf-d1-auth') {
            const isForbidden = Boolean(options.forbidden || authConfig.forbidden)
            const currentEmail = options.email || authConfig.user?.email || ''
            const googleNote = !authConfig.googleEnabled
                ? `<div style="margin-top:10px;padding:8px 10px;border-radius:6px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);color:#fcd34d;font-size:11px;line-height:1.5;">
                    当前 <code>cf-d1-auth</code> 尚未配置 Google OAuth 凭证（回调地址：<code>${escapeHtml(authConfig.googleRedirectUri || `${authConfig.cfAuthUrl}/auth/v1/callback`)}</code>）。在配置前可暂时使用下方邮箱密码登录。
                   </div>`
                : ''
            const forbiddenBox = isForbidden
                ? `<div style="margin-bottom:12px;padding:10px;border-radius:8px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.4);color:#fca5a5;font-size:12px;line-height:1.5;">
                    当前已登录账号 <strong>${escapeHtml(currentEmail)}</strong> 无权访问此看板。
                    <div style="margin-top:8px;">
                        <button id="ph-switch-account-btn" type="button" style="background:#ef4444;color:#fff;border:none;border-radius:6px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;">切换 Google 账号 / 退出登录</button>
                    </div>
                   </div>`
                : ''

            modalEl.innerHTML = `
                <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:24px;max-width:440px;width:100%;color:#e2e8f0;font-family:system-ui,sans-serif;box-shadow:0 24px 60px rgba(0,0,0,0.55);">
                    <h3 style="margin:0 0 6px;font-size:17px;">🔒 登录 PostHog Analytics Dashboard</h3>
                    <p id="ph-auth-msg" style="margin:0 0 14px;font-size:12px;color:#94a3b8;line-height:1.5;">
                        ${escapeHtml(message || '已统一接入 CF D1 Auth 认证中心，请使用已授权的 Google 账号登录。')}
                    </p>
                    ${forbiddenBox}
                    <button id="ph-google-login-btn" type="button"
                        style="width:100%;display:flex;align-items:center;justify-content:center;gap:10px;background:#fff;color:#0f172a;border:1px solid #cbd5e1;border-radius:8px;padding:10px 14px;font-size:14px;font-weight:600;cursor:pointer;">
                        ${googleIconSvg}
                        <span>使用 Google 账号登录</span>
                    </button>
                    ${googleNote}
                    <details style="margin-top:14px;border-top:1px solid #1e293b;padding-top:12px;" ${!authConfig.googleEnabled ? 'open' : ''}>
                        <summary style="font-size:12px;color:#94a3b8;cursor:pointer;user-select:none;">或使用 CF Auth 邮箱密码登录</summary>
                        <form id="ph-cf-email-form" style="display:flex;flex-direction:column;gap:8px;margin-top:10px;">
                            <input id="ph-cf-email" type="email" placeholder="已授权邮箱地址" required
                                style="background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:8px 10px;font-size:13px;" />
                            <input id="ph-cf-password" type="password" placeholder="密码" required
                                style="background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:8px 10px;font-size:13px;" />
                            <button type="submit" style="background:#38bdf8;color:#0f172a;border:none;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer;">登录</button>
                        </form>
                    </details>
                </div>
            `

            modalEl.querySelector('#ph-google-login-btn').addEventListener('click', () => {
                void startGoogleLogin()
            })
            const switchBtn = modalEl.querySelector('#ph-switch-account-btn')
            if (switchBtn) {
                switchBtn.addEventListener('click', () => {
                    void signOut()
                })
            }
            modalEl.querySelector('#ph-cf-email-form').addEventListener('submit', async (e) => {
                e.preventDefault()
                const email = modalEl.querySelector('#ph-cf-email').value.trim()
                const password = modalEl.querySelector('#ph-cf-password').value
                const msgEl = modalEl.querySelector('#ph-auth-msg')
                try {
                    const res = await nativeFetch(
                        `${authConfig.cfAuthUrl}/auth/v1/token?grant_type=password`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ email, password }),
                        }
                    )
                    const data = await res.json().catch(() => ({}))
                    if (!res.ok || !data?.access_token) {
                        msgEl.textContent = `❌ ${data?.message || data?.error || '登录失败，请检查邮箱与密码。'}`
                        return
                    }
                    setCfSession(data)
                    const statusRes = await nativeFetch('/api/auth/status', {
                        headers: { Authorization: `Bearer ${data.access_token}` },
                    })
                    const statusData = await statusRes.json().catch(() => ({}))
                    if (statusData.authenticated) {
                        modalEl.style.display = 'none'
                        window.location.reload()
                    } else if (statusData.forbidden) {
                        ensureAuthModal(statusData.error || '当前账号无访问权限。', {
                            forbidden: true,
                            email: statusData.user?.email || email,
                        })
                    } else {
                        setCfSession(null)
                        msgEl.textContent = `❌ ${statusData.error || '身份校验失败。'}`
                    }
                } catch (err) {
                    msgEl.textContent = `❌ 网络异常: ${err?.message || err}`
                }
            })
            return
        }

        // Legacy fallback when CF_AUTH_URL is not configured
        modalEl.innerHTML = `
            <div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:20px;max-width:420px;width:100%;color:#e2e8f0;font-family:system-ui,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,0.5);">
                <h3 style="margin:0 0 8px;font-size:16px;">🔒 需要访问鉴权 (Admin Token)</h3>
                <p id="ph-auth-msg" style="margin:0 0 12px;font-size:12px;color:#94a3b8;">${escapeHtml(message || '请输入部署时配置的 ADMIN_TOKEN 以解锁控制台。')}</p>
                <form id="ph-auth-form" style="display:flex;gap:8px;">
                    <input id="ph-auth-input" type="password" placeholder="输入 X-Admin-Token" required
                        style="flex:1;background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:8px 10px;font-size:13px;" />
                    <button type="submit" style="background:#38bdf8;color:#0f172a;border:none;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer;">解锁</button>
                </form>
            </div>
        `
        modalEl.querySelector('#ph-auth-form').addEventListener('submit', async (e) => {
            e.preventDefault()
            const val = modalEl.querySelector('#ph-auth-input').value.trim()
            if (!val) return
            setAdminToken(val)
            const res = await nativeFetch('/api/auth/status', {
                headers: { 'X-Admin-Token': val },
            })
            const data = await res.json().catch(() => ({}))
            if (data.authenticated) {
                modalEl.style.display = 'none'
                window.location.reload()
            } else {
                setAdminToken('')
                modalEl.querySelector('#ph-auth-msg').textContent = '❌ Token 无效，请重新输入。'
            }
        })
    }

    async function buildAuthHeaders(initHeaders) {
        const headers = new Headers(initHeaders || {})
        if (authConfig.authMode === 'cf-d1-auth') {
            const accessToken = await getFreshAccessToken()
            if (accessToken && !headers.has('Authorization')) {
                headers.set('Authorization', `Bearer ${accessToken}`)
            }
        }
        const adminToken = getAdminToken()
        if (adminToken && !headers.has('X-Admin-Token')) {
            headers.set('X-Admin-Token', adminToken)
        }
        return headers
    }

    window.fetch = async function (input, init = {}) {
        const urlStr = typeof input === 'string' ? input : input?.url || ''
        const isLocalApi =
            urlStr.startsWith('/api/') ||
            urlStr.startsWith(`${window.location.origin}/api/`)

        if (isLocalApi && !urlStr.includes('/api/auth/status')) {
            const headers = await buildAuthHeaders(init.headers)
            init = { ...init, headers }
        }

        let resp = await nativeFetch(input, init)
        if (resp.status === 401 && isLocalApi && !urlStr.includes('/api/auth/status') && authConfig.authMode === 'cf-d1-auth') {
            const refreshed = await refreshCfSession()
            if (refreshed?.access_token) {
                const retryHeaders = new Headers(init.headers || {})
                retryHeaders.set('Authorization', `Bearer ${refreshed.access_token}`)
                resp = await nativeFetch(input, { ...init, headers: retryHeaders })
            }
        }

        if ((resp.status === 401 || resp.status === 403) && isLocalApi && !urlStr.includes('/api/auth/status')) {
            if (resp.status === 403) {
                const body = await resp.clone().json().catch(() => ({}))
                ensureAuthModal(body.error || '当前账号无权访问此看板。', {
                    forbidden: true,
                    email: body.user?.email || '',
                })
            } else {
                ensureAuthModal(
                    authConfig.authMode === 'cf-d1-auth'
                        ? '会话已过期或未登录，请使用 Google 账号登录。'
                        : '鉴权失败，请输入有效的 ADMIN_TOKEN。'
                )
            }
        }
        return resp
    }

    async function bootstrapAuth() {
        try {
            const initialStatusRes = await nativeFetch('/api/auth/status')
            const initialStatus = await initialStatusRes.json()
            authConfig = { ...authConfig, ...initialStatus }

            let callbackError = null
            if (authConfig.authMode === 'cf-d1-auth' && authConfig.cfAuthUrl) {
                const cbResult = await handleOAuthCallbackIfPresent()
                if (cbResult?.error) callbackError = cbResult.error
            }

            const headers = await buildAuthHeaders({})
            const finalRes = await nativeFetch('/api/auth/status', { headers })
            const finalStatus = await finalRes.json()
            authConfig = { ...authConfig, ...finalStatus }

            if (finalStatus.authenticated && finalStatus.user) {
                renderUserPill(finalStatus.user)
                if (modalEl) modalEl.style.display = 'none'
                return
            }

            if (finalStatus.authRequired && !finalStatus.authenticated) {
                ensureAuthModal(
                    callbackError || finalStatus.error || undefined,
                    {
                        forbidden: Boolean(finalStatus.forbidden),
                        email: finalStatus.user?.email || '',
                    }
                )
            }
        } catch {
            // ignore bootstrap errors
        }
    }

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', () => {
            void bootstrapAuth()
        })
    } else {
        void bootstrapAuth()
    }
})()
