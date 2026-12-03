;(function () {
    const STORAGE_KEY = 'ph_admin_token'
    const nativeFetch = window.fetch.bind(window)

    function getToken() {
        return sessionStorage.getItem(STORAGE_KEY) || ''
    }

    function setToken(token) {
        if (token) {
            sessionStorage.setItem(STORAGE_KEY, token.trim())
        } else {
            sessionStorage.removeItem(STORAGE_KEY)
        }
    }

    let modalEl = null
    function ensureAuthModal(message) {
        if (modalEl) {
            const msgEl = modalEl.querySelector('#ph-auth-msg')
            if (msgEl && message) msgEl.textContent = message
            modalEl.style.display = 'flex'
            return
        }
        modalEl = document.createElement('div')
        modalEl.id = 'ph-auth-modal'
        modalEl.style.cssText =
            'position:fixed;inset:0;background:rgba(2,6,23,0.82);backdrop-filter:blur(4px);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;'
        modalEl.innerHTML = `
            <div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:20px;max-width:420px;width:100%;color:#e2e8f0;font-family:system-ui,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,0.5);">
                <h3 style="margin:0 0 8px;font-size:16px;">🔒 需要访问鉴权 (Admin Token)</h3>
                <p id="ph-auth-msg" style="margin:0 0 12px;font-size:12px;color:#94a3b8;">当前服务已启用安全鉴权，请输入部署时配置的 ADMIN_TOKEN 以解锁控制台与云端测试。</p>
                <form id="ph-auth-form" style="display:flex;gap:8px;">
                    <input id="ph-auth-input" type="password" placeholder="输入 X-Admin-Token" required
                        style="flex:1;background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:8px 10px;font-size:13px;" />
                    <button type="submit" style="background:#38bdf8;color:#0f172a;border:none;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer;">解锁</button>
                </form>
            </div>
        `
        document.body.appendChild(modalEl)
        modalEl.querySelector('#ph-auth-form').addEventListener('submit', async (e) => {
            e.preventDefault()
            const val = modalEl.querySelector('#ph-auth-input').value.trim()
            if (!val) return
            setToken(val)
            const res = await nativeFetch('/api/auth/status', {
                headers: { 'X-Admin-Token': val },
            })
            const data = await res.json().catch(() => ({}))
            if (data.authenticated) {
                modalEl.style.display = 'none'
                window.location.reload()
            } else {
                setToken('')
                modalEl.querySelector('#ph-auth-msg').textContent = '❌ Token 无效，请重新输入。'
            }
        })
    }

    window.fetch = async function (input, init = {}) {
        const urlStr = typeof input === 'string' ? input : input?.url || ''
        if (urlStr.startsWith('/api/') || urlStr.includes('/api/')) {
            const token = getToken()
            if (token) {
                const headers = new Headers(init.headers || {})
                if (!headers.has('X-Admin-Token')) {
                    headers.set('X-Admin-Token', token)
                }
                init = { ...init, headers }
            }
        }
        const resp = await nativeFetch(input, init)
        if (resp.status === 401 && !urlStr.includes('/api/auth/status')) {
            ensureAuthModal('鉴权失败或会话已过期，请输入有效的 ADMIN_TOKEN。')
        }
        return resp
    }

    window.addEventListener('DOMContentLoaded', async () => {
        try {
            const token = getToken()
            const headers = token ? { 'X-Admin-Token': token } : {}
            const res = await nativeFetch('/api/auth/status', { headers })
            const data = await res.json()
            if (data.authRequired && !data.authenticated) {
                ensureAuthModal()
            }
        } catch {
            // ignore
        }
    })
})()
