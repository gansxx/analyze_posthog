import { createHash, timingSafeEqual } from 'node:crypto'

function sha256Buffer(value) {
    return createHash('sha256').update(String(value), 'utf8').digest()
}

export function safeTokenEqual(provided, expected) {
    if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) {
        return false
    }
    return timingSafeEqual(sha256Buffer(provided), sha256Buffer(expected))
}

export function extractBearerOrHeaderToken(req, headerNames = []) {
    for (const name of headerNames) {
        const val = req.headers[name.toLowerCase()]
        if (typeof val === 'string' && val.trim()) {
            return val.trim()
        }
    }
    const auth = req.headers.authorization
    if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
        return auth.slice(7).trim()
    }
    return ''
}

export function getClientIp(req) {
    const xff = req.headers['x-forwarded-for']
    if (typeof xff === 'string' && xff.trim()) {
        return xff.split(',')[0].trim()
    }
    return req.socket?.remoteAddress || '127.0.0.1'
}

export function applySecurityHeaders(res, { cfAuthOrigin = '' } = {}) {
    const connectSrc = ["'self'"]
    if (cfAuthOrigin) {
        connectSrc.push(cfAuthOrigin)
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'SAMEORIGIN')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.googleusercontent.com; frame-src 'self' blob: data:; connect-src ${connectSrc.join(' ')}`
    )
}

export function createRateLimiter({ windowMs = 60_000, maxRequests = 120 } = {}) {
    /** @type {Map<string, { count: number, resetAt: number }>} */
    const buckets = new Map()

    // Periodic cleanup of expired buckets
    const timer = setInterval(() => {
        const now = Date.now()
        for (const [key, entry] of buckets.entries()) {
            if (now >= entry.resetAt) buckets.delete(key)
        }
    }, windowMs)
    timer.unref()

    return function checkRateLimit(key) {
        if (!maxRequests || maxRequests <= 0) {
            return { allowed: true, remaining: Infinity, retryAfterSec: 0 }
        }
        const now = Date.now()
        let entry = buckets.get(key)
        if (!entry || now >= entry.resetAt) {
            entry = { count: 0, resetAt: now + windowMs }
            buckets.set(key, entry)
        }
        entry.count += 1
        if (entry.count > maxRequests) {
            const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
            return { allowed: false, remaining: 0, retryAfterSec }
        }
        return {
            allowed: true,
            remaining: Math.max(0, maxRequests - entry.count),
            retryAfterSec: 0,
        }
    }
}

export function isOriginAllowed(req, allowedOrigins = []) {
    if (!allowedOrigins || allowedOrigins.length === 0) return true
    const origin = req.headers.origin
    if (!origin) return true // non-browser clients (curl, server-to-server)
    return allowedOrigins.includes('*') || allowedOrigins.includes(origin)
}
