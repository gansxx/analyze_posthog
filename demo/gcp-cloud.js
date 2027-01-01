import { execFile } from 'node:child_process'
import { createSign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'

import { processWebAnalyticsEvent } from '../src/index.js'

const execFileAsync = promisify(execFile)

const METADATA_TOKEN_URL =
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token'

function base64UrlEncode(input) {
    const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input
    return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function execCommand(cmd, args) {
    return execFileAsync(cmd, args, { timeout: 8000, windowsHide: true })
}

export function createGcpCloudManager(initialOverrides = {}) {
    const config = {
        enabled:
            initialOverrides.enabled ??
            (process.env.GCP_CLOUD_ENABLED === 'true' || Boolean(process.env.GCS_BUCKET)),
        projectId:
            initialOverrides.projectId ??
            process.env.GCP_PROJECT_ID ??
            process.env.GOOGLE_CLOUD_PROJECT ??
            'gen-lang-client-0768696808',
        region: initialOverrides.region ?? process.env.GCP_REGION ?? 'us-central1',
        gcsBucket: initialOverrides.gcsBucket ?? process.env.GCS_BUCKET ?? '',
        gcsEventsPrefix: initialOverrides.gcsEventsPrefix ?? process.env.GCS_EVENTS_PREFIX ?? 'events',
        gcsReplayPrefix: initialOverrides.gcsReplayPrefix ?? process.env.GCS_REPLAY_PREFIX ?? 'replays',
        bqDataset: initialOverrides.bqDataset ?? process.env.BQ_DATASET ?? 'posthog_analytics',
        bqTable: initialOverrides.bqTable ?? process.env.BQ_TABLE ?? 'events',
        flushBatchSize: Number(
            initialOverrides.flushBatchSize ?? process.env.CLOUD_FLUSH_BATCH_SIZE ?? 20
        ),
        flushIntervalMs: Number(
            initialOverrides.flushIntervalMs ?? process.env.CLOUD_FLUSH_INTERVAL_MS ?? 30000
        ),
        autoFlush:
            initialOverrides.autoFlush ??
            (process.env.CLOUD_AUTO_FLUSH ? process.env.CLOUD_AUTO_FLUSH !== 'false' : true),
    }

    const runtime = {
        authSource: 'uninitialized',
        cachedToken: null,
        cachedTokenExpiresAt: 0,
        pendingEvents: [],
        dirtyReplaySessions: new Set(),
        flushedGcsEventUris: [],
        lastFlushAt: null,
        lastFlushError: null,
        lastBqLoadJobId: null,
        lastBqLoadAt: null,
        totalFlushedEvents: 0,
        totalFlushedReplays: 0,
    }

    function getConfig() {
        return { ...config }
    }

    function updateConfig(patch = {}) {
        if (typeof patch.enabled === 'boolean') config.enabled = patch.enabled
        if (typeof patch.projectId === 'string' && patch.projectId.trim()) {
            config.projectId = patch.projectId.trim()
        }
        if (typeof patch.region === 'string' && patch.region.trim()) {
            config.region = patch.region.trim()
        }
        if (typeof patch.gcsBucket === 'string') {
            config.gcsBucket = patch.gcsBucket.trim().replace(/^gs:\/\//, '').replace(/\/+$/, '')
        }
        if (typeof patch.gcsEventsPrefix === 'string' && patch.gcsEventsPrefix.trim()) {
            config.gcsEventsPrefix = patch.gcsEventsPrefix.trim().replace(/^\/+|\/+$/g, '')
        }
        if (typeof patch.gcsReplayPrefix === 'string' && patch.gcsReplayPrefix.trim()) {
            config.gcsReplayPrefix = patch.gcsReplayPrefix.trim().replace(/^\/+|\/+$/g, '')
        }
        if (typeof patch.bqDataset === 'string' && patch.bqDataset.trim()) {
            config.bqDataset = patch.bqDataset.trim()
        }
        if (typeof patch.bqTable === 'string' && patch.bqTable.trim()) {
            config.bqTable = patch.bqTable.trim()
        }
        if (patch.flushBatchSize !== undefined) {
            const n = Number(patch.flushBatchSize)
            if (Number.isFinite(n) && n >= 1 && n <= 5000) {
                config.flushBatchSize = Math.floor(n)
            }
        }
        if (patch.flushIntervalMs !== undefined) {
            const ms = Number(patch.flushIntervalMs)
            if (Number.isFinite(ms) && ms >= 1000 && ms <= 3600000) {
                config.flushIntervalMs = Math.floor(ms)
            }
        }
        if (typeof patch.autoFlush === 'boolean') {
            config.autoFlush = patch.autoFlush
        }
        return getConfig()
    }

    function getStatus() {
        return {
            config: getConfig(),
            runtime: {
                authSource: runtime.authSource,
                pendingEventCount: runtime.pendingEvents.length,
                dirtyReplayCount: runtime.dirtyReplaySessions.size,
                unloadedGcsUriCount: runtime.flushedGcsEventUris.length,
                lastFlushAt: runtime.lastFlushAt,
                lastFlushError: runtime.lastFlushError,
                lastBqLoadJobId: runtime.lastBqLoadJobId,
                lastBqLoadAt: runtime.lastBqLoadAt,
                totalFlushedEvents: runtime.totalFlushedEvents,
                totalFlushedReplays: runtime.totalFlushedReplays,
            },
        }
    }

    async function getAccessToken() {
        const now = Date.now()
        if (runtime.cachedToken && now < runtime.cachedTokenExpiresAt - 60_000) {
            return { token: runtime.cachedToken, source: runtime.authSource }
        }

        if (process.env.GCP_ACCESS_TOKEN) {
            runtime.cachedToken = process.env.GCP_ACCESS_TOKEN.trim()
            runtime.cachedTokenExpiresAt = now + 30 * 60_000
            runtime.authSource = 'env-token'
            return { token: runtime.cachedToken, source: runtime.authSource }
        }

        const saJson =
            process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ||
            (process.env.GOOGLE_APPLICATION_CREDENTIALS
                ? readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8')
                : null)
        if (saJson) {
            const sa = JSON.parse(saJson)
            const iat = Math.floor(now / 1000)
            const exp = iat + 3600
            const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
            const payload = base64UrlEncode(
                JSON.stringify({
                    iss: sa.client_email,
                    scope: 'https://www.googleapis.com/auth/cloud-platform',
                    aud: OAUTH_TOKEN_URL,
                    iat,
                    exp,
                })
            )
            const signer = createSign('RSA-SHA256')
            signer.update(`${header}.${payload}`)
            const sig = base64UrlEncode(signer.sign(sa.private_key))
            const assertion = `${header}.${payload}.${sig}`
            const resp = await fetch(OAUTH_TOKEN_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(assertion)}`,
            })
            if (!resp.ok) {
                throw new Error(`Service account token exchange failed: ${resp.status} ${await resp.text()}`)
            }
            const data = await resp.json()
            runtime.cachedToken = data.access_token
            runtime.cachedTokenExpiresAt = now + (data.expires_in || 3600) * 1000
            runtime.authSource = 'service-account'
            return { token: runtime.cachedToken, source: runtime.authSource }
        }

        // Cloud Run / GCE Metadata Server
        try {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), 1500)
            const resp = await fetch(METADATA_TOKEN_URL, {
                headers: { 'Metadata-Flavor': 'Google' },
                signal: controller.signal,
            })
            clearTimeout(timer)
            if (resp.ok) {
                const data = await resp.json()
                runtime.cachedToken = data.access_token
                runtime.cachedTokenExpiresAt = now + (data.expires_in || 3600) * 1000
                runtime.authSource = 'metadata-server'
                return { token: runtime.cachedToken, source: runtime.authSource }
            }
        } catch {
            // Not running on GCP metadata environment; fall back to local gcloud CLI if available
        }

        const gcloudCandidates = [
            'gcloud',
            'D:\\non_tool\\google_cloud\\google-cloud-sdk\\bin\\gcloud.cmd',
        ]
        for (const bin of gcloudCandidates) {
            try {
                const { stdout } = await execCommand(bin, ['auth', 'print-access-token'])
                const token = stdout.trim()
                if (token) {
                    runtime.cachedToken = token
                    runtime.cachedTokenExpiresAt = now + 30 * 60_000
                    runtime.authSource = 'gcloud-cli'
                    return { token: runtime.cachedToken, source: runtime.authSource }
                }
            } catch {
                // try next candidate
            }
        }

        throw new Error(
            'Unable to obtain GCP access token (checked env, service-account, metadata-server, and gcloud CLI)'
        )
    }

    async function gcpFetch(url, options = {}) {
        const { token } = await getAccessToken()
        const headers = {
            Authorization: `Bearer ${token}`,
            ...(options.headers || {}),
        }
        const resp = await fetch(url, { ...options, headers })
        const text = await resp.text()
        let json = null
        try {
            json = text ? JSON.parse(text) : null
        } catch {
            json = { raw: text }
        }
        if (!resp.ok) {
            const msg = json?.error?.message || text || `HTTP ${resp.status}`
            throw new Error(`GCP API ${resp.status}: ${msg}`)
        }
        return json
    }

    function toBigQueryRow(processedEvent) {
        return {
            uuid: processedEvent.uuid || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            event: String(processedEvent.event || ''),
            distinct_id: String(processedEvent.distinct_id || ''),
            session_id: processedEvent.properties?.$session_id || null,
            timestamp: processedEvent.timestamp || new Date().toISOString(),
            channel_type: processedEvent.properties?.$channel_type || null,
            pathname: processedEvent.properties?.$pathname || null,
            host: processedEvent.properties?.$host || null,
            properties_json: JSON.stringify({
                ...(processedEvent.properties || {}),
                $project_id: String(processedEvent.project_id ?? '1'),
            }),
        }
    }

    async function uploadGcsObject(objectName, buffer, contentType = 'application/octet-stream') {
        if (!config.gcsBucket) {
            throw new Error('gcsBucket is not configured')
        }
        const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
            config.gcsBucket
        )}/o?uploadType=media&name=${encodeURIComponent(objectName)}`
        return gcpFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': contentType },
            body: buffer,
        })
    }

    async function checkGcsBucket() {
        if (!config.gcsBucket) {
            throw new Error('gcsBucket is not configured')
        }
        const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(config.gcsBucket)}`
        return gcpFetch(url)
    }

    async function ensureBigQueryTable() {
        const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(
            config.projectId
        )}/datasets/${encodeURIComponent(config.bqDataset)}`
        try {
            await gcpFetch(base)
        } catch {
            await gcpFetch(
                `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(
                    config.projectId
                )}/datasets`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        datasetReference: {
                            projectId: config.projectId,
                            datasetId: config.bqDataset,
                        },
                        location: config.region,
                    }),
                }
            )
        }

        const tableUrl = `${base}/tables/${encodeURIComponent(config.bqTable)}`
        try {
            return await gcpFetch(tableUrl)
        } catch {
            return await gcpFetch(`${base}/tables`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    tableReference: {
                        projectId: config.projectId,
                        datasetId: config.bqDataset,
                        tableId: config.bqTable,
                    },
                    timePartitioning: {
                        type: 'DAY',
                        field: 'timestamp',
                        expirationMs: String(90 * 24 * 60 * 60 * 1000),
                    },
                    clustering: {
                        fields: ['channel_type', 'event'],
                    },
                    schema: {
                        fields: [
                            { name: 'uuid', type: 'STRING', mode: 'REQUIRED' },
                            { name: 'event', type: 'STRING', mode: 'REQUIRED' },
                            { name: 'distinct_id', type: 'STRING', mode: 'REQUIRED' },
                            { name: 'session_id', type: 'STRING', mode: 'NULLABLE' },
                            { name: 'timestamp', type: 'TIMESTAMP', mode: 'REQUIRED' },
                            { name: 'channel_type', type: 'STRING', mode: 'NULLABLE' },
                            { name: 'pathname', type: 'STRING', mode: 'NULLABLE' },
                            { name: 'host', type: 'STRING', mode: 'NULLABLE' },
                            { name: 'properties_json', type: 'STRING', mode: 'NULLABLE' },
                        ],
                    },
                }),
            })
        }
    }

    async function loadGcsToBigQuery(sourceUris, { wait = false } = {}) {
        if (!sourceUris || sourceUris.length === 0) {
            return { skipped: true, reason: 'No pending GCS event URIs to load' }
        }
        await ensureBigQueryTable()
        const jobsUrl = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(
            config.projectId
        )}/jobs`
        const job = await gcpFetch(jobsUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                configuration: {
                    load: {
                        sourceUris,
                        sourceFormat: 'NEWLINE_DELIMITED_JSON',
                        destinationTable: {
                            projectId: config.projectId,
                            datasetId: config.bqDataset,
                            tableId: config.bqTable,
                        },
                        writeDisposition: 'WRITE_APPEND',
                        createDisposition: 'CREATE_IF_NEEDED',
                    },
                },
            }),
        })

        const jobId = job.jobReference?.jobId
        runtime.lastBqLoadJobId = jobId || null
        runtime.lastBqLoadAt = new Date().toISOString()

        if (!wait || !jobId) {
            return { jobId, status: job.status?.state || 'RUNNING', sourceUris }
        }

        const jobUrl = `${jobsUrl}/${encodeURIComponent(jobId)}?location=${encodeURIComponent(
            job.jobReference?.location || config.region
        )}`
        for (let i = 0; i < 20; i++) {
            const current = await gcpFetch(jobUrl)
            if (current.status?.state === 'DONE') {
                if (current.status?.errorResult) {
                    throw new Error(`BigQuery load failed: ${current.status.errorResult.message}`)
                }
                return {
                    jobId,
                    status: 'DONE',
                    outputRows: current.statistics?.load?.outputRows || '0',
                    inputFileBytes: current.statistics?.load?.inputFileBytes || '0',
                    sourceUris,
                }
            }
            await new Promise((r) => setTimeout(r, 750))
        }
        return { jobId, status: 'PENDING_TIMEOUT', sourceUris }
    }

    async function queryBigQuerySummary() {
        const url = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(
            config.projectId
        )}/queries`
        const sql = `SELECT COUNT(*) AS total_events, COUNT(DISTINCT distinct_id) AS unique_users, COUNT(DISTINCT session_id) AS total_sessions FROM \`${config.projectId}.${config.bqDataset}.${config.bqTable}\``
        const res = await gcpFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: sql,
                useLegacySql: false,
            }),
        })
        const row = res.rows?.[0]?.f || []
        return {
            totalEvents: Number(row[0]?.v || 0),
            uniqueUsers: Number(row[1]?.v || 0),
            totalSessions: Number(row[2]?.v || 0),
            totalBytesProcessed: Number(res.totalBytesProcessed || 0),
        }
    }

    function enqueueEvents(processedEvents) {
        if (!config.enabled || !config.gcsBucket) return
        for (const ev of processedEvents) {
            if (ev) runtime.pendingEvents.push(toBigQueryRow(ev))
        }
    }

    function markReplayDirty(sessionId) {
        if (!config.enabled || !config.gcsBucket || !sessionId) return
        runtime.dirtyReplaySessions.add(sessionId)
    }

    async function flush(replayBlocksBySession = new Map()) {
        if (!config.gcsBucket) {
            return { skipped: true, reason: 'gcsBucket not configured' }
        }

        const eventsToFlush = runtime.pendingEvents.splice(0, runtime.pendingEvents.length)
        const replayIdsToFlush = Array.from(runtime.dirtyReplaySessions)
        runtime.dirtyReplaySessions.clear()

        if (eventsToFlush.length === 0 && replayIdsToFlush.length === 0) {
            return { skipped: true, reason: 'Nothing to flush' }
        }

        const now = new Date()
        const datePartition = now.toISOString().slice(0, 10)
        const uploadedObjects = []

        try {
            if (eventsToFlush.length > 0) {
                const ndjson = eventsToFlush.map((row) => JSON.stringify(row)).join('\n') + '\n'
                const gz = gzipSync(Buffer.from(ndjson, 'utf8'))
                const objectName = `${config.gcsEventsPrefix}/dt=${datePartition}/events_${now.getTime()}_${Math.random()
                    .toString(36)
                    .slice(2, 7)}.jsonl.gz`
                await uploadGcsObject(objectName, gz, 'application/gzip')
                const gsUri = `gs://${config.gcsBucket}/${objectName}`
                runtime.flushedGcsEventUris.push(gsUri)
                runtime.totalFlushedEvents += eventsToFlush.length
                uploadedObjects.push({ type: 'events', uri: gsUri, count: eventsToFlush.length, bytes: gz.length })
            }

            for (const sid of replayIdsToFlush) {
                const block = replayBlocksBySession.get(sid)
                if (!block?.blockBuffer) continue
                const objectName = `${config.gcsReplayPrefix}/${sid}.jsonl.br`
                await uploadGcsObject(objectName, block.blockBuffer, 'application/x-brotli')
                runtime.totalFlushedReplays += 1
                uploadedObjects.push({
                    type: 'replay',
                    uri: `gs://${config.gcsBucket}/${objectName}`,
                    bytes: block.blockBuffer.length,
                })
            }

            runtime.lastFlushAt = now.toISOString()
            runtime.lastFlushError = null
            return { ok: true, uploadedObjects }
        } catch (err) {
            // Re-queue on failure so data is not lost
            runtime.pendingEvents.unshift(...eventsToFlush)
            for (const sid of replayIdsToFlush) runtime.dirtyReplaySessions.add(sid)
            runtime.lastFlushError = err instanceof Error ? err.message : String(err)
            throw err
        }
    }

    async function triggerPendingBigQueryLoad({ wait = true } = {}) {
        const uris = runtime.flushedGcsEventUris.splice(0, runtime.flushedGcsEventUris.length)
        if (uris.length === 0) {
            const today = new Date().toISOString().slice(0, 10)
            uris.push(`gs://${config.gcsBucket}/${config.gcsEventsPrefix}/dt=${today}/*.jsonl.gz`)
        }
        try {
            return await loadGcsToBigQuery(uris, { wait })
        } catch (err) {
            // If wildcard had no files or transient failure, only restore explicit URIs
            const explicitUris = uris.filter((u) => !u.includes('*'))
            if (explicitUris.length > 0) {
                runtime.flushedGcsEventUris.unshift(...explicitUris)
            }
            throw err
        }
    }

    async function runLightweightCloudTest() {
        const steps = []
        const startedAt = Date.now()

        // Step 1: Auth
        const t1 = Date.now()
        try {
            const auth = await getAccessToken()
            steps.push({
                step: '1. GCP 认证鉴权 (OAuth2)',
                status: 'ok',
                latencyMs: Date.now() - t1,
                detail: `authSource=${auth.source}`,
            })
        } catch (err) {
            steps.push({
                step: '1. GCP 认证鉴权 (OAuth2)',
                status: 'error',
                latencyMs: Date.now() - t1,
                detail: err instanceof Error ? err.message : String(err),
            })
            return { ok: false, totalLatencyMs: Date.now() - startedAt, steps }
        }

        // Step 2: Check GCS Bucket & write synthetic test event
        const t2 = Date.now()
        let testGsUri = ''
        try {
            const bucketInfo = await checkGcsBucket()
            const synthetic = processWebAnalyticsEvent(
                {
                    event: '$pageview',
                    distinct_id: `cloud_test_${Date.now()}`,
                    timestamp: new Date().toISOString(),
                    properties: {
                        $current_url: 'https://demo.cloudnote.app/?utm_source=gcp_cloud_test',
                        $referrer: 'https://console.cloud.google.com/',
                        $session_id: `0193ffff-0000-7000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`,
                    },
                },
                { teamId: 1, projectId: 1, anonymizeIps: true }
            )
            const row = toBigQueryRow(synthetic.event)
            const gz = gzipSync(Buffer.from(JSON.stringify(row) + '\n', 'utf8'))
            const objectName = `${config.gcsEventsPrefix}/_cloud_test/test_${Date.now()}.jsonl.gz`
            await uploadGcsObject(objectName, gz, 'application/gzip')
            testGsUri = `gs://${config.gcsBucket}/${objectName}`
            steps.push({
                step: '2. GCS 连通性 & 压缩写入测试',
                status: 'ok',
                latencyMs: Date.now() - t2,
                detail: `location=${bucketInfo.location}, storageClass=${bucketInfo.storageClass}, uploaded=${testGsUri} (${gz.length}B)`,
            })
        } catch (err) {
            steps.push({
                step: '2. GCS 连通性 & 压缩写入测试',
                status: 'error',
                latencyMs: Date.now() - t2,
                detail: err instanceof Error ? err.message : String(err),
            })
            return { ok: false, totalLatencyMs: Date.now() - startedAt, steps }
        }

        // Step 3: BigQuery Free Batch Load from GCS
        const t3 = Date.now()
        try {
            const loadResult = await loadGcsToBigQuery([testGsUri], { wait: true })
            steps.push({
                step: '3. BigQuery 免费批量导入 (Batch Load)',
                status: 'ok',
                latencyMs: Date.now() - t3,
                detail: `jobId=${loadResult.jobId}, state=${loadResult.status}, outputRows=${loadResult.outputRows ?? 'pending'}`,
            })
        } catch (err) {
            steps.push({
                step: '3. BigQuery 免费批量导入 (Batch Load)',
                status: 'error',
                latencyMs: Date.now() - t3,
                detail: err instanceof Error ? err.message : String(err),
            })
            return { ok: false, totalLatencyMs: Date.now() - startedAt, steps }
        }

        // Step 4: BigQuery SQL Query Verification
        const t4 = Date.now()
        try {
            const summary = await queryBigQuerySummary()
            steps.push({
                step: '4. BigQuery SQL 汇总查询验证',
                status: 'ok',
                latencyMs: Date.now() - t4,
                detail: `totalEvents=${summary.totalEvents}, uniqueUsers=${summary.uniqueUsers}, totalSessions=${summary.totalSessions}, bytesProcessed=${summary.totalBytesProcessed}`,
            })
        } catch (err) {
            steps.push({
                step: '4. BigQuery SQL 汇总查询验证',
                status: 'error',
                latencyMs: Date.now() - t4,
                detail: err instanceof Error ? err.message : String(err),
            })
            return { ok: false, totalLatencyMs: Date.now() - startedAt, steps }
        }

        return {
            ok: true,
            totalLatencyMs: Date.now() - startedAt,
            steps,
        }
    }

    async function saveJsonState(objectName, payload) {
        if (!config.enabled || !config.gcsBucket) {
            return { skipped: true, reason: 'cloud disabled or gcsBucket not configured' }
        }
        const buf = Buffer.from(JSON.stringify(payload, null, 2), 'utf8')
        return uploadGcsObject(objectName, buf, 'application/json; charset=utf-8')
    }

    async function loadJsonState(objectName) {
        if (!config.enabled || !config.gcsBucket) {
            return null
        }
        const { token } = await getAccessToken()
        const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
            config.gcsBucket
        )}/o/${encodeURIComponent(objectName)}?alt=media`
        const resp = await fetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
        })
        if (resp.status === 404) return null
        if (!resp.ok) {
            throw new Error(`GCS loadJsonState ${resp.status}: ${await resp.text()}`)
        }
        return resp.json()
    }

    return {
        getConfig,
        updateConfig,
        getStatus,
        enqueueEvents,
        markReplayDirty,
        flush,
        triggerPendingBigQueryLoad,
        runLightweightCloudTest,
        saveJsonState,
        loadJsonState,
    }
}
