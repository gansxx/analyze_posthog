const DEFAULT_UPSTREAM_BASE_URL = 'https://posthog-web-analytics-154630058653.us-central1.run.app'
const DEFAULT_UPSTREAM_TIMEOUT_MS = 25000
const SERVICE_NAME = 'posthog-hk-relay'
const SERVICE_REGION = 'cn-hongkong'

const DEFAULT_EXACT_PATHS = new Set([
    '/api/capture',
    '/api/replay/capture',
    '/api/surveys/active',
    '/api/surveys/responses',
    '/mcp',
])

const DEFAULT_PREFIX_PATHS = ['/sdk/', '/mcp/']

const HEALTH_PATHS = new Set(['/health', '/api/health'])

const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD', 'OPTIONS'])

const FORWARDED_REQUEST_HEADERS = [
    'content-type',
    'accept',
    'authorization',
    'x-api-key',
    'x-mcp-api-key',
    'x-project-id',
    'x-posthog-project-id',
    'x-posthog-read-only',
    'x-mcp-read-only',
    'user-agent',
    'accept-language',
]

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
    'connection',
    'keep-alive',
    'transfer-encoding',
    'content-encoding',
    'content-length',
    'host',
])

const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS, HEAD'
const CORS_ALLOW_HEADERS =
    'Content-Type, Authorization, X-API-Key, X-MCP-API-Key, X-Project-Id, X-PostHog-Project-Id, X-PostHog-Read-Only, X-MCP-Read-Only'

function parseEvent(event) {
    if (!event) return {}
    if (Buffer.isBuffer(event)) {
        const text = event.toString('utf8').trim()
        return text ? JSON.parse(text) : {}
    }
    if (typeof event === 'string') {
        const text = event.trim()
        return text ? JSON.parse(text) : {}
    }
    if (typeof event === 'object') {
        return event
    }
    return {}
}

function normalizeHeaders(rawHeaders) {
    const out = {}
    if (!rawHeaders || typeof rawHeaders !== 'object') return out
    for (const [key, value] of Object.entries(rawHeaders)) {
        if (value === undefined || value === null) continue
        out[String(key).toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value)
    }
    return out
}

function normalizeAndValidatePath(rawPath) {
    if (typeof rawPath !== 'string') return { ok: false, error: 'Invalid request path' }
    if (rawPath.includes('\0') || /%00/i.test(rawPath)) {
        return { ok: false, error: 'Invalid request path' }
    }

    const qIdx = rawPath.indexOf('?')
    const pathOnly = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath
    let decoded
    try {
        decoded = decodeURIComponent(pathOnly || '/')
    } catch {
        return { ok: false, error: 'Malformed percent-encoding in path' }
    }

    if (decoded.includes('\0') || decoded.includes('\\')) {
        return { ok: false, error: 'Invalid characters in path' }
    }

    const checkTraversal = (p) => {
        const segments = p.split('/')
        return segments.some((seg) => seg === '..')
    }
    if (checkTraversal(pathOnly) || checkTraversal(decoded)) {
        return { ok: false, error: 'Path traversal is not allowed' }
    }

    const collapsed = `/${pathOnly}`.replace(/\/+/g, '/')
    return { ok: true, path: collapsed }
}

function extractQueryString(reqEvent, rawPath) {
    if (typeof reqEvent.rawQueryString === 'string' && reqEvent.rawQueryString.length > 0) {
        return reqEvent.rawQueryString.replace(/^\?/, '')
    }
    if (typeof rawPath === 'string' && rawPath.includes('?')) {
        return rawPath.slice(rawPath.indexOf('?') + 1)
    }
    if (reqEvent.queryParameters && typeof reqEvent.queryParameters === 'object') {
        const params = new URLSearchParams()
        for (const [k, v] of Object.entries(reqEvent.queryParameters)) {
            if (v === undefined || v === null) continue
            if (Array.isArray(v)) {
                for (const item of v) params.append(k, String(item))
            } else {
                params.append(k, String(v))
            }
        }
        return params.toString()
    }
    return ''
}

function parseAllowedOrigins(rawValue) {
    const raw = String(rawValue ?? '').trim()
    if (!raw || raw === '*') return { allowAll: true, origins: new Set() }
    const list = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    if (list.length === 0 || list.includes('*')) {
        return { allowAll: true, origins: new Set() }
    }
    return { allowAll: false, origins: new Set(list) }
}

