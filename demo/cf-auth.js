import { createHmac, timingSafeEqual } from 'node:crypto'

const SETTINGS_CACHE_TTL_MS = 30_000
const settingsCache = new Map()

function base64UrlDecode(segment) {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/')
    const padLen = (4 - (padded.length % 4)) % 4
    return Buffer.from(padded + '='.repeat(padLen), 'base64')
}

function parseJsonBase64Url(segment) {
    return JSON.parse(base64UrlDecode(segment).toString('utf8'))
}

function constantTimeEqualBuffer(a, b) {
    if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length !== b.length) return false
    return timingSafeEqual(a, b)
}

export function normalizeOrigin(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return ''
    try {
        const parsed = new URL(rawUrl.trim())
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
        return parsed.origin
    } catch {
        return ''
    }
}

export function verifyCfAuthJwtLocal(token, secret, issuer, clockToleranceSec = 5) {
    if (!secret || secret.length < 16) {
        throw new Error('Server CF_AUTH_JWT_SECRET is not properly configured')
    }

    const parts = String(token || '').trim().split('.')
    if (parts.length !== 3) {
        throw new Error('Invalid access token format')
    }
    const [headerB64, payloadB64, sigB64] = parts
    if (!headerB64 || !payloadB64 || !sigB64) {
        throw new Error('Invalid access token structure')
    }

    let header
    let payload
    try {
        header = parseJsonBase64Url(headerB64)
        payload = parseJsonBase64Url(payloadB64)
    } catch {
        throw new Error('Unable to parse access token')
    }

    if (header?.alg !== 'HS256') {
        throw new Error('Unsupported JWT signing algorithm')
    }

    const expectedSig = createHmac('sha256', secret)
        .update(`${headerB64}.${payloadB64}`, 'utf8')
        .digest()
    const providedSig = base64UrlDecode(sigB64)
    if (!constantTimeEqualBuffer(expectedSig, providedSig)) {
        throw new Error('Invalid JWT signature')
    }

    const nowSec = Math.floor(Date.now() / 1000)
    if (typeof payload?.exp !== 'number' || payload.exp + clockToleranceSec < nowSec) {
        throw new Error('Session expired, please sign in again')
    }
    if (issuer && payload.iss !== issuer) {
        throw new Error('JWT issuer mismatch')
    }
    if (typeof payload.sub !== 'string' || !payload.sub) {
        throw new Error('JWT missing sub claim')
    }
    if (typeof payload.session_id !== 'string' || !payload.session_id) {
        throw new Error('JWT missing session_id claim')
    }
    if (typeof payload.email !== 'string' || !payload.email.includes('@')) {
        throw new Error('JWT missing valid email claim')
    }

    return payload
}

export async function verifyCfAuthAccessToken(token, cfg = {}) {
    const trimmed = String(token || '').trim()
    if (!trimmed) {
        throw new Error('Missing access token')
    }

    const cfAuthUrl = String(cfg.cfAuthUrl || '').trim().replace(/\/+$/, '')
    const issuer = String(cfg.jwtIssuer || 'cf-d1-auth').trim()
    const jwtSecret = String(cfg.jwtSecret || '').trim()
    const httpFetch = typeof cfg.fetcher === 'function' ? cfg.fetcher : fetch

    let localPayload = null
    if (jwtSecret.length >= 16) {
        localPayload = verifyCfAuthJwtLocal(trimmed, jwtSecret, issuer)
    }

    if (!cfAuthUrl) {
        throw new Error('Server CF_AUTH_URL is not configured')
    }

    const res = await httpFetch(`${cfAuthUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${trimmed}`,
            Accept: 'application/json',
        },
    })

    const body = await res.json().catch(() => null)
    if (!res.ok || !body?.user?.id || !body.user.email) {
        throw new Error(body?.message || 'CF Auth session is invalid or revoked')
    }

    if (body.user.banned_until && Date.parse(body.user.banned_until) > Date.now()) {
        throw new Error('Account is suspended')
    }

    if (localPayload && localPayload.sub !== body.user.id) {
        throw new Error('Token identity mismatch')
    }

    const meta = body.user.user_metadata || {}
    const name =
        (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
        (typeof meta.name === 'string' && meta.name.trim()) ||
        body.user.email.trim().toLowerCase()
    const avatarUrl =
        typeof meta.avatar_url === 'string' && meta.avatar_url.startsWith('https://')
            ? meta.avatar_url
            : null

    return {
        id: body.user.id,
        email: body.user.email.trim().toLowerCase(),
        name,
        avatarUrl,
        emailVerified: Boolean(body.user.email_confirmed_at),
        authMethod: 'cf-auth',
    }
}

export async function fetchCfAuthSettings(cfg = {}) {
    const cfAuthUrl = String(cfg.cfAuthUrl || '').trim().replace(/\/+$/, '')
    if (!cfAuthUrl) {
        return { googleEnabled: false, emailEnabled: false, googleRedirectUri: '' }
    }

    const now = Date.now()
    const cached = settingsCache.get(cfAuthUrl)
    if (cached && now - cached.ts < SETTINGS_CACHE_TTL_MS && !cfg.fetcher) {
        return cached.value
    }

    const httpFetch = typeof cfg.fetcher === 'function' ? cfg.fetcher : fetch
    try {
        const res = await httpFetch(`${cfAuthUrl}/auth/v1/settings`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
        })
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`)
        }
        const json = await res.json().catch(() => ({}))
        const value = {
            googleEnabled: Boolean(json?.external?.google),
            emailEnabled: json?.external?.email !== false,
            googleRedirectUri:
                typeof json?.google_oauth_redirect_uri === 'string'
                    ? json.google_oauth_redirect_uri
                    : `${cfAuthUrl}/auth/v1/callback`,
        }
        if (!cfg.fetcher) {
            settingsCache.set(cfAuthUrl, { ts: now, value })
        }
        return value
    } catch {
        return {
            googleEnabled: false,
            emailEnabled: true,
            googleRedirectUri: `${cfAuthUrl}/auth/v1/callback`,
        }
    }
}
