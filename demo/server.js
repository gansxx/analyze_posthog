import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    aggregateSessions,
    buildSessionReplayBlock,
    computeDashboardMetrics,
    decompressReplayBlock,
    normalizeSnapshotPayload,
    processWebAnalyticsEvent,
} from '../src/index.js'
import { createGcpCloudManager } from './gcp-cloud.js'
import {
    fetchCfAuthSettings,
    normalizeOrigin,
    verifyCfAuthAccessToken,
} from './cf-auth.js'
import {
    applySecurityHeaders,
    createRateLimiter,
    extractBearerOrHeaderToken,
    getClientIp,
    isOriginAllowed,
    safeTokenEqual,
} from './security.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(__dirname, 'public')
const MAX_RECORDS = 200
const MAX_REPLAY_SESSIONS = 30

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
}

function sendJson(res, statusCode, data) {
    const body = JSON.stringify(data)
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
    })
    res.end(body)
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (chunk) => {
            size += chunk.length
            if (size > 8 * 1024 * 1024) {
                reject(new Error('Payload too large'))
                req.destroy()
                return
            }
            chunks.push(chunk)
        })
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf8')
                resolve(raw ? JSON.parse(raw) : {})
            } catch (err) {
                reject(err)
            }
        })
        req.on('error', reject)
    })
}

