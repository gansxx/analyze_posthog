import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    DEMAND_STATUSES,
    aggregateSessions,
    buildSessionReplayBlock,
    computeDashboardMetrics,
    createProjectStore,
    createSurveyStore,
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
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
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
    const ingestApiKey = (options.ingestApiKey ?? process.env.INGEST_API_KEY ?? '').trim()
    const mcpApiKey = (options.mcpApiKey ?? process.env.MCP_API_KEY ?? '').trim()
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
        if (!cfAuthEnabled) {
            return { ok: true, user: null }
        }

        const authHeader = req.headers.authorization
        const bearer =
            typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
                ? authHeader.slice(7).trim()
                : ''

        if (bearer) {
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
            error: 'Unauthorized: please sign in with Google or Email & Password (CF Auth).',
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
        if (cfAuthEnabled) {
            const adminAuth = await resolveAdminAuth(req)
            if (adminAuth.ok) return true
        }
        sendJson(res, 401, {
            ok: false,
            error: 'Unauthorized: missing or invalid X-API-Key / api_key',
        })
        return false
    }

    async function requireMcpOrAdminAuth(req, res) {
        if (!cfAuthEnabled && !ingestApiKey && !mcpApiKey) {
            return true
        }
        const providedKey = extractBearerOrHeaderToken(req, ['x-api-key', 'x-mcp-api-key'])
        if (
            (mcpApiKey && safeTokenEqual(providedKey, mcpApiKey)) ||
            (ingestApiKey && safeTokenEqual(providedKey, ingestApiKey))
        ) {
            return true
        }
        if (cfAuthEnabled) {
            const adminAuth = await resolveAdminAuth(req)
            if (adminAuth.ok) return true
            sendJson(res, adminAuth.status || 401, {
                ok: false,
                forbidden: Boolean(adminAuth.forbidden),
                user: adminAuth.user || null,
                error: adminAuth.error || 'Unauthorized',
            })
            return false
        }
        sendJson(res, 401, {
            ok: false,
            error: 'Unauthorized: missing or invalid X-API-Key for MCP/Survey API',
        })
        return false
    }

    const surveyStore = createSurveyStore(options.initialSurveyState || null)
    let surveyStateLoadedFromGcs = Boolean(options.initialSurveyState)
    let surveyPersistPromise = null
    const SURVEY_STATE_OBJECT = 'surveys/state.json'

    async function ensureSurveyStateLoaded() {
        if (surveyStateLoadedFromGcs) return
        surveyStateLoadedFromGcs = true
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        try {
            const remote = await cloudManager.loadJsonState(SURVEY_STATE_OBJECT)
            if (remote) {
                surveyStore.importState(remote)
            }
        } catch (err) {
            console.error('[surveys] failed to load state from GCS:', err instanceof Error ? err.message : err)
        }
    }

    function persistSurveyStateAsync() {
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        const snapshot = surveyStore.exportState()
        surveyPersistPromise = (surveyPersistPromise || Promise.resolve())
            .catch(() => {})
            .then(() => cloudManager.saveJsonState(SURVEY_STATE_OBJECT, snapshot))
            .catch((err) => {
                console.error('[surveys] failed to persist state to GCS:', err instanceof Error ? err.message : err)
            })
    }

    function mapStoreErrorStatus(err) {
        if (err?.code === 'NOT_FOUND') return 404
        if (err?.code === 'CONFLICT') return 409
        if (err?.code === 'FORBIDDEN') return 403
        return 400
    }

    const MCP_TOOLS = [
        {
            name: 'list_survey_apps',
            description: 'List all registered apps bound to GitHub repositories and their survey/demand queue counts.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
            name: 'list_demands',
            description: 'Passively pull user demands stored from surveys. Filter by app_id, status, or consumer_agent_id.',
            inputSchema: {
                type: 'object',
                properties: {
                    app_id: { type: 'string', description: 'Optional application ID filter (e.g. analyze-posthog)' },
                    status: {
                        type: 'string',
                        enum: ['all', ...DEMAND_STATUSES],
                        description: 'Filter by lifecycle status (default: all)',
                    },
                    consumer_agent_id: { type: 'string', description: 'Filter by agent that claimed the demand' },
                    limit: { type: 'number', description: 'Max demands to return (default 50)' },
                },
            },
        },
        {
            name: 'get_demand',
            description: 'Fetch full details of a single demand including target github_repo, Q&A responses, PR info, and status history.',
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string', description: 'Demand identifier (dem_...)' },
                },
                required: ['demand_id'],
            },
        },
        {
            name: 'claim_demand',
            description: 'Claim a pending demand for an external agent. Returns a unique claim_token and target github_repo so the agent can open a PR.',
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string', description: 'Demand identifier (dem_...)' },
                    agent_id: { type: 'string', description: 'Unique identifier of the consuming agent' },
                    agent_name: { type: 'string', description: 'Human-readable display name of the consuming agent' },
                    lease_minutes: { type: 'number', description: 'Claim lease duration in minutes (5-1440, default 60)' },
                },
                required: ['demand_id', 'agent_id'],
            },
        },
        {
            name: 'update_demand_status',
            description: 'Update demand lifecycle status (in_progress, pr_opened, completed, rejected, failed) and attach GitHub PR metadata.',
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string' },
                    agent_id: { type: 'string', description: 'Must match the claiming agent_id' },
                    claim_token: { type: 'string', description: 'Optional claim_token returned by claim_demand' },
                    status: { type: 'string', enum: DEMAND_STATUSES },
                    pr_url: { type: 'string' },
                    pr_number: { type: 'number' },
                    branch_name: { type: 'string' },
                    commit_sha: { type: 'string' },
                    note: { type: 'string' },
                },
                required: ['demand_id', 'agent_id', 'status'],
            },
        },
        {
            name: 'release_demand',
            description: 'Release a claimed demand back to pending status so another agent can consume it.',
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string' },
                    agent_id: { type: 'string' },
                    reason: { type: 'string' },
                },
                required: ['demand_id', 'agent_id'],
            },
        },
        {
            name: 'create_survey_demand',
            description: 'Submit a new demand directly into the Survey demand repository for a given app_id (and optional survey_id).',
            inputSchema: {
                type: 'object',
                properties: {
                    app_id: { type: 'string' },
                    survey_id: { type: 'string' },
                    github_repo: { type: 'string', description: 'Optional owner/repo if app_id is not yet bound' },
                    title: { type: 'string' },
                    summary: { type: 'string' },
                    priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
                    tags: { type: 'array', items: { type: 'string' } },
                    distinct_id: { type: 'string' },
                    responses: { type: 'array', items: { type: 'object' } },
                },
                required: ['app_id', 'title'],
            },
        },
    ]

    async function executeMcpTool(name, args = {}) {
        await ensureSurveyStateLoaded()
        switch (name) {
            case 'list_survey_apps':
                return { apps: surveyStore.listApps() }
            case 'list_demands':
                return {
                    demands: surveyStore.listDemands({
                        app_id: args.app_id,
                        status: args.status,
                        consumer_agent_id: args.consumer_agent_id,
                        limit: args.limit ?? 50,
                    }),
                }
            case 'get_demand': {
                const demand = surveyStore.getDemand(args.demand_id)
                if (!demand) {
                    const err = new Error(`Demand not found: ${args.demand_id}`)
                    err.code = 'NOT_FOUND'
                    throw err
                }
                return { demand }
            }
            case 'claim_demand': {
                const demand = surveyStore.claimDemand(args.demand_id, {
                    agent_id: args.agent_id,
                    agent_name: args.agent_name,
                    lease_minutes: args.lease_minutes,
                })
                persistSurveyStateAsync()
                return { demand }
            }
            case 'update_demand_status': {
                const demand = surveyStore.updateDemandStatus(args.demand_id, args)
                persistSurveyStateAsync()
                return { demand }
            }
            case 'release_demand': {
                const demand = surveyStore.releaseDemand(args.demand_id, args)
                persistSurveyStateAsync()
                return { demand }
            }
            case 'create_survey_demand': {
                const result = surveyStore.submitResponse({
                    app_id: args.app_id,
                    survey_id: args.survey_id,
                    github_repo: args.github_repo,
                    title: args.title,
                    summary: args.summary,
                    priority: args.priority,
                    tags: args.tags,
                    distinct_id: args.distinct_id || 'mcp-client',
                    responses: args.responses || [
                        { question_id: 'q_title', answer: args.title },
                        ...(args.summary ? [{ question_id: 'q_detail', answer: args.summary }] : []),
                    ],
                    metadata: { source: 'mcp' },
                })
                persistSurveyStateAsync()
                return result
            }
            default: {
                const err = new Error(`Unknown MCP tool: ${name}`)
                err.code = 'UNKNOWN_TOOL'
                throw err
            }
        }
    }

    const projectStore = createProjectStore(options.initialProjectState || null)
    let projectStateLoadedFromGcs = Boolean(options.initialProjectState)
    let projectPersistPromise = null
    const PROJECT_STATE_OBJECT = 'projects/state.json'

    async function ensureProjectStateLoaded() {
        if (projectStateLoadedFromGcs) return
        projectStateLoadedFromGcs = true
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        try {
            const remote = await cloudManager.loadJsonState(PROJECT_STATE_OBJECT)
            if (remote) {
                projectStore.importState(remote)
            }
        } catch (err) {
            console.error('[projects] failed to load state from GCS:', err instanceof Error ? err.message : err)
        }
    }

    function persistProjectStateAsync() {
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        const snapshot = projectStore.exportState()
        projectPersistPromise = (projectPersistPromise || Promise.resolve())
            .catch(() => {})
            .then(() => cloudManager.saveJsonState(PROJECT_STATE_OBJECT, snapshot))
            .catch((err) => {
                console.error('[projects] failed to persist state to GCS:', err instanceof Error ? err.message : err)
            })
    }

    // Purely in-memory per-project state buckets (zero database)
    /** @type {Map<string, { projectId: string, records: any[], heatmapEvents: any[], replayRawBySession: Map<string, any[]>, replayBlocksBySession: Map<string, any> }>} */
    const projectBuckets = new Map()
    const cloudManager = createGcpCloudManager()

    function resolveProjectId(req, url, body = null) {
        const headerVal = req?.headers?.['x-project-id']
        const fromHeader = typeof headerVal === 'string' ? headerVal.trim() : ''
        const fromQuery = url?.searchParams?.get('project_id')?.trim() || ''
        const fromBody =
            body && body.project_id !== undefined && body.project_id !== null
                ? String(body.project_id).trim()
                : ''
        return fromQuery || fromHeader || fromBody || '1'
    }

    function getBucket(projectId = '1') {
        const key = String(projectId || '1').trim() || '1'
        projectStore.ensureProjectExists(key)
        let bucket = projectBuckets.get(key)
        if (!bucket) {
            bucket = {
                projectId: key,
                records: [],
                heatmapEvents: [],
                replayRawBySession: new Map(),
                replayBlocksBySession: new Map(),
            }
            projectBuckets.set(key, bucket)
        }
        return bucket
    }

    function collectAllReplayBlocks() {
        const combined = new Map()
        for (const [pid, b] of projectBuckets.entries()) {
            for (const [sid, blk] of b.replayBlocksBySession.entries()) {
                combined.set(pid === '1' ? sid : `${pid}_${sid}`, blk)
            }
        }
        return combined
    }

    let autoFlushTimer = null
    function refreshAutoFlushTimer() {
        if (autoFlushTimer) {
            clearInterval(autoFlushTimer)
            autoFlushTimer = null
        }
        const cfg = cloudManager.getConfig()
        if (cfg.enabled && cfg.autoFlush && cfg.gcsBucket) {
            autoFlushTimer = setInterval(() => {
                cloudManager.flush(collectAllReplayBlocks()).catch((err) => {
                    console.error('[gcp-cloud] autoFlush error:', err.message)
                })
            }, cfg.flushIntervalMs)
            autoFlushTimer.unref()
        }
    }
    refreshAutoFlushTimer()

    function listReplayMetadata(projectId = '1') {
        const bucket = getBucket(projectId)
        return Array.from(bucket.replayBlocksBySession.values())
            .map((b) => b.metadata)
            .sort((a, b) => String(b.end_time || '').localeCompare(String(a.end_time || '')))
    }

    function getProcessedEvents(projectId = '1') {
        const bucket = getBucket(projectId)
        return bucket.records
            .filter((r) => r.result.status === 'ok' && r.result.event)
            .map((r) => r.result.event)
    }

    function getSessions(projectId = '1') {
        const bucket = getBucket(projectId)
        const processedEvents = getProcessedEvents(projectId)
        const sessions = aggregateSessions(processedEvents)
        return sessions.map((session) => {
            const replayBlock = bucket.replayBlocksBySession.get(session.session_id)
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

    function ingestRawEvents(
        rawEvents,
        { now = new Date(), clientIp = '127.0.0.1', anonymizeIps = false, projectId = '1' } = {}
    ) {
        const bucket = getBucket(projectId)
        const batchResults = []
        for (const item of rawEvents) {
            const rawEvent = {
                ...item,
                ip: item.ip ?? clientIp,
            }
            const result = processWebAnalyticsEvent(rawEvent, {
                teamId: 1,
                projectId: bucket.projectId,
                anonymizeIps,
                now,
            })

            const record = {
                id: result.event?.uuid || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                receivedAt: now.toISOString(),
                rawEvent,
                result,
            }
            bucket.records.push(record)
            if (bucket.records.length > MAX_RECORDS) {
                bucket.records = bucket.records.slice(-MAX_RECORDS)
            }

            if (result.heatmapEvents?.length) {
                bucket.heatmapEvents.push(...result.heatmapEvents)
                if (bucket.heatmapEvents.length > MAX_RECORDS * 4) {
                    bucket.heatmapEvents = bucket.heatmapEvents.slice(-MAX_RECORDS * 4)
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
                cloudManager.flush(collectAllReplayBlocks()).catch((err) => {
                    console.error('[gcp-cloud] batch flush error:', err.message)
                })
            }
        }
        return batchResults
    }

    function ingestReplaySnapshots(rawSnapshots, { projectId = '1' } = {}) {
        const bucket = getBucket(projectId)
        const touchedSessions = new Set()
        for (const item of rawSnapshots) {
            const normalized = normalizeSnapshotPayload(item)
            if (!normalized.sessionId || normalized.events.length === 0) {
                continue
            }
            if (!bucket.replayRawBySession.has(normalized.sessionId)) {
                if (bucket.replayRawBySession.size >= MAX_REPLAY_SESSIONS) {
                    const oldestKey = bucket.replayRawBySession.keys().next().value
                    bucket.replayRawBySession.delete(oldestKey)
                    bucket.replayBlocksBySession.delete(oldestKey)
                }
                bucket.replayRawBySession.set(normalized.sessionId, [])
            }
            bucket.replayRawBySession.get(normalized.sessionId).push(item)
            touchedSessions.add(normalized.sessionId)
        }

        for (const sid of touchedSessions) {
            const block = buildSessionReplayBlock(sid, bucket.replayRawBySession.get(sid), {
                teamId: 1,
                compress: true,
            })
            bucket.replayBlocksBySession.set(sid, block)
            cloudManager.markReplayDirty(bucket.projectId === '1' ? sid : `${bucket.projectId}_${sid}`)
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
                    authRequired: cfAuthEnabled,
                    authMode: cfAuthEnabled ? 'cf-d1-auth' : 'none',
                    cfAuthUrl: cfAuthEnabled ? cfAuthUrl : null,
                    googleEnabled: settings ? settings.googleEnabled : false,
                    emailEnabled: settings ? settings.emailEnabled : false,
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
                await ensureProjectStateLoaded()
                const projectId = resolveProjectId(req, url, body)
                const bucket = getBucket(projectId)
                const now = new Date()

                const rawBatch = Array.isArray(body.batch) ? body.batch : [body]
                const batchSentAt = body.sent_at ?? null
                const anonymizeIps = Boolean(body.anonymize_ips)

                const batchResults = ingestRawEvents(
                    rawBatch.map((item) => ({
                        ...item,
                        sent_at: item.sent_at ?? batchSentAt ?? undefined,
                    })),
                    { now, clientIp, anonymizeIps, projectId }
                )

                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    captured: batchResults,
                    records: bucket.records,
                    heatmapEvents: bucket.heatmapEvents,
                    sessions: getSessions(projectId),
                    recordings: listReplayMetadata(projectId),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/replay/capture') {
                const body = await readJsonBody(req)
                if (!(await requireIngestAuth(req, res, body))) return
                await ensureProjectStateLoaded()
                const projectId = resolveProjectId(req, url, body)
                const rawBatch = Array.isArray(body.batch) ? body.batch : [body]
                ingestReplaySnapshots(rawBatch, { projectId })

                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    recordings: listReplayMetadata(projectId),
                    sessions: getSessions(projectId),
                })
                return
            }

            if (pathname === '/mcp' && req.method === 'POST') {
                if (!(await requireMcpOrAdminAuth(req, res))) return
                await ensureSurveyStateLoaded()
                const rpc = await readJsonBody(req)
                const isNotification = rpc?.id === undefined || rpc?.id === null
                const id = rpc?.id ?? null

                if (rpc?.method === 'notifications/initialized' || (isNotification && String(rpc?.method || '').startsWith('notifications/'))) {
                    res.writeHead(202)
                    res.end()
                    return
                }

                if (rpc?.method === 'initialize') {
                    sendJson(res, 200, {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            protocolVersion: '2025-03-26',
                            capabilities: {
                                tools: { listChanged: false },
                                resources: { subscribe: false, listChanged: false },
                            },
                            serverInfo: {
                                name: 'posthog-survey-demand-mcp',
                                version: '1.0.0',
                            },
                        },
                    })
                    return
                }

                if (rpc?.method === 'ping') {
                    sendJson(res, 200, { jsonrpc: '2.0', id, result: {} })
                    return
                }

                if (rpc?.method === 'tools/list') {
                    sendJson(res, 200, {
                        jsonrpc: '2.0',
                        id,
                        result: { tools: MCP_TOOLS },
                    })
                    return
                }

                if (rpc?.method === 'tools/call') {
                    const toolName = rpc?.params?.name
                    const toolArgs = rpc?.params?.arguments || {}
                    try {
                        const result = await executeMcpTool(toolName, toolArgs)
                        sendJson(res, 200, {
                            jsonrpc: '2.0',
                            id,
                            result: {
                                content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                                structuredContent: result,
                                isError: false,
                            },
                        })
                    } catch (err) {
                        sendJson(res, 200, {
                            jsonrpc: '2.0',
                            id,
                            result: {
                                content: [
                                    {
                                        type: 'text',
                                        text: JSON.stringify({
                                            ok: false,
                                            code: err?.code || 'ERROR',
                                            error: err instanceof Error ? err.message : String(err),
                                        }),
                                    },
                                ],
                                isError: true,
                            },
                        })
                    }
                    return
                }

                if (rpc?.method === 'resources/list') {
                    sendJson(res, 200, {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            resources: [
                                {
                                    uri: 'survey://apps',
                                    name: 'Survey Bound Apps',
                                    description: 'All app_id -> github_repo mappings and demand counters.',
                                    mimeType: 'application/json',
                                },
                                {
                                    uri: 'survey://demands/pending',
                                    name: 'Pending Demands Queue',
                                    description: 'All unclaimed pending user demands ready for external agents.',
                                    mimeType: 'application/json',
                                },
                            ],
                        },
                    })
                    return
                }

                if (rpc?.method === 'resources/read') {
                    const uri = rpc?.params?.uri
                    const payload =
                        uri === 'survey://apps'
                            ? { apps: surveyStore.listApps() }
                            : uri === 'survey://demands/pending'
                              ? { demands: surveyStore.listDemands({ status: 'pending' }) }
                              : null
                    if (!payload) {
                        sendJson(res, 200, {
                            jsonrpc: '2.0',
                            id,
                            error: { code: -32002, message: `Resource not found: ${uri}` },
                        })
                        return
                    }
                    sendJson(res, 200, {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            contents: [
                                {
                                    uri,
                                    mimeType: 'application/json',
                                    text: JSON.stringify(payload, null, 2),
                                },
                            ],
                        },
                    })
                    return
                }

                sendJson(res, 200, {
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32601, message: `Method not found: ${rpc?.method}` },
                })
                return
            }

            if (req.method === 'GET' && pathname === '/api/surveys/active') {
                await ensureSurveyStateLoaded()
                const appId = url.searchParams.get('app_id') || ''
                sendJson(res, 200, {
                    ok: true,
                    surveys: surveyStore.getActiveSurveys(appId),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/surveys/responses') {
                const body = await readJsonBody(req)
                if (!(await requireIngestAuth(req, res, body))) return
                await ensureSurveyStateLoaded()
                try {
                    const { demand, survey } = surveyStore.submitResponse(body)
                    persistSurveyStateAsync()
                    // Emit standard PostHog $survey_sent event into analytics stream
                    ingestRawEvents(
                        [
                            {
                                event: '$survey_sent',
                                distinct_id: demand.distinct_id || 'anonymous',
                                properties: {
                                    $survey_id: demand.survey_id,
                                    $survey_name: survey?.name || demand.app_id,
                                    $survey_response: demand.title,
                                    $app_id: demand.app_id,
                                    $demand_id: demand.id,
                                    $github_repo: demand.github_repo,
                                    $current_url: body.current_url || undefined,
                                },
                            },
                        ],
                        { now: new Date(), clientIp }
                    )
                    sendJson(res, 201, { ok: true, demand, survey })
                } catch (err) {
                    sendJson(res, mapStoreErrorStatus(err), {
                        ok: false,
                        error: err instanceof Error ? err.message : String(err),
                    })
                }
                return
            }

            if (pathname.startsWith('/api/surveys')) {
                if (!(await requireMcpOrAdminAuth(req, res))) return
                await ensureSurveyStateLoaded()

                if (req.method === 'GET' && pathname === '/api/surveys/apps') {
                    sendJson(res, 200, { ok: true, apps: surveyStore.listApps() })
                    return
                }

                if (req.method === 'GET' && pathname === '/api/surveys') {
                    sendJson(res, 200, {
                        ok: true,
                        surveys: surveyStore.listSurveys({
                            app_id: url.searchParams.get('app_id') || '',
                            status: url.searchParams.get('status') || '',
                        }),
                        apps: surveyStore.listApps(),
                    })
                    return
                }

                if (req.method === 'POST' && pathname === '/api/surveys') {
                    const body = await readJsonBody(req)
                    try {
                        const survey = surveyStore.createSurvey(body)
                        persistSurveyStateAsync()
                        sendJson(res, 201, { ok: true, survey })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                if (req.method === 'GET' && pathname === '/api/surveys/demands') {
                    sendJson(res, 200, {
                        ok: true,
                        demands: surveyStore.listDemands({
                            app_id: url.searchParams.get('app_id') || '',
                            status: url.searchParams.get('status') || '',
                            consumer_agent_id: url.searchParams.get('consumer_agent_id') || '',
                            survey_id: url.searchParams.get('survey_id') || '',
                            limit: Number(url.searchParams.get('limit') || 100),
                        }),
                    })
                    return
                }

                const claimMatch = pathname.match(/^\/api\/surveys\/demands\/([^/]+)\/claim$/)
                if (req.method === 'POST' && claimMatch) {
                    const body = await readJsonBody(req)
                    try {
                        const demand = surveyStore.claimDemand(decodeURIComponent(claimMatch[1]), body)
                        persistSurveyStateAsync()
                        sendJson(res, 200, { ok: true, demand })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            code: err?.code || 'ERROR',
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const statusMatch = pathname.match(/^\/api\/surveys\/demands\/([^/]+)\/status$/)
                if (req.method === 'POST' && statusMatch) {
                    const body = await readJsonBody(req)
                    try {
                        const demand = surveyStore.updateDemandStatus(decodeURIComponent(statusMatch[1]), body)
                        persistSurveyStateAsync()
                        sendJson(res, 200, { ok: true, demand })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            code: err?.code || 'ERROR',
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const releaseMatch = pathname.match(/^\/api\/surveys\/demands\/([^/]+)\/release$/)
                if (req.method === 'POST' && releaseMatch) {
                    const body = await readJsonBody(req)
                    try {
                        const demand = surveyStore.releaseDemand(decodeURIComponent(releaseMatch[1]), body)
                        persistSurveyStateAsync()
                        sendJson(res, 200, { ok: true, demand })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            code: err?.code || 'ERROR',
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const demandDetailMatch = pathname.match(/^\/api\/surveys\/demands\/([^/]+)$/)
                if (req.method === 'GET' && demandDetailMatch) {
                    const demand = surveyStore.getDemand(decodeURIComponent(demandDetailMatch[1]))
                    if (!demand) {
                        sendJson(res, 404, { ok: false, error: 'Demand not found' })
                        return
                    }
                    sendJson(res, 200, { ok: true, demand })
                    return
                }

                const surveyIdMatch = pathname.match(/^\/api\/surveys\/([^/]+)$/)
                if (surveyIdMatch) {
                    const sid = decodeURIComponent(surveyIdMatch[1])
                    if (req.method === 'PATCH') {
                        const body = await readJsonBody(req)
                        try {
                            const survey = surveyStore.updateSurvey(sid, body)
                            persistSurveyStateAsync()
                            sendJson(res, 200, { ok: true, survey })
                        } catch (err) {
                            sendJson(res, mapStoreErrorStatus(err), {
                                ok: false,
                                error: err instanceof Error ? err.message : String(err),
                            })
                        }
                        return
                    }
                    if (req.method === 'DELETE') {
                        try {
                            const out = surveyStore.deleteSurvey(sid)
                            persistSurveyStateAsync()
                            sendJson(res, 200, { ok: true, ...out })
                        } catch (err) {
                            sendJson(res, mapStoreErrorStatus(err), {
                                ok: false,
                                error: err instanceof Error ? err.message : String(err),
                            })
                        }
                        return
                    }
                }

                sendJson(res, 404, { ok: false, error: 'Survey endpoint not found' })
                return
            }

            if (pathname.startsWith('/api/projects')) {
                if (!(await requireMcpOrAdminAuth(req, res))) return
                await ensureProjectStateLoaded()

                if (req.method === 'GET' && pathname === '/api/projects') {
                    const list = projectStore.listProjects().map((p) => {
                        const b = projectBuckets.get(p.id)
                        return {
                            ...p,
                            event_count: b ? b.records.length : 0,
                            session_count: b ? getSessions(p.id).length : 0,
                            replay_count: b ? b.replayBlocksBySession.size : 0,
                            heatmap_count: b ? b.heatmapEvents.length : 0,
                        }
                    })
                    sendJson(res, 200, { ok: true, projects: list })
                    return
                }

                if (req.method === 'POST' && pathname === '/api/projects') {
                    const body = await readJsonBody(req)
                    try {
                        const project = projectStore.createProject(body)
                        getBucket(project.id)
                        persistProjectStateAsync()
                        sendJson(res, 201, { ok: true, project })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const projMatch = pathname.match(/^\/api\/projects\/([^/]+)$/)
                if (projMatch) {
                    const pid = decodeURIComponent(projMatch[1])
                    if (req.method === 'PATCH') {
                        const body = await readJsonBody(req)
                        try {
                            const project = projectStore.updateProject(pid, body)
                            persistProjectStateAsync()
                            sendJson(res, 200, { ok: true, project })
                        } catch (err) {
                            sendJson(res, mapStoreErrorStatus(err), {
                                ok: false,
                                error: err instanceof Error ? err.message : String(err),
                            })
                        }
                        return
                    }
                    if (req.method === 'DELETE') {
                        try {
                            const out = projectStore.deleteProject(pid)
                            projectBuckets.delete(pid)
                            persistProjectStateAsync()
                            sendJson(res, 200, { ok: true, ...out })
                        } catch (err) {
                            sendJson(res, mapStoreErrorStatus(err), {
                                ok: false,
                                error: err instanceof Error ? err.message : String(err),
                            })
                        }
                        return
                    }
                }

                sendJson(res, 404, { ok: false, error: 'Project endpoint not found' })
                return
            }

            if (pathname.startsWith('/api/') && !(await requireAdminAuth(req, res))) {
                return
            }

            if (req.method === 'GET' && pathname === '/api/dashboard') {
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                const channelFilter = url.searchParams.get('channel')
                const metrics = computeDashboardMetrics(
                    {
                        events: getProcessedEvents(projectId),
                        sessions: getSessions(projectId),
                        heatmapEvents: bucket.heatmapEvents,
                        recordings: listReplayMetadata(projectId),
                    },
                    { channelFilter }
                )
                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    metrics,
                    generatedAt: new Date().toISOString(),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/demo/seed') {
                const seedBody = await readJsonBody(req).catch(() => ({}))
                const projectId = resolveProjectId(req, url, seedBody)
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

                ingestRawEvents(rawSeedEvents, { now: new Date(nowMs), clientIp: '198.51.100.24', projectId })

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
                ], { projectId })

                const seedBucket = getBucket(projectId)
                const metrics = computeDashboardMetrics({
                    events: getProcessedEvents(projectId),
                    sessions: getSessions(projectId),
                    heatmapEvents: seedBucket.heatmapEvents,
                    recordings: listReplayMetadata(projectId),
                })

                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    seededSessions: seedProfiles.length,
                    metrics,
                })
                return
            }

            if (req.method === 'GET' && pathname === '/api/replay/recordings') {
                const projectId = resolveProjectId(req, url)
                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    recordings: listReplayMetadata(projectId),
                })
                return
            }

            if (req.method === 'GET' && pathname.startsWith('/api/replay/recordings/')) {
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                const sessionId = decodeURIComponent(pathname.slice('/api/replay/recordings/'.length))
                const block = bucket.replayBlocksBySession.get(sessionId)
                if (!block) {
                    sendJson(res, 404, { ok: false, error: 'Recording not found' })
                    return
                }
                const decompressedPairs = decompressReplayBlock(block.blockBuffer)
                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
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
                const flushResult = await cloudManager.flush(collectAllReplayBlocks())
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
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                sendJson(res, 200, {
                    project_id: projectId,
                    records: bucket.records,
                    heatmapEvents: bucket.heatmapEvents,
                    sessions: getSessions(projectId),
                    recordings: listReplayMetadata(projectId),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/reset') {
                const resetBody = await readJsonBody(req).catch(() => ({}))
                const projectId = resolveProjectId(req, url, resetBody)
                const bucket = getBucket(projectId)
                bucket.records = []
                bucket.heatmapEvents = []
                bucket.replayRawBySession.clear()
                bucket.replayBlocksBySession.clear()
                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    records: [],
                    heatmapEvents: [],
                    sessions: [],
                    recordings: [],
                })
                return
            }

            if (req.method === 'GET') {
                // Public documentation site at /docs and SDK bundle at /sdk/*
                if (pathname === '/docs' || pathname === '/docs/' || pathname.startsWith('/docs/')) {
                    const sub = pathname === '/docs' || pathname === '/docs/' ? '/docs/index.html' : pathname
                    const reqExt = extname(sub)
                    const resolvedDoc = normalize(join(PUBLIC_DIR, reqExt ? sub : '/docs/index.html'))
                    if (!resolvedDoc.startsWith(PUBLIC_DIR)) {
                        res.writeHead(403)
                        res.end('Forbidden')
                        return
                    }
                    try {
                        const content = await readFile(resolvedDoc)
                        res.writeHead(200, {
                            'Content-Type': MIME_TYPES[extname(resolvedDoc)] || 'application/octet-stream',
                            'Cache-Control': 'no-store',
                        })
                        res.end(content)
                    } catch (docErr) {
                        if (docErr && (docErr.code === 'ENOENT' || docErr.code === 'EISDIR')) {
                            res.writeHead(404)
                            res.end('Docs Not Found')
                            return
                        }
                        throw docErr
                    }
                    return
                }

                const reqExt = extname(pathname)
                const isAssetRequest = pathname !== '/' && Boolean(reqExt)
                const safePath = isAssetRequest ? pathname : '/index.html'
                const resolved = normalize(join(PUBLIC_DIR, safePath))
                if (!resolved.startsWith(PUBLIC_DIR)) {
                    res.writeHead(403)
                    res.end('Forbidden')
                    return
                }
                const ext = extname(resolved)
                try {
                    const content = await readFile(resolved)
                    res.writeHead(200, {
                        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                        'Cache-Control': 'no-store',
                    })
                    res.end(content)
                } catch (fileErr) {
                    if (fileErr && (fileErr.code === 'ENOENT' || fileErr.code === 'EISDIR')) {
                        res.writeHead(404)
                        res.end('Not Found')
                        return
                    }
                    throw fileErr
                }
                return
            }

            res.writeHead(404)
            res.end('Not Found')
        } catch (err) {
            sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
    })

    server.cloudManager = cloudManager
    server.surveyStore = surveyStore
    server.projectStore = projectStore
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