function parsePathOverrides(rawValue) {
    const raw = String(rawValue ?? '').trim()
    if (!raw) return null
    const items = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s.startsWith('/') ? s : `/${s}`))
    return items.length > 0 ? items : null
}

function isPathAllowed(pathname, overridePrefixes) {
    if (HEALTH_PATHS.has(pathname)) return true
    if (overridePrefixes) {
        return overridePrefixes.some((entry) => {
            if (entry.endsWith('/')) return pathname.startsWith(entry)
            return pathname === entry || pathname.startsWith(`${entry}/`)
        })
    }
    if (DEFAULT_EXACT_PATHS.has(pathname)) return true
    return DEFAULT_PREFIX_PATHS.some((prefix) => pathname.startsWith(prefix))
}

function buildCorsHeaders(origin, allowedOriginsCfg) {
    const headers = {
        'access-control-allow-methods': CORS_ALLOW_METHODS,
        'access-control-allow-headers': CORS_ALLOW_HEADERS,
        'access-control-max-age': '86400',
        vary: 'Origin',
    }
    if (allowedOriginsCfg.allowAll) {
        headers['access-control-allow-origin'] = '*'
        return { allowed: true, headers }
    }
    if (!origin) {
        return { allowed: true, headers: {} }
    }
    if (allowedOriginsCfg.origins.has(origin)) {
        headers['access-control-allow-origin'] = origin
        return { allowed: true, headers }
    }
    return { allowed: false, headers: {} }
}

function isTextContentType(contentType) {
    const ct = String(contentType || '').toLowerCase()
    if (!ct) return true
    return (
        ct.startsWith('text/') ||
        ct.includes('application/json') ||
        ct.includes('application/javascript') ||
        ct.includes('application/xml') ||
        ct.includes('+json') ||
        ct.includes('+xml')
    )
}

function jsonResponse(statusCode, payload, extraHeaders = {}) {
    return {
        statusCode,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-relay-service': SERVICE_NAME,
            'x-relay-region': SERVICE_REGION,
            ...extraHeaders,
        },
        body: JSON.stringify(payload),
        isBase64Encoded: false,
    }
}