export function createDemoServer(options = {}) {
    const adminToken = (options.adminToken ?? process.env.ADMIN_TOKEN ?? '').trim()
    const ingestApiKey = (options.ingestApiKey ?? process.env.INGEST_API_KEY ?? '').trim()
    const cfAuthUrl = (options.cfAuthUrl ?? process.env.CF_AUTH_URL ?? '').trim().replace(/\/+$/, '')
    const cfAuthJwtIssuer = (options.cfAuthJwtIssuer ?? process.env.CF_AUTH_JWT_ISSUER ?? 'cf-d1-auth').trim()
    const cfAuthJwtSecret = (options.cfAuthJwtSecret ?? process.env.CF_AUTH_JWT_SECRET ?? '').trim()
    const allowedAdminEmailsRaw = options.allowedAdminEmails ?? process.env.ALLOWED_ADMIN_EMAILS ?? ''
    const allowedAdminEmails = (
        Array.isArray(allowedAdminEmailsRaw)
            ? allowedAdminEmailsRaw
            : String(allowedAdminEmailsRaw).split(',')
    )
        .map((s) => String(s).trim().toLowerCase())
        .filter(Boolean)
    const cfAuthFetcher = typeof options.cfAuthFetcher === 'function' ? options.cfAuthFetcher : undefined
    const cfAuthOrigin = normalizeOrigin(cfAuthUrl)
    const cfAuthEnabled = Boolean(cfAuthUrl)
    const cfAuthCfg = {
        cfAuthUrl,
        jwtIssuer: cfAuthJwtIssuer,
        jwtSecret: cfAuthJwtSecret,
        fetcher: cfAuthFetcher,
    }
    const rateLimitRpm = Number(options.rateLimitRpm ?? process.env.RATE_LIMIT_RPM ?? 120)
    const allowedOriginsRaw = options.allowedOrigins ?? process.env.ALLOWED_ORIGINS ?? ''
    const allowedOrigins = Array.isArray(allowedOriginsRaw)
        ? allowedOriginsRaw
        : String(allowedOriginsRaw)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)

    const checkRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: rateLimitRpm })

    async function resolveAdminAuth(req) {
        if (!adminToken && !cfAuthEnabled) {
            return { ok: true, user: null }
        }

        const headerAdminToken = req.headers['x-admin-token']
        if (adminToken && typeof headerAdminToken === 'string' && safeTokenEqual(headerAdminToken.trim(), adminToken)) {
            return {
                ok: true,
                user: {
                    id: 'admin-token',
                    email: 'admin-token',
                    name: 'Admin Token',
                    avatarUrl: null,
                    authMethod: 'admin-token',
                },
            }
        }

        const authHeader = req.headers.authorization
        const bearer =
            typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
                ? authHeader.slice(7).trim()
                : ''

        if (adminToken && bearer && safeTokenEqual(bearer, adminToken)) {
            return {
                ok: true,
                user: {
                    id: 'admin-token',
                    email: 'admin-token',
                    name: 'Admin Token',
                    avatarUrl: null,
                    authMethod: 'admin-token',
                },
            }
        }

        if (cfAuthEnabled && bearer) {
            try {
                const user = await verifyCfAuthAccessToken(bearer, cfAuthCfg)
                if (allowedAdminEmails.length > 0 && !allowedAdminEmails.includes(user.email)) {
                    return {
                        ok: false,
                        status: 403,
                        forbidden: true,
                        user,
                        error: `该账号（${user.email}）不在 PostHog Dashboard 允许访问名单中。`,
                    }
                }
                return { ok: true, user }
            } catch (err) {
                return {
                    ok: false,
                    status: 401,
                    error: err instanceof Error ? err.message : 'CF Auth token verification failed',
                }
            }
        }

        return {
            ok: false,
            status: 401,
            error: cfAuthEnabled
                ? 'Unauthorized: please sign in with Google (CF Auth).'
                : 'Unauthorized: missing or invalid X-Admin-Token / Bearer token',
        }
    }

    async function requireAdminAuth(req, res) {
        const auth = await resolveAdminAuth(req)
        if (auth.ok) return true
        sendJson(res, auth.status || 401, {
            ok: false,
            forbidden: Boolean(auth.forbidden),
            user: auth.user || null,
            error: auth.error || 'Unauthorized',
        })
        return false
    }

    async function requireIngestAuth(req, res, body) {
        if (!ingestApiKey) return true
        const headerKey = extractBearerOrHeaderToken(req, ['x-api-key'])
        const bodyKey = typeof body?.api_key === 'string' ? body.api_key.trim() : ''
        if (safeTokenEqual(headerKey, ingestApiKey) || safeTokenEqual(bodyKey, ingestApiKey)) {
            return true
        }
        // Allow authenticated admin UI sessions to test capture in the sandbox
        if (adminToken || cfAuthEnabled) {
            const adminAuth = await resolveAdminAuth(req)
            if (adminAuth.ok) return true
        }
        sendJson(res, 401, {
            ok: false,
            error: 'Unauthorized: missing or invalid X-API-Key / api_key',
        })
        return false
    }

    // Purely in-memory state for the visual sandbox (zero database)
    /** @type {Array<{ id: string, receivedAt: string, rawEvent: Record<string, any>, result: Record<string, any> }>} */
    let records = []
    /** @type {Array<Record<string, any>>} */
    let heatmapEvents = []
    /** @type {Map<string, Array<Record<string, any>>>} */
    const replayRawBySession = new Map()
    /** @type {Map<string, ReturnType<typeof buildSessionReplayBlock>>} */
    const replayBlocksBySession = new Map()
    const cloudManager = createGcpCloudManager()

    let autoFlushTimer = null
    function refreshAutoFlushTimer() {
        if (autoFlushTimer) {
            clearInterval(autoFlushTimer)
            autoFlushTimer = null
        }
        const cfg = cloudManager.getConfig()
        if (cfg.enabled && cfg.autoFlush && cfg.gcsBucket) {
            autoFlushTimer = setInterval(() => {
                cloudManager.flush(replayBlocksBySession).catch((err) => {
                    console.error('[gcp-cloud] autoFlush error:', err.message)
                })
            }, cfg.flushIntervalMs)
            autoFlushTimer.unref()
        }
    }
    refreshAutoFlushTimer()

    function listReplayMetadata() {
        return Array.from(replayBlocksBySession.values())
            .map((b) => b.metadata)
            .sort((a, b) => String(b.end_time || '').localeCompare(String(a.end_time || '')))
    }

    function getProcessedEvents() {
        return records
            .filter((r) => r.result.status === 'ok' && r.result.event)
            .map((r) => r.result.event)
    }

    function getSessions() {
        const processedEvents = getProcessedEvents()
        const sessions = aggregateSessions(processedEvents)
        return sessions.map((session) => {
            const replayBlock = replayBlocksBySession.get(session.session_id)
            if (replayBlock) {
                return {
                    ...session,
                    $has_replay_events: true,
                    replay_event_count: replayBlock.metadata.event_count,
                    replay_active_ms: replayBlock.metadata.active_milliseconds,
                }
            }
            return session
        })
    }

    function ingestRawEvents(rawEvents, { now = new Date(), clientIp = '127.0.0.1', anonymizeIps = false } = {}) {
        const batchResults = []
        for (const item of rawEvents) {
            const rawEvent = {
                ...item,
                ip: item.ip ?? clientIp,
            }
            const result = processWebAnalyticsEvent(rawEvent, {
                teamId: 1,
                projectId: 1,
                anonymizeIps,
                now,
            })

            const record = {
                id: result.event?.uuid || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                receivedAt: now.toISOString(),
                rawEvent,
                result,
            }
            records.push(record)
            if (records.length > MAX_RECORDS) {
                records = records.slice(-MAX_RECORDS)
            }

            if (result.heatmapEvents?.length) {
                heatmapEvents.push(...result.heatmapEvents)
                if (heatmapEvents.length > MAX_RECORDS * 4) {
                    heatmapEvents = heatmapEvents.slice(-MAX_RECORDS * 4)
                }
            }

            batchResults.push(record)
        }

        const okEvents = batchResults
            .filter((r) => r.result.status === 'ok' && r.result.event)
            .map((r) => r.result.event)
        if (okEvents.length > 0) {
            cloudManager.enqueueEvents(okEvents)
            const status = cloudManager.getStatus()
            if (
                status.config.enabled &&
                status.config.autoFlush &&
                status.runtime.pendingEventCount >= status.config.flushBatchSize
            ) {
                cloudManager.flush(replayBlocksBySession).catch((err) => {
                    console.error('[gcp-cloud] batch flush error:', err.message)
                })
            }
        }
        return batchResults
    }

    function ingestReplaySnapshots(rawSnapshots) {
        const touchedSessions = new Set()
        for (const item of rawSnapshots) {
            const normalized = normalizeSnapshotPayload(item)
            if (!normalized.sessionId || normalized.events.length === 0) {
                continue
            }
            if (!replayRawBySession.has(normalized.sessionId)) {
                if (replayRawBySession.size >= MAX_REPLAY_SESSIONS) {
                    const oldestKey = replayRawBySession.keys().next().value
                    replayRawBySession.delete(oldestKey)
                    replayBlocksBySession.delete(oldestKey)
                }
                replayRawBySession.set(normalized.sessionId, [])
            }
            replayRawBySession.get(normalized.sessionId).push(item)
            touchedSessions.add(normalized.sessionId)
        }

        for (const sid of touchedSessions) {
            const block = buildSessionReplayBlock(sid, replayRawBySession.get(sid), {
                teamId: 1,
                compress: true,
            })
            replayBlocksBySession.set(sid, block)
            cloudManager.markReplayDirty(sid)
        }
    }

    const server = createServer(async (req, res) => {
        applySecurityHeaders(res, { cfAuthOrigin })
        try {
            const url = new URL(req.url || '/', 'http://127.0.0.1')
            const pathname = url.pathname
            const clientIp = getClientIp(req)

            if (pathname.startsWith('/api/')) {
                if (req.method === 'POST' && !isOriginAllowed(req, allowedOrigins)) {
                    sendJson(res, 403, { ok: false, error: 'Forbidden: Origin not allowed' })
                    return
                }
                const rl = checkRateLimit(clientIp)
                if (!rl.allowed) {
                    res.setHeader('Retry-After', String(rl.retryAfterSec))
                    sendJson(res, 429, {
                        ok: false,
                        error: `Too Many Requests (limit ${rateLimitRpm}/min)`,
                    })
                    return
                }
            }

            if (req.method === 'GET' && pathname === '/api/auth/status') {
                const [auth, settings] = await Promise.all([
                    resolveAdminAuth(req),
                    cfAuthEnabled ? fetchCfAuthSettings(cfAuthCfg) : Promise.resolve(null),
                ])
                sendJson(res, 200, {
                    ok: true,
                    authRequired: Boolean(adminToken || cfAuthEnabled),
                    authMode: cfAuthEnabled ? 'cf-d1-auth' : 'admin-token',
                    cfAuthUrl: cfAuthEnabled ? cfAuthUrl : null,
                    googleEnabled: settings ? settings.googleEnabled : false,
                    googleRedirectUri: settings ? settings.googleRedirectUri : '',
                    ingestKeyRequired: Boolean(ingestApiKey),
                    authenticated: auth.ok,
                    forbidden: Boolean(auth.forbidden),
                    user: auth.user || null,
                    error: auth.ok ? null : auth.error || null,
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/capture') {
                const body = await readJsonBody(req)
                if (!(await requireIngestAuth(req, res, body))) return
                const now = new Date()

                const rawBatch = Array.isArray(body.batch) ? body.batch : [body]
                const batchSentAt = body.sent_at ?? null
                const anonymizeIps = Boolean(body.anonymize_ips)

                const batchResults = ingestRawEvents(
                    rawBatch.map((item) => ({
                        ...item,
                        sent_at: item.sent_at ?? batchSentAt ?? undefined,
                    })),
                    { now, clientIp, anonymizeIps }
                )

                sendJson(res, 200, {
                    ok: true,
                    captured: batchResults,
                    records,
                    heatmapEvents,
                    sessions: getSessions(),
                    recordings: listReplayMetadata(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/replay/capture') {
                const body = await readJsonBody(req)
                if (!(await requireIngestAuth(req, res, body))) return
                const rawBatch = Array.isArray(body.batch) ? body.batch : [body]
                ingestReplaySnapshots(rawBatch)

                sendJson(res, 200, {
                    ok: true,
                    recordings: listReplayMetadata(),
                    sessions: getSessions(),
                })
                return
            }

            if (pathname.startsWith('/api/') && !(await requireAdminAuth(req, res))) {
                return
            }

            if (req.method === 'GET' && pathname === '/api/dashboard') {
                const channelFilter = url.searchParams.get('channel')
                const metrics = computeDashboardMetrics(
                    {
                        events: getProcessedEvents(),
                        sessions: getSessions(),
                        heatmapEvents,
                        recordings: listReplayMetadata(),
                    },
                    { channelFilter }
                )
                sendJson(res, 200, {
                    ok: true,
                    metrics,
                    generatedAt: new Date().toISOString(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/demo/seed') {
                const nowMs = Date.now()
                const seedProfiles = [
                    {
                        sid: '0193a100-0001-7000-8000-000000000001',
                        uid: 'seed_user_1',
                        url: 'https://demo.cloudnote.app/?utm_source=google&utm_medium=cpc&gclid=gc_seed_1',
                        ref: 'https://www.google.com/',
                        browser: 'Chrome',
                        os: 'macOS',
                        device: 'Desktop',
                        offsetMin: 26,
                        steps: ['/', '/pricing', '/signup'],
                        converted: true,
                        vitals: { lcp: 1120, fcp: 510, inp: 48, cls: 0.03 },
                    },
                    {
                        sid: '0193a100-0002-7000-8000-000000000002',
                        uid: 'seed_user_2',
                        url: 'https://demo.cloudnote.app/?utm_source=chatgpt.com',
                        ref: 'https://chat.openai.com/',
                        browser: 'Chrome',
                        os: 'Windows',
                        device: 'Desktop',
                        offsetMin: 22,
                        steps: ['/', '/docs', '/pricing', '/signup'],
                        converted: true,
                        vitals: { lcp: 980, fcp: 440, inp: 39, cls: 0.02 },
                    },
                    {
                        sid: '0193a100-0003-7000-8000-000000000003',
                        uid: 'seed_user_3',
                        url: 'https://demo.cloudnote.app/',
                        ref: 'https://claude.ai/',
                        browser: 'Safari',
                        os: 'macOS',
                        device: 'Desktop',
                        offsetMin: 18,
                        steps: ['/', '/pricing'],
                        converted: false,
                        rageclick: true,
                    },
                    {
                        sid: '0193a100-0004-7000-8000-000000000004',
                        uid: 'seed_user_4',
                        url: 'https://demo.cloudnote.app/',
                        ref: '$direct',
                        browser: 'Microsoft Edge',
                        os: 'Windows',
                        device: 'Desktop',
                        offsetMin: 15,
                        steps: ['/'],
                        bounce: true,
                    },
                    {
                        sid: '0193a100-0005-7000-8000-000000000005',
                        uid: 'seed_user_5',
                        url: 'https://demo.cloudnote.app/?utm_source=weekly_digest&utm_medium=email',
                        ref: '$direct',
                        browser: 'Safari',
                        os: 'iOS',
                        device: 'Mobile',
                        offsetMin: 12,
                        steps: ['/', '/signup'],
                        converted: true,
                    },
                    {
                        sid: '0193a100-0006-7000-8000-000000000006',
                        uid: 'seed_user_6',
                        url: 'https://demo.cloudnote.app/?fbclid=fb_seed_99',
                        ref: 'https://m.facebook.com/',
                        browser: 'Chrome',
                        os: 'Android',
                        device: 'Mobile',
                        offsetMin: 9,
                        steps: ['/'],
                        bounce: true,
                    },
                    {
                        sid: '0193a100-0007-7000-8000-000000000007',
                        uid: 'seed_user_7',
                        url: 'https://demo.cloudnote.app/',
                        ref: 'https://www.google.com/search?q=cloudnote',
                        browser: 'Firefox',
                        os: 'Linux',
                        device: 'Desktop',
                        offsetMin: 6,
                        steps: ['/', '/docs'],
                        vitals: { lcp: 2740, fcp: 1220, inp: 145, cls: 0.09 },
                    },
                    {
                        sid: '0193a100-0008-7000-8000-000000000008',
                        uid: 'seed_user_8',
                        url: 'https://demo.cloudnote.app/',
                        ref: 'https://news.ycombinator.com/',
                        browser: 'Chrome',
                        os: 'macOS',
                        device: 'Desktop',
                        offsetMin: 3,
                        steps: ['/', '/pricing', '/signup'],
                        converted: true,
                    },
                ]

                const rawSeedEvents = []
                for (const p of seedProfiles) {
                    const baseTs = nowMs - p.offsetMin * 60 * 1000
                    p.steps.forEach((route, idx) => {
                        const ts = new Date(baseTs + idx * 14 * 1000).toISOString()
                        const pageUrl = idx === 0 ? p.url : `https://demo.cloudnote.app${route}`
                        rawSeedEvents.push({
                            event: '$pageview',
                            distinct_id: p.uid,
                            timestamp: ts,
                            properties: {
                                $current_url: pageUrl,
                                $referrer: p.ref === '$direct' ? '' : p.ref,
                                $referring_domain: p.ref === '$direct' ? '$direct' : new URL(p.ref).hostname,
                                $session_id: p.sid,
                                $browser: p.browser,
                                $os: p.os,
                                $device_type: p.device,
                                $viewport_width: p.device === 'Mobile' ? 390 : 1280,
                                $viewport_height: p.device === 'Mobile' ? 844 : 800,
                                ...(idx === 0
                                    ? {
                                          $heatmap_data: {
                                              [pageUrl]: [
                                                  { x: 240, y: 180, target_fixed: false, type: 'click' },
                                              ],
                                          },
                                      }
                                    : {}),
                            },
                        })
                        if (!p.bounce) {
                            rawSeedEvents.push({
                                event: '$autocapture',
                                distinct_id: p.uid,
                                timestamp: new Date(baseTs + idx * 14 * 1000 + 4000).toISOString(),
                                properties: {
                                    $current_url: pageUrl,
                                    $session_id: p.sid,
                                    $browser: p.browser,
                                    $os: p.os,
                                    $device_type: p.device,
                                    $elements: [
                                        {
                                            tag_name: 'button',
                                            $el_text: route === '/' ? '免费开始使用' : '继续',
                                            attr__class: 'btn btn-primary',
                                            nth_child: 1,
                                            nth_of_type: 1,
                                        },
                                    ],
                                },
                            })
                        }
                    })

                    if (p.rageclick) {
                        rawSeedEvents.push({
                            event: '$rageclick',
                            distinct_id: p.uid,
                            timestamp: new Date(baseTs + 22000).toISOString(),
                            properties: {
                                $current_url: 'https://demo.cloudnote.app/pricing',
                                $session_id: p.sid,
                                $browser: p.browser,
                                $os: p.os,
                                $device_type: p.device,
                                $elements: [
                                    { tag_name: 'button', $el_text: '升级 Pro 方案', nth_child: 1, nth_of_type: 1 },
                                ],
                            },
                        })
                    }

                    if (p.vitals) {
                        rawSeedEvents.push({
                            event: '$web_vitals',
                            distinct_id: p.uid,
                            timestamp: new Date(baseTs + 5000).toISOString(),
                            properties: {
                                $current_url: 'https://demo.cloudnote.app/',
                                $session_id: p.sid,
                                $web_vitals_LCP_value: p.vitals.lcp,
                                $web_vitals_FCP_value: p.vitals.fcp,
                                $web_vitals_INP_value: p.vitals.inp,
                                $web_vitals_CLS_value: p.vitals.cls,
                            },
                        })
                    }

                    if (p.converted) {
                        rawSeedEvents.push({
                            event: 'signup_completed',
                            distinct_id: p.uid,
                            timestamp: new Date(baseTs + p.steps.length * 14 * 1000 + 2000).toISOString(),
                            properties: {
                                $current_url: 'https://demo.cloudnote.app/signup',
                                $session_id: p.sid,
                                $browser: p.browser,
                                $os: p.os,
                                $device_type: p.device,
                                plan: 'pro',
                            },
                        })
                    }
                }

                ingestRawEvents(rawSeedEvents, { now: new Date(nowMs), clientIp: '198.51.100.24' })

                // Also seed 3 multi-channel Session Replay recordings through the real Brotli pipeline
                const replaySeedBase1 = nowMs - 26 * 60 * 1000
                const replaySeedBase2 = nowMs - 22 * 60 * 1000
                const replaySeedBase3 = nowMs - 18 * 60 * 1000
                ingestReplaySnapshots([
                    {
                        event: '$snapshot',
                        distinct_id: 'seed_user_1',
                        properties: {
                            $session_id: '0193a100-0001-7000-8000-000000000001',
                            $window_id: 'win_seed_1',
                            $snapshot_data: [
                                {
                                    type: 4,
                                    timestamp: replaySeedBase1,
                                    data: { href: 'https://demo.cloudnote.app/?utm_source=google&utm_medium=cpc&gclid=gc_seed_1', width: 480, height: 520 },
                                },
                                {
                                    type: 2,
                                    timestamp: replaySeedBase1 + 100,
                                    data: {
                                        html: '<div class="sandbox-view"><h3 class="hero-title">随时随地记录灵感的轻量化云笔记</h3><p class="hero-desc">来自 Google Ads 搜索广告着陆页</p><div class="hero-actions"><button class="btn btn-primary">免费开始使用</button><button class="btn btn-secondary">查看定价方案</button></div></div>',
                                        scrollTop: 0,
                                    },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase1 + 900,
                                    data: { source: 1, positions: [{ x: 110, y: 145, id: 1, timeOffset: 0 }] },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase1 + 1400,
                                    data: { source: 2, type: 2, id: 1, x: 110, y: 145 },
                                },
                                {
                                    type: 5,
                                    timestamp: replaySeedBase1 + 1600,
                                    data: { tag: '$pageview', payload: { href: 'https://demo.cloudnote.app/signup' } },
                                },
                                {
                                    type: 2,
                                    timestamp: replaySeedBase1 + 1700,
                                    data: {
                                        html: '<div class="sandbox-view"><h3 class="hero-title">创建 CloudNote 账号</h3><form class="signup-form"><label>工作邮箱<input id="signup-email" type="email" value="" /></label><button class="btn btn-primary">提交注册</button></form></div>',
                                        scrollTop: 0,
                                        inputValues: { 'signup-email': '' },
                                    },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase1 + 3200,
                                    data: { source: 5, inputKey: 'signup-email', text: 'buyer@acme.io' },
                                },
                                {
                                    type: 6,
                                    timestamp: replaySeedBase1 + 3600,
                                    data: {
                                        plugin: 'rrweb/console@1',
                                        payload: { level: 'warn', payload: ['Slow third-party pixel load: 420ms'] },
                                    },
                                },
                                {
                                    type: 6,
                                    timestamp: replaySeedBase1 + 4100,
                                    data: {
                                        plugin: 'rrweb/console@1',
                                        payload: { level: 'info', payload: ['Paid Search signup completed (gclid=gc_seed_1)'] },
                                    },
                                },
                            ],
                        },
                    },
                    {
                        event: '$snapshot',
                        distinct_id: 'seed_user_2',
                        properties: {
                            $session_id: '0193a100-0002-7000-8000-000000000002',
                            $window_id: 'win_seed_2',
                            $snapshot_data: [
                                {
                                    type: 4,
                                    timestamp: replaySeedBase2,
                                    data: { href: 'https://demo.cloudnote.app/?utm_source=chatgpt.com', width: 480, height: 520 },
                                },
                                {
                                    type: 2,
                                    timestamp: replaySeedBase2 + 100,
                                    data: {
                                        html: '<div class="sandbox-view"><h3 class="hero-title">CloudNote AI 推荐着陆页</h3><p class="hero-desc">来源：chat.openai.com</p><button class="btn btn-primary">免费开始使用</button></div>',
                                        scrollTop: 0,
                                    },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase2 + 1100,
                                    data: { source: 1, positions: [{ x: 140, y: 120, id: 1, timeOffset: 0 }] },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase2 + 1800,
                                    data: { source: 2, type: 2, id: 1, x: 140, y: 120 },
                                },
                                {
                                    type: 2,
                                    timestamp: replaySeedBase2 + 2100,
                                    data: {
                                        html: '<div class="sandbox-view"><h3 class="hero-title">创建 CloudNote 账号</h3><form class="signup-form"><label>工作邮箱<input id="signup-email" type="email" value="" /></label><button class="btn btn-primary">提交注册</button></form></div>',
                                        scrollTop: 0,
                                        inputValues: { 'signup-email': '' },
                                    },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase2 + 4200,
                                    data: { source: 5, inputKey: 'signup-email', text: 'seed_user_2@cloudnote.app' },
                                },
                                {
                                    type: 6,
                                    timestamp: replaySeedBase2 + 4600,
                                    data: {
                                        plugin: 'rrweb/console@1',
                                        payload: { level: 'info', payload: ['Seeded AI visitor signup completed'] },
                                    },
                                },
                            ],
                        },
                    },
                    {
                        event: '$snapshot',
                        distinct_id: 'seed_user_3',
                        properties: {
                            $session_id: '0193a100-0003-7000-8000-000000000003',
                            $window_id: 'win_seed_3',
                            $snapshot_data: [
                                {
                                    type: 4,
                                    timestamp: replaySeedBase3,
                                    data: { href: 'https://demo.cloudnote.app/', width: 480, height: 520 },
                                },
                                {
                                    type: 2,
                                    timestamp: replaySeedBase3 + 100,
                                    data: {
                                        html: '<div class="sandbox-view"><h3 class="hero-title">CloudNote 定价方案 (Claude AI 访客)</h3><div class="pricing-grid"><div class="pricing-card"><h4>Pro 专业版</h4><div class="pricing-price">¥99 / 月</div><button class="btn btn-primary">升级 Pro 方案</button></div></div></div>',
                                        scrollTop: 0,
                                    },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase3 + 1000,
                                    data: { source: 2, type: 2, id: 1, x: 165, y: 150 },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase3 + 1300,
                                    data: { source: 2, type: 2, id: 1, x: 166, y: 151 },
                                },
                                {
                                    type: 3,
                                    timestamp: replaySeedBase3 + 1600,
                                    data: { source: 2, type: 2, id: 1, x: 165, y: 149 },
                                },
                                {
                                    type: 6,
                                    timestamp: replaySeedBase3 + 1900,
                                    data: {
                                        plugin: 'rrweb/console@1',
                                        payload: { level: 'error', payload: ['Payment gateway timeout on /api/checkout (504)'] },
                                    },
                                },
                            ],
                        },
                    },
                ])

                const metrics = computeDashboardMetrics({
                    events: getProcessedEvents(),
                    sessions: getSessions(),
                    heatmapEvents,
                    recordings: listReplayMetadata(),
                })

                sendJson(res, 200, {
                    ok: true,
                    seededSessions: seedProfiles.length,
                    metrics,
                })
                return
            }

            if (req.method === 'GET' && pathname === '/api/replay/recordings') {
                sendJson(res, 200, {
                    ok: true,
                    recordings: listReplayMetadata(),
                })
                return
            }

            if (req.method === 'GET' && pathname.startsWith('/api/replay/recordings/')) {
                const sessionId = decodeURIComponent(pathname.slice('/api/replay/recordings/'.length))
                const block = replayBlocksBySession.get(sessionId)
                if (!block) {
                    sendJson(res, 404, { ok: false, error: 'Recording not found' })
                    return
                }
                const decompressedPairs = decompressReplayBlock(block.blockBuffer)
                sendJson(res, 200, {
                    ok: true,
                    metadata: block.metadata,
                    events: decompressedPairs,
                    consoleLogs: block.consoleLogs,
                    jsonlSample: block.jsonlPreview,
                })
                return
            }

            if (req.method === 'GET' && pathname === '/api/cloud/status') {
                sendJson(res, 200, {
                    ok: true,
                    ...cloudManager.getStatus(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/cloud/config') {
                const body = await readJsonBody(req)
                const updated = cloudManager.updateConfig(body)
                refreshAutoFlushTimer()
                sendJson(res, 200, {
                    ok: true,
                    config: updated,
                    ...cloudManager.getStatus(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/cloud/flush') {
                const flushResult = await cloudManager.flush(replayBlocksBySession)
                sendJson(res, 200, {
                    ok: true,
                    flushResult,
                    ...cloudManager.getStatus(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/cloud/bq-load') {
                const body = await readJsonBody(req)
                const loadResult = await cloudManager.triggerPendingBigQueryLoad({
                    wait: body.wait !== false,
                })
                sendJson(res, 200, {
                    ok: true,
                    loadResult,
                    ...cloudManager.getStatus(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/cloud/test') {
                const testResult = await cloudManager.runLightweightCloudTest()
                sendJson(res, testResult.ok ? 200 : 500, {
                    ...testResult,
                    ...cloudManager.getStatus(),
                })
                return
            }

            if (req.method === 'GET' && pathname === '/api/state') {
                sendJson(res, 200, {
                    records,
                    heatmapEvents,
                    sessions: getSessions(),
                    recordings: listReplayMetadata(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/reset') {
                records = []
                heatmapEvents = []
                replayRawBySession.clear()
                replayBlocksBySession.clear()
                sendJson(res, 200, {
                    ok: true,
                    records: [],
                    heatmapEvents: [],
                    sessions: [],
                    recordings: [],
                })
                return
            }

            if (req.method === 'GET') {
                const safePath =
                    pathname === '/'
                        ? '/index.html'
                        : pathname === '/dashboard' || pathname === '/dashboard/'
                          ? '/dashboard.html'
                          : pathname
                const resolved = normalize(join(PUBLIC_DIR, safePath))
                if (!resolved.startsWith(PUBLIC_DIR)) {
                    res.writeHead(403)
                    res.end('Forbidden')
                    return
                }
                const ext = extname(resolved)
                const content = await readFile(resolved)
                res.writeHead(200, {
                    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                    'Cache-Control': 'no-store',
                })
                res.end(content)
                return
            }

            res.writeHead(404)
            res.end('Not Found')
        } catch (err) {
            sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
    })

    server.cloudManager = cloudManager
    server.on('close', () => {
        if (autoFlushTimer) {
            clearInterval(autoFlushTimer)
            autoFlushTimer = null
        }
    })
    return server
}

const isMain = process.argv[1] && normalize(process.argv[1]) === normalize(fileURLToPath(import.meta.url))
if (isMain) {
    const port = Number(process.env.PORT || 3000)
    const host = process.env.HOST || '0.0.0.0'
    const server = createDemoServer()
    server.listen(port, host, () => {
        console.log(`PostHog Stateless Web Analytics Demo running at http://${host}:${port}`)
    })

    const shutdown = async (signal) => {
        console.log(`Received ${signal}, flushing pending events to GCS...`)
        try {
            await server.cloudManager.flush()
        } catch (err) {
            console.error('Flush during shutdown failed:', err.message)
        }
        server.close(() => process.exit(0))
        setTimeout(() => process.exit(0), 3000).unref()
    }
    process.on('SIGTERM', () => shutdown('SIGTERM'))
    process.on('SIGINT', () => shutdown('SIGINT'))
}
