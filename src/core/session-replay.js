/**
 * Stateless Session Replay (rrweb) ingestion, segmentation, console log extraction,
 * JSONL block packing, and Brotli compression/decompression.
 *
 * Upstream PostHog references:
 * - nodejs/src/ingestion/pipelines/sessionreplay/rrweb-types.ts
 * - nodejs/src/ingestion/pipelines/sessionreplay/segmentation.ts
 * - nodejs/src/ingestion/pipelines/sessionreplay/sessions/session-block-recorder.ts
 * - nodejs/src/ingestion/pipelines/sessionreplay/sessions/session-console-log-recorder.ts
 * - nodejs/src/ingestion/pipelines/sessionreplay/sessions/block-compression.ts
 *
 * Decoupled from: Kafka consumer, S3 batch writer, ClickHouse metadata store, and Redis tracker.
 */

import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib'

import { normalizeSessionId } from './validation.js'

export const RRWebEventType = Object.freeze({
    DomContentLoaded: 0,
    Load: 1,
    FullSnapshot: 2,
    IncrementalSnapshot: 3,
    Meta: 4,
    Custom: 5,
    Plugin: 6,
})

export const RRWebEventSource = Object.freeze({
    Mutation: 0,
    MouseMove: 1,
    MouseInteraction: 2,
    Scroll: 3,
    ViewportResize: 4,
    Input: 5,
    TouchMove: 6,
    MediaInteraction: 7,
    StyleSheetRule: 8,
    CanvasMutation: 9,
    Font: 10,
    Log: 11,
    Drag: 12,
    StyleDeclaration: 13,
    Selection: 14,
    AdoptedStyleSheet: 15,
})

export const MouseInteractions = Object.freeze({
    MouseUp: 0,
    MouseDown: 1,
    Click: 2,
    ContextMenu: 3,
    DblClick: 4,
    Focus: 5,
    Blur: 6,
    TouchStart: 7,
    TouchMove_Departed: 8,
    TouchEnd: 9,
    TouchCancel: 10,
})

export const ConsoleLogLevel = Object.freeze({
    Info: 'info',
    Warn: 'warn',
    Error: 'error',
})

export const ACTIVITY_THRESHOLD_MS = 5000
export const MAX_URL_LENGTH = 4 * 1024 // 4KB
export const MAX_URLS_COUNT = 25

const CLICK_TYPES = new Set([
    MouseInteractions.Click,
    MouseInteractions.DblClick,
    MouseInteractions.TouchEnd,
    MouseInteractions.ContextMenu,
])

const MOUSE_ACTIVITY_SOURCES = new Set([
    RRWebEventSource.MouseInteraction,
    RRWebEventSource.MouseMove,
    RRWebEventSource.TouchMove,
])

const ACTIVE_SOURCES = new Set([
    RRWebEventSource.MouseMove,
    RRWebEventSource.MouseInteraction,
    RRWebEventSource.Scroll,
    RRWebEventSource.ViewportResize,
    RRWebEventSource.Input,
    RRWebEventSource.TouchMove,
    RRWebEventSource.MediaInteraction,
    RRWebEventSource.Drag,
])

export function isClick(event) {
    return (
        event?.type === RRWebEventType.IncrementalSnapshot &&
        event?.data?.source === RRWebEventSource.MouseInteraction &&
        CLICK_TYPES.has(event?.data?.type)
    )
}

export function isKeypress(event) {
    return (
        event?.type === RRWebEventType.IncrementalSnapshot &&
        event?.data?.source === RRWebEventSource.Input
    )
}

export function isMouseActivity(event) {
    return (
        event?.type === RRWebEventType.IncrementalSnapshot &&
        MOUSE_ACTIVITY_SOURCES.has(event?.data?.source)
    )
}

/**
 * Extracts navigation URL from Meta or Custom rrweb events, ignoring `$json_ld` custom events
 * per PostHog `rrweb-types.ts` (`hrefFrom`).
 */
export function hrefFrom(event) {
    if (event?.type === RRWebEventType.Custom && event?.data?.tag === '$json_ld') {
        return undefined
    }
    const metaHref = typeof event?.data?.href === 'string' ? event.data.href.trim() : ''
    const customHref = typeof event?.data?.payload?.href === 'string' ? event.data.payload.href.trim() : ''
    return metaHref || customHref || undefined
}