export function createRelayHandler(options = {}) {
    const env = options.env || process.env
    const fetchImpl = options.fetchImpl || globalThis.fetch

    const upstreamBaseUrl = String(env.UPSTREAM_BASE_URL || DEFAULT_UPSTREAM_BASE_URL)
        .trim()
        .replace(/\/+$/, '')
    let upstreamOrigin = upstreamBaseUrl
    try {
        upstreamOrigin = new URL(upstreamBaseUrl).origin
    } catch {
        // Keep trimmed string if malformed; fetch will surface 502.
    }

    const parsedTimeout = Number(env.UPSTREAM_TIMEOUT_MS)
    const upstreamTimeoutMs =
        Number.isFinite(parsedTimeout) && parsedTimeout > 0
            ? parsedTimeout
            : DEFAULT_UPSTREAM_TIMEOUT_MS

    const allowedOriginsCfg = parseAllowedOrigins(env.ALLOWED_ORIGINS)
    const overridePrefixes = parsePathOverrides(env.ALLOWED_PATH_PREFIXES)

    return async function handler(event) {
        let reqEvent
        try {
            reqEvent = parseEvent(event)
        } catch {
            return jsonResponse(400, { ok: false, error: 'Invalid HTTP event payload' })
        }

        const method = String(
            reqEvent.requestContext?.http?.method ||
                reqEvent.httpMethod ||
                reqEvent.method ||
                'GET'
        ).toUpperCase()

        const rawPath =
            reqEvent.rawPath || reqEvent.requestContext?.http?.path || reqEvent.path || '/'
        const pathCheck = normalizeAndValidatePath(rawPath)
        if (!pathCheck.ok) {
            return jsonResponse(400, { ok: false, error: pathCheck.error })
        }
        const pathname = pathCheck.path
        const headers = normalizeHeaders(reqEvent.headers)
        const origin = headers.origin || ''

        const cors = buildCorsHeaders(origin, allowedOriginsCfg)
        if (origin && !cors.allowed) {
            return jsonResponse(403, { ok: false, error: 'Forbidden: Origin not allowed' })
        }
        const corsHeaders = origin || method === 'OPTIONS' ? cors.headers : {}

        if (!ALLOWED_METHODS.has(method)) {
            return jsonResponse(
                405,
                { ok: false, error: `Method not allowed: ${method}` },
                { allow: CORS_ALLOW_METHODS, ...corsHeaders }
            )
        }

        if (!isPathAllowed(pathname, overridePrefixes)) {
            return jsonResponse(
                403,
                { ok: false, error: 'Forbidden: path not allowed by relay' },
                corsHeaders
            )
        }

        if (method === 'OPTIONS') {
            return {
                statusCode: 204,
                headers: {
                    'x-relay-service': SERVICE_NAME,
                    'x-relay-region': SERVICE_REGION,
                    ...corsHeaders,
                },
                body: '',
                isBase64Encoded: false,
            }
        }

        if (HEALTH_PATHS.has(pathname)) {
            if (method === 'HEAD') {
                return {
                    statusCode: 200,
                    headers: {
                        'content-type': 'application/json; charset=utf-8',
                        'cache-control': 'no-store',
                        'x-relay-service': SERVICE_NAME,
                        'x-relay-region': SERVICE_REGION,
                        ...corsHeaders,
                    },
                    body: '',
                    isBase64Encoded: false,
                }
            }
            return jsonResponse(
                200,
                {
                    ok: true,
                    service: SERVICE_NAME,
                    region: SERVICE_REGION,
                    upstream: upstreamOrigin,
                },
                corsHeaders
            )
        }

        const queryString = extractQueryString(reqEvent, rawPath)
        const targetUrl = `${upstreamBaseUrl}${pathname}${queryString ? `?${queryString}` : ''}`

        const forwardHeaders = {}
        for (const name of FORWARDED_REQUEST_HEADERS) {
            if (headers[name]) forwardHeaders[name] = headers[name]
        }

        const forwardedFor = headers['x-forwarded-for'] || reqEvent.requestContext?.http?.sourceIp
        if (forwardedFor) {
            forwardHeaders['x-forwarded-for'] = String(forwardedFor)
        }

        let body
        if (method === 'POST' && reqEvent.body !== undefined && reqEvent.body !== null) {
            if (reqEvent.isBase64Encoded) {
                const decoded = Buffer.from(String(reqEvent.body), 'base64')
                if (decoded.length > 0) body = decoded
            } else if (Buffer.isBuffer(reqEvent.body)) {
                if (reqEvent.body.length > 0) body = reqEvent.body
            } else {
                const strBody =
                    typeof reqEvent.body === 'string' ? reqEvent.body : JSON.stringify(reqEvent.body)
                if (strBody.length > 0) body = strBody
            }
        }

        let upstreamRes
        try {
            upstreamRes = await fetchImpl(targetUrl, {
                method,
                headers: forwardHeaders,
                ...(body !== undefined ? { body } : {}),
                signal: AbortSignal.timeout(upstreamTimeoutMs),
                redirect: 'manual',
            })
        } catch (err) {
            const name = err?.name || ''
            if (name === 'TimeoutError' || name === 'AbortError') {
                return jsonResponse(504, { ok: false, error: 'Upstream timeout' }, corsHeaders)
            }
            return jsonResponse(502, { ok: false, error: 'Upstream request failed' }, corsHeaders)
        }

        const responseHeaders = {}
        if (upstreamRes.headers && typeof upstreamRes.headers.forEach === 'function') {
            upstreamRes.headers.forEach((value, key) => {
                const lower = key.toLowerCase()
                if (
                    HOP_BY_HOP_RESPONSE_HEADERS.has(lower) ||
                    lower.startsWith('access-control-allow-')
                ) {
                    return
                }
                responseHeaders[lower] = value
            })
        }

        Object.assign(responseHeaders, corsHeaders, {
            'x-relay-service': SERVICE_NAME,
            'x-relay-region': SERVICE_REGION,
        })

        if (method === 'HEAD') {
            return {
                statusCode: upstreamRes.status,
                headers: responseHeaders,
                body: '',
                isBase64Encoded: false,
            }
        }

        const rawBuf = Buffer.from(await upstreamRes.arrayBuffer())
        const contentType = responseHeaders['content-type'] || ''
        if (rawBuf.length === 0 || isTextContentType(contentType)) {
            return {
                statusCode: upstreamRes.status,
                headers: responseHeaders,
                body: rawBuf.toString('utf8'),
                isBase64Encoded: false,
            }
        }

        return {
            statusCode: upstreamRes.status,
            headers: responseHeaders,
            body: rawBuf.toString('base64'),
            isBase64Encoded: true,
        }
    }
}

export const handler = createRelayHandler()
