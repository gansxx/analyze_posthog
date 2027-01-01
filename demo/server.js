import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    aggregateSessions,
    buildSessionReplayBlock,
    computeDashboardMetrics,
    computeHeatmapAnalytics,
    computeMarketingAnalytics,
    computeProductAnalytics,
    createMcpRouter,
    createPeopleStore,
    createProjectStore,
    createSurveyStore,
    createWorkflowStore,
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
        await ensureProjectStateLoaded()
        const headerKey = extractBearerOrHeaderToken(req, ['x-api-key'])
        const bodyKey = typeof body?.api_key === 'string' ? body.api_key.trim() : ''
        const candidateKeys = [headerKey, bodyKey].filter(Boolean)

        for (const candidate of candidateKeys) {
            const matchedProject = projectStore.verifyProjectApiKey(candidate)
            if (matchedProject) {
                return { ok: true, mode: 'project_key', project: matchedProject }
            }
        }

        if (ingestApiKey) {
            if (safeTokenEqual(headerKey, ingestApiKey) || safeTokenEqual(bodyKey, ingestApiKey)) {
                return { ok: true, mode: 'global_key', project: null }
            }
            // Allow authenticated admin UI sessions to test capture in the sandbox
            if (cfAuthEnabled) {
                const adminAuth = await resolveAdminAuth(req)
                if (adminAuth.ok) return { ok: true, mode: 'admin_jwt', project: null }
            }
            sendJson(res, 401, {
                ok: false,
                error: 'Unauthorized: missing or invalid X-API-Key / api_key',
            })
            return { ok: false }
        }

        // Open dev mode: still reject explicitly malformed/revoked phk_... project keys
        if (candidateKeys.some((k) => k.startsWith('phk_'))) {
            sendJson(res, 401, {
                ok: false,
                error: 'Unauthorized: invalid project API key',
            })
            return { ok: false }
        }
        return { ok: true, mode: 'open_dev', project: null }
    }

    function resolveAuthorizedProjectId(req, res, url, body, auth) {
        const explicitId = resolveExplicitProjectId(req, url, body)
        if (auth?.mode === 'project_key') {
            if (explicitId && explicitId !== auth.project.id) {
                sendJson(res, 403, {
                    ok: false,
                    error: `Forbidden: project API key is scoped to project "${auth.project.id}", cannot write to "${explicitId}"`,
                })
                return null
            }
            return auth.project.id
        }
        return explicitId || '1'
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

    const peopleStore = createPeopleStore(options.initialPeopleState || null)
    let peopleStateLoadedFromGcs = Boolean(options.initialPeopleState)
    let peoplePersistPromise = null
    const PEOPLE_STATE_OBJECT = 'people/state.json'

    async function ensurePeopleStateLoaded() {
        if (peopleStateLoadedFromGcs) return
        peopleStateLoadedFromGcs = true
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        try {
            const remote = await cloudManager.loadJsonState(PEOPLE_STATE_OBJECT)
            if (remote) {
                peopleStore.importState(remote)
            }
        } catch (err) {
            console.error('[people] failed to load state from GCS:', err instanceof Error ? err.message : err)
        }
    }

    function persistPeopleStateAsync() {
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        const snapshot = peopleStore.exportState()
        peoplePersistPromise = (peoplePersistPromise || Promise.resolve())
            .catch(() => {})
            .then(() => cloudManager.saveJsonState(PEOPLE_STATE_OBJECT, snapshot))
            .catch((err) => {
                console.error('[people] failed to persist state to GCS:', err instanceof Error ? err.message : err)
            })
    }

    const workflowStore = createWorkflowStore(options.initialWorkflowState || null, {
        allowLocalWebhooks: Boolean(options.allowLocalWebhooks),
    })
    let workflowStateLoadedFromGcs = Boolean(options.initialWorkflowState)
    let workflowPersistPromise = null
    const WORKFLOW_STATE_OBJECT = 'workflows/state.json'

    async function ensureWorkflowStateLoaded() {
        if (workflowStateLoadedFromGcs) return
        workflowStateLoadedFromGcs = true
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        try {
            const remote = await cloudManager.loadJsonState(WORKFLOW_STATE_OBJECT)
            if (remote) {
                workflowStore.importState(remote)
            }
        } catch (err) {
            console.error('[workflows] failed to load state from GCS:', err instanceof Error ? err.message : err)
        }
    }

    function persistWorkflowStateAsync() {
        const cfg = cloudManager.getConfig()
        if (!cfg.enabled || !cfg.gcsBucket) return
        const snapshot = workflowStore.exportState()
        workflowPersistPromise = (workflowPersistPromise || Promise.resolve())
            .catch(() => {})
            .then(() => cloudManager.saveJsonState(WORKFLOW_STATE_OBJECT, snapshot))
            .catch((err) => {
                console.error('[workflows] failed to persist state to GCS:', err instanceof Error ? err.message : err)
            })
    }

    // Purely in-memory per-project state buckets (zero database)
    /** @type {Map<string, { projectId: string, records: any[], heatmapEvents: any[], campaignCosts: any[], replayRawBySession: Map<string, any[]>, replayBlocksBySession: Map<string, any> }>} */
    const projectBuckets = new Map()
    const cloudManager = createGcpCloudManager()

    function resolveExplicitProjectId(req, url, body = null) {
        const headerVal = req?.headers?.['x-project-id']
        const fromHeader = typeof headerVal === 'string' ? headerVal.trim() : ''
        const fromQuery = url?.searchParams?.get('project_id')?.trim() || ''
        const fromBody =
            body && body.project_id !== undefined && body.project_id !== null
                ? String(body.project_id).trim()
                : ''
        return fromQuery || fromHeader || fromBody || ''
    }

    function resolveProjectId(req, url, body = null) {
        return resolveExplicitProjectId(req, url, body) || '1'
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
                campaignCosts: [],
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

            if (result.status === 'ok' && result.event) {
                peopleStore.ingestEvent(bucket.projectId, result.event, rawEvent)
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

    function createWorkflowRuntimeHooks(clientIp = '127.0.0.1') {
        return {
            getPerson: (pid, distinctId) => peopleStore.getPerson(pid, distinctId),
            setPersonProperties: (pid, distinctId, props) => {
                const updated = peopleStore.upsertPerson(pid, {
                    distinct_id: distinctId,
                    properties: props,
                    is_identified: true,
                })
                persistPeopleStateAsync()
                return updated
            },
            createDemand: (pid, input) => {
                const proj = projectStore.getProject(pid)
                const existingSurveys = surveyStore.listSurveys({ project_id: pid })
                const appId = existingSurveys[0]?.app_id || proj?.app_id || `project-${pid}`
                const githubRepo = existingSurveys[0]?.github_repo || 'gansxx/analyze_posthog'
                const { demand } = surveyStore.submitResponse({
                    project_id: pid,
                    app_id: appId,
                    github_repo: githubRepo,
                    title: input.title,
                    summary: input.summary,
                    priority: input.priority || 'medium',
                    tags: input.tags || ['auto-workflow'],
                    distinct_id: input.distinct_id || 'workflow',
                    metadata: input.metadata || {},
                })
                persistSurveyStateAsync()
                return demand
            },
            emitDerivedEvent: (pid, derivedEvent) => {
                ingestRawEvents([derivedEvent], { now: new Date(), clientIp, projectId: pid })
            },
        }
    }

    async function runWorkflowsForRecords(projectId, batchResults, clientIp = '127.0.0.1') {
        await Promise.all([ensurePeopleStateLoaded(), ensureWorkflowStateLoaded(), ensureSurveyStateLoaded()])
        const hooks = createWorkflowRuntimeHooks(clientIp)
        let totalRuns = 0
        for (const rec of batchResults || []) {
            if (rec?.result?.status === 'ok' && rec.result.event) {
                const runs = await workflowStore.evaluateEventForProject(projectId, rec.result.event, hooks)
                totalRuns += runs.length
            }
        }
        if (totalRuns > 0) {
            persistWorkflowStateAsync()
        }
        persistPeopleStateAsync()
        return totalRuns
    }

    function getProjectStats(projectId = '1', { create = true } = {}) {
        const key = String(projectId || '1').trim() || '1'
        const b = create ? getBucket(key) : projectBuckets.get(key)
        return {
            event_count: b ? b.records.length : 0,
            session_count: b ? getSessions(key).length : 0,
            replay_count: b ? b.replayBlocksBySession.size : 0,
            heatmap_count: b ? b.heatmapEvents.length : 0,
            people_count: peopleStore.countPeople(key),
            workflow_count: workflowStore.countWorkflows(key),
        }
    }

    function getPublicBaseUrl(req) {
        const configured = (options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '')
        if (configured) return configured
        const proto = String(req?.headers?.['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http'
        const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '127.0.0.1').split(',')[0].trim()
        return `${proto}://${host}`
    }

    const mcpRouter = createMcpRouter({
        projectStore,
        surveyStore,
        ensureProjectStateLoaded,
        persistProjectStateAsync,
        ensureSurveyStateLoaded,
        persistSurveyStateAsync,
        getProjectStats,
        deleteProjectBucket: (pid) => {
            const key = String(pid || '')
            projectBuckets.delete(key)
            peopleStore.resetProject(key)
            workflowStore.deleteByProject(key)
            surveyStore.deleteByProject(key)
            persistPeopleStateAsync()
            persistWorkflowStateAsync()
            persistSurveyStateAsync()
        },
        getPublicBaseUrl,
        getDashboardMetrics: (projectId, opts = {}) => {
            const bucket = getBucket(projectId)
            return computeDashboardMetrics(
                {
                    events: getProcessedEvents(projectId),
                    sessions: getSessions(projectId),
                    heatmapEvents: bucket.heatmapEvents,
                    recordings: listReplayMetadata(projectId),
                },
                opts
            )
        },
    })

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
                const auth = await requireIngestAuth(req, res, body)
                if (!auth.ok) return
                const projectId = resolveAuthorizedProjectId(req, res, url, body, auth)
                if (!projectId) return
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

                await runWorkflowsForRecords(projectId, batchResults, clientIp)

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
                const auth = await requireIngestAuth(req, res, body)
                if (!auth.ok) return
                const projectId = resolveAuthorizedProjectId(req, res, url, body, auth)
                if (!projectId) return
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

            if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
                const ctx = mcpRouter.resolveMcpContext(req, url)
                if (!ctx) {
                    sendJson(res, 404, {
                        ok: false,
                        error: 'MCP route not found. Available routes: /mcp, /mcp/projects, /mcp/surveys, /mcp/analytics',
                    })
                    return
                }
                if (!(await requireMcpOrAdminAuth(req, res))) return

                if (req.method === 'GET') {
                    const accept = String(req.headers.accept || '').toLowerCase()
                    if (accept.includes('text/event-stream')) {
                        res.setHeader('Allow', 'POST, GET')
                        sendJson(res, 405, { ok: false, error: 'SSE stream not supported on this stateless endpoint; use POST JSON-RPC.' })
                        return
                    }
                    sendJson(res, 200, mcpRouter.getDiscoveryManifest(ctx))
                    return
                }

                if (req.method === 'POST') {
                    const rpc = await readJsonBody(req)
                    const out = await mcpRouter.handleJsonRpc(rpc, ctx)
                    if (out.status === 202 || out.body === null) {
                        res.writeHead(202)
                        res.end()
                        return
                    }
                    sendJson(res, out.status, out.body)
                    return
                }

                res.setHeader('Allow', 'POST, GET')
                sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
                return
            }

            if (req.method === 'GET' && pathname === '/api/surveys/active') {
                await ensureSurveyStateLoaded()
                const appId = url.searchParams.get('app_id') || ''
                const explicitPid = resolveExplicitProjectId(req, url)
                sendJson(res, 200, {
                    ok: true,
                    surveys: surveyStore.getActiveSurveys(appId, explicitPid),
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/surveys/responses') {
                const body = await readJsonBody(req)
                const auth = await requireIngestAuth(req, res, body)
                if (!auth.ok) return
                const projectId = resolveAuthorizedProjectId(req, res, url, body, auth)
                if (!projectId) return
                await ensureSurveyStateLoaded()
                try {
                    const submitInput =
                        auth.mode === 'project_key' && !body.app_id && !body.survey_id
                            ? { ...body, app_id: auth.project.app_id, project_id: projectId }
                            : { ...body, project_id: projectId }
                    const { demand, survey } = surveyStore.submitResponse(submitInput)
                    persistSurveyStateAsync()
                    // Emit standard PostHog $survey_sent event into analytics stream
                    const surveyEventResults = ingestRawEvents(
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
                        { now: new Date(), clientIp, projectId }
                    )
                    await runWorkflowsForRecords(projectId, surveyEventResults, clientIp)
                    sendJson(res, 201, { ok: true, project_id: projectId, demand, survey })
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

                const surveyExplicitPid = resolveExplicitProjectId(req, url)

                if (req.method === 'GET' && pathname === '/api/surveys/apps') {
                    sendJson(res, 200, { ok: true, apps: surveyStore.listApps({ project_id: surveyExplicitPid }) })
                    return
                }

                if (req.method === 'GET' && pathname === '/api/surveys') {
                    sendJson(res, 200, {
                        ok: true,
                        surveys: surveyStore.listSurveys({
                            app_id: url.searchParams.get('app_id') || '',
                            status: url.searchParams.get('status') || '',
                            project_id: surveyExplicitPid,
                        }),
                        apps: surveyStore.listApps({ project_id: surveyExplicitPid }),
                    })
                    return
                }

                if (req.method === 'POST' && pathname === '/api/surveys') {
                    const body = await readJsonBody(req)
                    try {
                        const targetPid = resolveProjectId(req, url, body)
                        const survey = surveyStore.createSurvey({ ...body, project_id: targetPid })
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
                            project_id: surveyExplicitPid,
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
                        return {
                            ...p,
                            ...getProjectStats(p.id, { create: false }),
                        }
                    })
                    sendJson(res, 200, { ok: true, projects: list })
                    return
                }

                if (req.method === 'POST' && pathname === '/api/projects') {
                    const body = await readJsonBody(req)
                    try {
                        const { project, api_key } = projectStore.createProjectWithKey(body)
                        getBucket(project.id)
                        persistProjectStateAsync()
                        sendJson(res, 201, { ok: true, project, api_key })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const rotateKeyMatch = pathname.match(/^\/api\/projects\/([^/]+)\/rotate-key$/)
                if (req.method === 'POST' && rotateKeyMatch) {
                    const pid = decodeURIComponent(rotateKeyMatch[1])
                    try {
                        const { project, api_key } = projectStore.rotateProjectKey(pid)
                        persistProjectStateAsync()
                        sendJson(res, 200, { ok: true, project, api_key })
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
                    if (req.method === 'GET') {
                        const project = projectStore.getProject(pid)
                        if (!project) {
                            sendJson(res, 404, { ok: false, error: `Project not found: ${pid}` })
                            return
                        }
                        sendJson(res, 200, {
                            ok: true,
                            project: {
                                ...project,
                                ...getProjectStats(pid, { create: false }),
                            },
                        })
                        return
                    }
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
                            peopleStore.resetProject(pid)
                            workflowStore.deleteByProject(pid)
                            surveyStore.deleteByProject(pid)
                            persistProjectStateAsync()
                            persistPeopleStateAsync()
                            persistWorkflowStateAsync()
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

            if (req.method === 'GET' && pathname === '/api/product-analytics') {
                await ensurePeopleStateLoaded()
                const projectId = resolveProjectId(req, url)
                const data = computeProductAnalytics({
                    events: getProcessedEvents(projectId),
                    sessions: getSessions(projectId),
                    people: peopleStore.listPeople(projectId, { limit: 500 }).people,
                })
                sendJson(res, 200, { ok: true, project_id: projectId, data })
                return
            }

            if (req.method === 'POST' && pathname === '/api/product-analytics/query') {
                await ensurePeopleStateLoaded()
                const body = await readJsonBody(req).catch(() => ({}))
                const projectId = resolveProjectId(req, url, body)
                const data = computeProductAnalytics(
                    {
                        events: getProcessedEvents(projectId),
                        sessions: getSessions(projectId),
                        people: peopleStore.listPeople(projectId, { limit: 500 }).people,
                    },
                    body
                )
                sendJson(res, 200, { ok: true, project_id: projectId, data })
                return
            }

            if (req.method === 'GET' && pathname === '/api/marketing-analytics') {
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                const goalEvent = url.searchParams.get('goal_event') || 'signup_completed'
                const attributionModel = url.searchParams.get('attribution') || 'last_touch'
                const defaultConversionValue = Number(url.searchParams.get('conversion_value') || 99)
                const data = computeMarketingAnalytics(
                    {
                        events: getProcessedEvents(projectId),
                        sessions: getSessions(projectId),
                        campaignCosts: bucket.campaignCosts,
                    },
                    { goalEvent, attributionModel, defaultConversionValue }
                )
                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    data,
                    campaignCosts: bucket.campaignCosts,
                })
                return
            }

            if (req.method === 'POST' && pathname === '/api/marketing-analytics/campaigns') {
                const body = await readJsonBody(req)
                const projectId = resolveProjectId(req, url, body)
                const bucket = getBucket(projectId)
                const campaignName = String(body.campaign || '').trim()
                if (!campaignName) {
                    sendJson(res, 400, { ok: false, error: 'Campaign name is required' })
                    return
                }
                const entry = {
                    id: String(body.id || `cmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
                    project_id: projectId,
                    campaign: campaignName,
                    source: String(body.source || '').trim(),
                    medium: String(body.medium || 'cpc').trim(),
                    platform: String(body.platform || 'Google Ads').trim(),
                    channelType: String(body.channelType || 'Paid Search').trim(),
                    cost: Math.max(0, Number(body.cost) || 0),
                    impressions: Math.max(0, Math.floor(Number(body.impressions) || 0)),
                    clicks: Math.max(0, Math.floor(Number(body.clicks) || 0)),
                    updated_at: new Date().toISOString(),
                }
                const idx = bucket.campaignCosts.findIndex(
                    (c) => c.id === entry.id || c.campaign.toLowerCase() === entry.campaign.toLowerCase()
                )
                if (idx >= 0) bucket.campaignCosts[idx] = entry
                else bucket.campaignCosts.push(entry)
                sendJson(res, 201, { ok: true, project_id: projectId, campaignCost: entry, campaignCosts: bucket.campaignCosts })
                return
            }

            const mktCmpMatch = pathname.match(/^\/api\/marketing-analytics\/campaigns\/([^/]+)$/)
            if (req.method === 'DELETE' && mktCmpMatch) {
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                const targetId = decodeURIComponent(mktCmpMatch[1])
                bucket.campaignCosts = bucket.campaignCosts.filter((c) => c.id !== targetId)
                sendJson(res, 200, { ok: true, project_id: projectId, deleted: targetId })
                return
            }

            if (req.method === 'GET' && pathname === '/api/events') {
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                const sessions = getSessions(projectId)
                const sessionChannelMap = new Map(sessions.map((s) => [s.session_id, s.$channel_type || 'Unknown']))

                const eventFilter = (url.searchParams.get('event') || '').trim()
                const search = (url.searchParams.get('search') || '').trim().toLowerCase()
                const distinctId = (url.searchParams.get('distinct_id') || '').trim()
                const channel = (url.searchParams.get('channel') || '').trim()
                const pathnameFilter = (url.searchParams.get('pathname') || '').trim()
                const propKey = (url.searchParams.get('prop_key') || '').trim()
                const propVal = (url.searchParams.get('prop_val') || '').trim().toLowerCase()
                const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 200)))

                const eventNames = new Set()
                const paths = new Set()
                const filtered = []

                for (let i = bucket.records.length - 1; i >= 0; i -= 1) {
                    const rec = bucket.records[i]
                    const ev = rec.result?.event || rec.rawEvent || {}
                    const props = ev.properties || {}
                    const evName = String(ev.event || '')
                    const evPath = String(props.$pathname || '')
                    const sid = props.$session_id
                    const evChannel = String(
                        rec.result?.channelClassification?.channelType ||
                            (sid && sessionChannelMap.get(sid)) ||
                            ''
                    )
                    if (evName) eventNames.add(evName)
                    if (evPath) paths.add(evPath)

                    if (eventFilter && eventFilter !== 'ALL' && evName !== eventFilter) continue
                    if (distinctId && String(ev.distinct_id || '') !== distinctId) continue
                    if (channel && channel !== 'ALL' && evChannel !== channel) continue
                    if (pathnameFilter && pathnameFilter !== 'ALL' && evPath !== pathnameFilter) continue
                    if (propKey) {
                        const actual = props[propKey] ?? ev.person_properties?.[propKey]
                        if (actual === undefined || actual === null) continue
                        if (propVal && !String(actual).toLowerCase().includes(propVal)) continue
                    }
                    if (search) {
                        const hay = `${evName} ${ev.distinct_id || ''} ${evPath} ${evChannel} ${JSON.stringify(props)}`.toLowerCase()
                        if (!hay.includes(search)) continue
                    }

                    filtered.push({ ...rec, channel_type: evChannel })
                    if (filtered.length >= limit) break
                }

                sendJson(res, 200, {
                    ok: true,
                    project_id: projectId,
                    total: bucket.records.length,
                    events: filtered,
                    availableEvents: Array.from(eventNames).sort(),
                    availablePaths: Array.from(paths).sort(),
                    availableChannels: Array.from(new Set(sessions.map((s) => s.$channel_type).filter(Boolean))).sort(),
                })
                return
            }

            if (req.method === 'GET' && pathname === '/api/heatmaps') {
                const projectId = resolveProjectId(req, url)
                const bucket = getBucket(projectId)
                const data = computeHeatmapAnalytics(
                    {
                        events: getProcessedEvents(projectId),
                        heatmapEvents: bucket.heatmapEvents,
                    },
                    {
                        pathname: url.searchParams.get('pathname') || 'ALL',
                        typeFilter: url.searchParams.get('type') || 'ALL',
                        deviceFilter: url.searchParams.get('device') || 'ALL',
                    }
                )
                sendJson(res, 200, { ok: true, project_id: projectId, data })
                return
            }

            if (pathname === '/api/people' || pathname.startsWith('/api/people/')) {
                await ensurePeopleStateLoaded()
                if (req.method === 'GET' && pathname === '/api/people') {
                    const projectId = resolveProjectId(req, url)
                    const out = peopleStore.listPeople(projectId, {
                        search: url.searchParams.get('search') || '',
                        filter: url.searchParams.get('filter') || 'all',
                        limit: Number(url.searchParams.get('limit') || 100),
                        offset: Number(url.searchParams.get('offset') || 0),
                    })
                    sendJson(res, 200, { ok: true, project_id: projectId, ...out })
                    return
                }

                if (req.method === 'POST' && pathname === '/api/people') {
                    const body = await readJsonBody(req)
                    const projectId = resolveProjectId(req, url, body)
                    try {
                        const person = peopleStore.upsertPerson(projectId, body)
                        persistPeopleStateAsync()
                        sendJson(res, 201, { ok: true, project_id: projectId, person })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const personMatch = pathname.match(/^\/api\/people\/([^/]+)$/)
                if (personMatch) {
                    const projectId = resolveProjectId(req, url)
                    const personKey = decodeURIComponent(personMatch[1])
                    if (req.method === 'GET') {
                        const person = peopleStore.getPerson(projectId, personKey)
                        if (!person) {
                            sendJson(res, 404, { ok: false, error: `Person not found: ${personKey}` })
                            return
                        }
                        const bucket = getBucket(projectId)
                        const idSet = new Set(person.distinct_ids || [person.primary_distinct_id])
                        const personEvents = bucket.records
                            .filter((r) => idSet.has(String(r.result?.event?.distinct_id || r.rawEvent?.distinct_id || '')))
                            .reverse()
                            .slice(0, 100)
                        const personSessionSet = new Set(person.session_ids || [])
                        const personSessions = getSessions(projectId).filter((s) => personSessionSet.has(s.session_id))
                        const personRecordings = listReplayMetadata(projectId).filter(
                            (rec) => idSet.has(String(rec.distinct_id || '')) || personSessionSet.has(rec.session_id)
                        )
                        sendJson(res, 200, {
                            ok: true,
                            project_id: projectId,
                            person,
                            events: personEvents,
                            sessions: personSessions,
                            recordings: personRecordings,
                        })
                        return
                    }
                    if (req.method === 'PATCH') {
                        const body = await readJsonBody(req)
                        try {
                            const person = peopleStore.updatePersonProperties(projectId, personKey, body)
                            persistPeopleStateAsync()
                            sendJson(res, 200, { ok: true, project_id: projectId, person })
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
                            const out = peopleStore.deletePerson(projectId, personKey)
                            persistPeopleStateAsync()
                            sendJson(res, 200, { ok: true, project_id: projectId, ...out })
                        } catch (err) {
                            sendJson(res, mapStoreErrorStatus(err), {
                                ok: false,
                                error: err instanceof Error ? err.message : String(err),
                            })
                        }
                        return
                    }
                }
            }

            if (pathname === '/api/workflows' || pathname.startsWith('/api/workflows/')) {
                await Promise.all([ensureWorkflowStateLoaded(), ensurePeopleStateLoaded(), ensureSurveyStateLoaded()])
                const projectId = resolveProjectId(req, url)

                if (req.method === 'GET' && pathname === '/api/workflows/templates') {
                    sendJson(res, 200, { ok: true, templates: workflowStore.listTemplates() })
                    return
                }
                if (req.method === 'GET' && pathname === '/api/workflows/runs') {
                    sendJson(res, 200, {
                        ok: true,
                        project_id: projectId,
                        runs: workflowStore.listRuns(projectId, {
                            workflow_id: url.searchParams.get('workflow_id') || '',
                            limit: Number(url.searchParams.get('limit') || 50),
                        }),
                    })
                    return
                }
                if (req.method === 'GET' && pathname === '/api/workflows') {
                    sendJson(res, 200, {
                        ok: true,
                        project_id: projectId,
                        workflows: workflowStore.listWorkflows(projectId),
                        runs: workflowStore.listRuns(projectId, { limit: 20 }),
                        templates: workflowStore.listTemplates(),
                    })
                    return
                }
                if (req.method === 'POST' && pathname === '/api/workflows') {
                    const body = await readJsonBody(req)
                    const targetPid = resolveProjectId(req, url, body)
                    try {
                        const workflow = workflowStore.createWorkflow(targetPid, body)
                        persistWorkflowStateAsync()
                        sendJson(res, 201, { ok: true, project_id: targetPid, workflow })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const wfTestMatch = pathname.match(/^\/api\/workflows\/([^/]+)\/test$/)
                if (req.method === 'POST' && wfTestMatch) {
                    const body = await readJsonBody(req).catch(() => ({}))
                    const targetPid = resolveProjectId(req, url, body)
                    const wfId = decodeURIComponent(wfTestMatch[1])
                    try {
                        const run = await workflowStore.testWorkflow(
                            targetPid,
                            wfId,
                            body.sample_event || body,
                            createWorkflowRuntimeHooks(clientIp)
                        )
                        persistWorkflowStateAsync()
                        sendJson(res, 200, { ok: true, project_id: targetPid, run })
                    } catch (err) {
                        sendJson(res, mapStoreErrorStatus(err), {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                        })
                    }
                    return
                }

                const wfMatch = pathname.match(/^\/api\/workflows\/([^/]+)$/)
                if (wfMatch) {
                    const wfId = decodeURIComponent(wfMatch[1])
                    if (req.method === 'GET') {
                        const workflow = workflowStore.getWorkflow(projectId, wfId)
                        if (!workflow) {
                            sendJson(res, 404, { ok: false, error: `Workflow not found: ${wfId}` })
                            return
                        }
                        sendJson(res, 200, {
                            ok: true,
                            project_id: projectId,
                            workflow,
                            runs: workflowStore.listRuns(projectId, { workflow_id: wfId, limit: 30 }),
                        })
                        return
                    }
                    if (req.method === 'PATCH') {
                        const body = await readJsonBody(req)
                        const targetPid = resolveProjectId(req, url, body)
                        try {
                            const workflow = workflowStore.updateWorkflow(targetPid, wfId, body)
                            persistWorkflowStateAsync()
                            sendJson(res, 200, { ok: true, project_id: targetPid, workflow })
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
                            const out = workflowStore.deleteWorkflow(projectId, wfId)
                            persistWorkflowStateAsync()
                            sendJson(res, 200, { ok: true, project_id: projectId, ...out })
                        } catch (err) {
                            sendJson(res, mapStoreErrorStatus(err), {
                                ok: false,
                                error: err instanceof Error ? err.message : String(err),
                            })
                        }
                        return
                    }
                }
            }

            if (req.method === 'POST' && pathname === '/api/demo/seed') {
                const seedBody = await readJsonBody(req).catch(() => ({}))
                const projectId = resolveProjectId(req, url, seedBody)
                const nowMs = Date.now()
                const seedProfiles = [
                    {
                        sid: '0193a100-0001-7000-8000-000000000001',
                        uid: 'seed_user_1',
                        name: 'Lin Wei',
                        email: 'linwei@acme.io',
                        company: 'Acme Corp',
                        plan: 'pro',
                        revenue: 199,
                        url: 'https://demo.cloudnote.app/?utm_source=google&utm_medium=cpc&utm_campaign=cloudnote_search_q4&gclid=gc_seed_1',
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
                        name: 'Chen Min',
                        email: 'chenmin@nova.ai',
                        company: 'Nova Labs',
                        plan: 'pro',
                        revenue: 149,
                        url: 'https://demo.cloudnote.app/?utm_source=chatgpt.com&utm_campaign=ai_discovery',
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
                        name: 'Zhang Yu',
                        email: 'zhangyu@studio.dev',
                        company: 'Pixel Studio',
                        plan: 'free',
                        url: 'https://demo.cloudnote.app/?utm_campaign=ai_discovery',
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
                        uid: 'anon_seed_4',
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
                        name: 'Sara Kim',
                        email: 'sara@orbit.co',
                        company: 'Orbit Co',
                        plan: 'starter',
                        revenue: 79,
                        url: 'https://demo.cloudnote.app/?utm_source=weekly_digest&utm_medium=email&utm_campaign=weekly_digest_jan',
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
                        uid: 'anon_seed_6',
                        url: 'https://demo.cloudnote.app/?fbclid=fb_seed_99&utm_campaign=winter_social_promo',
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
                        name: 'Alex Zhou',
                        email: 'alex@cloud.dev',
                        company: 'CloudDev',
                        plan: 'free',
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
                        name: 'Maya Patel',
                        email: 'maya@hnbuilder.io',
                        company: 'BuilderHQ',
                        plan: 'pro',
                        revenue: 199,
                        url: 'https://demo.cloudnote.app/?utm_campaign=hn_launch',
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
                                plan: p.plan || 'pro',
                                revenue: p.revenue || 99,
                            },
                        })
                    }
                    if (p.email) {
                        rawSeedEvents.push({
                            event: '$identify',
                            distinct_id: p.uid,
                            timestamp: new Date(baseTs + p.steps.length * 14 * 1000 + 3000).toISOString(),
                            properties: {
                                $session_id: p.sid,
                                $set: {
                                    email: p.email,
                                    name: p.name,
                                    company: p.company,
                                    plan: p.plan || 'free',
                                },
                            },
                        })
                    }
                }

                const seedResults = ingestRawEvents(rawSeedEvents, { now: new Date(nowMs), clientIp: '198.51.100.24', projectId })
                const seedBucket = getBucket(projectId)
                if (seedBucket.campaignCosts.length === 0) {
                    seedBucket.campaignCosts.push(
                        {
                            id: 'cmp_seed_google',
                            project_id: projectId,
                            campaign: 'cloudnote_search_q4',
                            source: 'google',
                            medium: 'cpc',
                            platform: 'Google Ads',
                            channelType: 'Paid Search',
                            cost: 180,
                            impressions: 12400,
                            clicks: 360,
                            updated_at: new Date(nowMs).toISOString(),
                        },
                        {
                            id: 'cmp_seed_meta',
                            project_id: projectId,
                            campaign: 'winter_social_promo',
                            source: 'meta',
                            medium: 'paid_social',
                            platform: 'Meta Ads',
                            channelType: 'Paid Social',
                            cost: 95,
                            impressions: 18600,
                            clicks: 245,
                            updated_at: new Date(nowMs).toISOString(),
                        },
                        {
                            id: 'cmp_seed_email',
                            project_id: projectId,
                            campaign: 'weekly_digest_jan',
                            source: 'weekly_digest',
                            medium: 'email',
                            platform: 'Email',
                            channelType: 'Email',
                            cost: 30,
                            impressions: 4200,
                            clicks: 310,
                            updated_at: new Date(nowMs).toISOString(),
                        }
                    )
                }
                await runWorkflowsForRecords(projectId, seedResults, '198.51.100.24')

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
                bucket.campaignCosts = []
                bucket.replayRawBySession.clear()
                bucket.replayBlocksBySession.clear()
                peopleStore.resetProject(projectId)
                workflowStore.resetRuns(projectId)
                persistPeopleStateAsync()
                persistWorkflowStateAsync()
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
    server.peopleStore = peopleStore
    server.workflowStore = workflowStore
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