export function isActiveEvent(event) {
    return (
        event?.type === RRWebEventType.IncrementalSnapshot &&
        ACTIVE_SOURCES.has(event?.data?.source)
    )
}

export function toSegmentationEvent(event) {
    return {
        timestamp: Number(event?.timestamp) || 0,
        isActive: isActiveEvent(event),
    }
}

/**
 * Creates activity/inactivity segments using PostHog's 5000ms inactivity threshold.
 * @param {Array<{ timestamp: number, isActive: boolean }>} segmentationEvents
 */
export function createSegmentsFromSegmentationEvents(segmentationEvents) {
    const sortedEvents = [...(segmentationEvents || [])].sort((a, b) => a.timestamp - b.timestamp)
    const segments = []
    let activeSegment = null
    let lastActiveEventTimestamp = 0

    for (const event of sortedEvents) {
        let isNewSegment = !activeSegment

        if (event.isActive && !activeSegment?.isActive) {
            isNewSegment = true
        }
        if (activeSegment?.isActive && lastActiveEventTimestamp + ACTIVITY_THRESHOLD_MS < event.timestamp) {
            isNewSegment = true
        }

        lastActiveEventTimestamp = event.isActive ? event.timestamp : lastActiveEventTimestamp

        if (isNewSegment) {
            if (activeSegment) {
                segments.push(activeSegment)
            }
            activeSegment = {
                kind: 'window',
                startTimestamp: event.timestamp,
                endTimestamp: event.timestamp,
                durationMs: 0,
                isActive: event.isActive,
            }
        } else if (activeSegment) {
            activeSegment.endTimestamp = event.timestamp
            activeSegment.durationMs = Math.max(0, activeSegment.endTimestamp - activeSegment.startTimestamp)
        }
    }

    if (activeSegment) {
        segments.push(activeSegment)
    }

    return segments
}

export function activeMillisecondsFromSegmentationEvents(segmentationEvents) {
    const segments = createSegmentsFromSegmentationEvents(segmentationEvents)
    const total = segments.reduce((acc, segment) => {
        if (segment.isActive) {
            return acc + Math.max(1, segment.durationMs)
        }
        return acc
    }, 0)
    return Math.floor(total)
}

function safeConsoleLevel(rawLevel) {
    const lvl = String(rawLevel || '').toLowerCase()
    if (lvl === 'warn' || lvl === 'warning') {
        return ConsoleLogLevel.Warn
    }
    if (lvl === 'error' || lvl === 'assert') {
        return ConsoleLogLevel.Error
    }
    return ConsoleLogLevel.Info
}

function payloadToSafeString(payload) {
    if (!Array.isArray(payload)) {
        return String(payload ?? '')
    }
    return payload
        .map((item) => {
            if (typeof item === 'string') {
                return item
            }
            try {
                return JSON.stringify(item)
            } catch {
                return String(item)
            }
        })
        .join(' ')
        .slice(0, 2000)
}

/**
 * Extracts `rrweb/console@1` plugin events and computes Info/Warn/Error counts.
 */
export function extractConsoleLogsFromEvents(events, { sessionId = '', teamId = 1 } = {}) {
    const logs = []
    const seen = new Set()
    let consoleLogCount = 0
    let consoleWarnCount = 0
    let consoleErrorCount = 0

    for (const event of events || []) {
        const eventData = event?.data
        if (event?.type === RRWebEventType.Plugin && eventData?.plugin === 'rrweb/console@1') {
            const level = safeConsoleLevel(eventData?.payload?.level)
            const payload = Array.isArray(eventData?.payload?.payload) ? eventData.payload.payload : []
            const message = payloadToSafeString(payload)
            const tsMs = Number(event.timestamp) || Date.now()
            const timestamp = new Date(tsMs).toISOString()

            if (level === ConsoleLogLevel.Info) {
                consoleLogCount += 1
            } else if (level === ConsoleLogLevel.Warn) {
                consoleWarnCount += 1
            } else if (level === ConsoleLogLevel.Error) {
                consoleErrorCount += 1
            }

            const dedupKey = `${timestamp}|${level}|${message}`
            if (!seen.has(dedupKey)) {
                seen.add(dedupKey)
                logs.push({
                    team_id: teamId,
                    message,
                    level,
                    log_source: 'session_replay',
                    log_source_id: sessionId,
                    timestamp,
                    timestampMs: tsMs,
                })
            }
        }
    }

    return {
        logs,
        consoleLogCount,
        consoleWarnCount,
        consoleErrorCount,
    }
}

/**
 * Serializes `[windowId, rrwebEvent]` entries as newline-delimited JSON (JSONL),
 * matching PostHog's S3 session recording block format.
 * @param {Array<[string, Record<string, any>]>} entries
 * @returns {string}
 */
export function packSnapshotLines(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
        return ''
    }
    return entries.map(([windowId, event]) => `${JSON.stringify([windowId, event])}\n`).join('')
}

/**
 * Compresses a JSONL replay block using Brotli (matching PostHog's `block-compression.ts`).
 * @param {string | Buffer} jsonlData
 * @param {{ quality?: number }} [options]
 * @returns {Buffer}
 */
export function compressReplayBlock(jsonlData, { quality = 4 } = {}) {
    const buf = Buffer.isBuffer(jsonlData) ? jsonlData : Buffer.from(String(jsonlData || ''), 'utf8')
    return brotliCompressSync(buf, {
        params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buf.length,
        },
    })
}

/**
 * Decompresses a Brotli replay block back into `[windowId, rrwebEvent]` tuples.
 * @param {Buffer} buffer
 * @returns {Array<[string, Record<string, any>]>}
 */
export function decompressReplayBlock(buffer) {
    if (!buffer || buffer.length === 0) {
        return []
    }
    const raw = brotliDecompressSync(buffer).toString('utf8')
    const lines = raw.split('\n').filter((line) => line.trim().length > 0)
    return lines.map((line) => JSON.parse(line))
}

/**
 * Normalizes a PostHog `$snapshot` capture event into `{ sessionId, windowId, distinctId, ...events }`.
 * Accepts `$snapshot_data` as either an array of rrweb events or a single rrweb event object.
 * @param {Record<string, any>} rawSnapshotEvent
 */
export function normalizeSnapshotPayload(rawSnapshotEvent) {
    const props = rawSnapshotEvent?.properties || {}
    const sessionId = String(normalizeSessionId(props.$session_id ?? rawSnapshotEvent?.$session_id ?? ''))
    const windowId = String(props.$window_id ?? rawSnapshotEvent?.$window_id ?? sessionId ?? 'default')
    const distinctId = String(rawSnapshotEvent?.distinct_id ?? '')
    const snapshotSource = props.$snapshot_source ? String(props.$snapshot_source) : 'web'
    const snapshotLibrary = props.$lib ? String(props.$lib) : null

    const rawData = props.$snapshot_data ?? rawSnapshotEvent?.$snapshot_data
    let events = []
    if (Array.isArray(rawData)) {
        events = rawData.filter((e) => e && typeof e === 'object')
    } else if (rawData && typeof rawData === 'object') {
        events = [rawData]
    }

    return {
        sessionId,
        windowId,
        distinctId,
        snapshotSource,
        snapshotLibrary,
        events,
    }
}

/**
 * Statelessly processes all `$snapshot` batches for a single session into:
 * - Sorted `[windowId, rrwebEvent]` JSONL block + Brotli-compressed `blockBuffer`
 * - Activity/inactivity `segments` and `activeMilliseconds`
 * - `clickCount`, `keypressCount`, `mouseActivityCount`, `firstUrl`, `urls`
 * - Extracted `rrweb/console@1` logs & counts
 *
 * @param {string} sessionId
 * @param {Array<Record<string, any>>} rawSnapshotEvents
 * @param {{ teamId?: number, compress?: boolean, brotliQuality?: number }} [options]
 */
export function buildSessionReplayBlock(
    sessionId,
    rawSnapshotEvents,
    { teamId = 1, compress = true, brotliQuality = 4 } = {}
) {
    const normalizedSessionId = String(normalizeSessionId(sessionId))
    /** @type {Array<[string, Record<string, any>]>} */
    const eventsWithWindow = []
    const urlsSet = new Set()
    let firstUrl = null
    let distinctId = ''
    let snapshotSource = 'web'
    let snapshotLibrary = null
    let clickCount = 0
    let keypressCount = 0
    let mouseActivityCount = 0

    for (const rawBatchEvent of rawSnapshotEvents || []) {
        const parsed = normalizeSnapshotPayload(rawBatchEvent)
        if (!distinctId && parsed.distinctId) {
            distinctId = parsed.distinctId
        }
        if (parsed.snapshotSource) {
            snapshotSource = parsed.snapshotSource
        }
        if (parsed.snapshotLibrary) {
            snapshotLibrary = parsed.snapshotLibrary
        }
        for (const evt of parsed.events) {
            eventsWithWindow.push([parsed.windowId, evt])
        }
    }

    eventsWithWindow.sort((a, b) => (Number(a[1]?.timestamp) || 0) - (Number(b[1]?.timestamp) || 0))

    const segmentationEvents = []
    const pureEvents = []

    for (const [, evt] of eventsWithWindow) {
        pureEvents.push(evt)
        segmentationEvents.push(toSegmentationEvent(evt))

        if (isClick(evt)) {
            clickCount += 1
        }
        if (isKeypress(evt)) {
            keypressCount += 1
        }
        if (isMouseActivity(evt)) {
            mouseActivityCount += 1
        }

        const rawHref = hrefFrom(evt)
        if (rawHref) {
            const cappedHref = rawHref.slice(0, MAX_URL_LENGTH)
            if (!firstUrl) {
                firstUrl = cappedHref
            }
            if (urlsSet.size < MAX_URLS_COUNT) {
                urlsSet.add(cappedHref)
            }
        }
    }

    const segments = createSegmentsFromSegmentationEvents(segmentationEvents)
    const activeMilliseconds = activeMillisecondsFromSegmentationEvents(segmentationEvents)

    const startMs = pureEvents.length > 0 ? Number(pureEvents[0].timestamp) || 0 : 0
    const endMs = pureEvents.length > 0 ? Number(pureEvents[pureEvents.length - 1].timestamp) || startMs : 0
    const durationMs = Math.max(0, endMs - startMs)
    const inactiveMilliseconds = Math.max(0, durationMs - activeMilliseconds)

    const consoleResult = extractConsoleLogsFromEvents(pureEvents, {
        sessionId: normalizedSessionId,
        teamId,
    })

    const jsonl = packSnapshotLines(eventsWithWindow)
    const uncompressedBytes = Buffer.byteLength(jsonl, 'utf8')
    const blockBuffer = compress ? compressReplayBlock(jsonl, { quality: brotliQuality }) : Buffer.from(jsonl, 'utf8')
    const compressedBytes = blockBuffer.length
    const compressionRatio =
        uncompressedBytes > 0 ? Number((1 - compressedBytes / uncompressedBytes).toFixed(4)) : 0

    const metadata = {
        session_id: normalizedSessionId,
        team_id: teamId,
        distinct_id: distinctId,
        start_time: startMs ? new Date(startMs).toISOString() : null,
        end_time: endMs ? new Date(endMs).toISOString() : null,
        duration_ms: durationMs,
        active_milliseconds: activeMilliseconds,
        inactive_milliseconds: inactiveMilliseconds,
        click_count: clickCount,
        keypress_count: keypressCount,
        mouse_activity_count: mouseActivityCount,
        console_log_count: consoleResult.consoleLogCount,
        console_warn_count: consoleResult.consoleWarnCount,
        console_error_count: consoleResult.consoleErrorCount,
        first_url: firstUrl,
        urls: Array.from(urlsSet),
        snapshot_source: snapshotSource,
        snapshot_library: snapshotLibrary,
        event_count: eventsWithWindow.length,
        segment_count: segments.length,
        segments,
        codec: compress ? 'brotli' : 'jsonl',
        uncompressed_bytes: uncompressedBytes,
        compressed_bytes: compressedBytes,
        compression_ratio: compressionRatio,
    }

    const jsonlPreview = jsonl.split('\n').filter(Boolean).slice(0, 6).join('\n')

    return {
        metadata,
        blockBuffer,
        jsonlPreview,
        eventsWithWindow,
        consoleLogs: consoleResult.logs,
    }
}
