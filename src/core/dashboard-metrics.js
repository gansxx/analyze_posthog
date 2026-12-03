/**
 * Stateless Web Analytics & Session Replay Dashboard metrics aggregator.
 * Pure in-memory reducer over ProcessedEvent[], SessionSummary[], HeatmapEvent[],
 * and SessionReplay metadata[] — zero database dependencies.
 */

function round1(n) {
    return Math.round(n * 10) / 10
}

function round2(n) {
    return Math.round(n * 100) / 100
}

function getBucketStepMs(minMs, maxMs) {
    const span = Math.max(0, maxMs - minMs)
    if (span <= 10 * 60 * 1000) {
        return 10 * 1000 // 10s buckets for <= 10m live sessions
    }
    if (span <= 2 * 3600 * 1000) {
        return 60 * 1000 // 1m buckets for <= 2h
    }
    return 3600 * 1000 // 1h buckets
}

function formatBucketLabel(ms, stepMs) {
    const d = new Date(ms)
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    return stepMs < 60 * 1000 ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`
}

function rateWebVital(metric, value) {
    if (value === null || value === undefined || Number.isNaN(value)) {
        return 'unknown'
    }
    switch (metric) {
        case 'LCP':
            return value <= 2500 ? 'good' : value <= 4000 ? 'needs-improvement' : 'poor'
        case 'FCP':
            return value <= 1800 ? 'good' : value <= 3000 ? 'needs-improvement' : 'poor'
        case 'INP':
            return value <= 200 ? 'good' : value <= 500 ? 'needs-improvement' : 'poor'
        case 'CLS':
            return value <= 0.1 ? 'good' : value <= 0.25 ? 'needs-improvement' : 'poor'
        default:
            return 'unknown'
    }
}

function toSortedCounts(countMap, limit = 8) {
    return Array.from(countMap.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, limit)
}

/**
 * Computes complete dashboard analytics metrics from stateless pipeline outputs.
 *
 * @param {object} data
 * @param {Array<Record<string, any>>} [data.events]
 * @param {Array<Record<string, any>>} [data.sessions]
 * @param {Array<Record<string, any>>} [data.heatmapEvents]
 * @param {Array<Record<string, any>>} [data.recordings]
 * @param {{ channelFilter?: string | null }} [options]
 */
export function computeDashboardMetrics(
    { events = [], sessions = [], heatmapEvents = [], recordings = [] } = {},
    { channelFilter = null } = {}
) {
    const availableChannels = Array.from(
        new Set((sessions || []).map((s) => s.$channel_type).filter(Boolean))
    ).sort()

    const activeFilter =
        channelFilter && channelFilter !== 'ALL' && channelFilter !== 'all' ? String(channelFilter) : null

    const filteredSessions = activeFilter
        ? (sessions || []).filter((s) => s.$channel_type === activeFilter)
        : [...(sessions || [])]

    const allowedSessionIds = new Set(filteredSessions.map((s) => s.session_id))

    const filteredEvents = activeFilter
        ? (events || []).filter((e) => allowedSessionIds.has(e?.properties?.$session_id))
        : [...(events || [])]

    const sessionChannelMap = new Map()
    for (const s of sessions || []) {
        if (s?.session_id) {
            sessionChannelMap.set(s.session_id, s.$channel_type || 'Unknown')
        }
    }

    const filteredRecordings = (activeFilter
        ? (recordings || []).filter((r) => allowedSessionIds.has(r.session_id))
        : [...(recordings || [])]
    ).map((r) => ({
        ...r,
        channel_type: sessionChannelMap.get(r.session_id) || 'Unknown',
    }))

    const filteredHeatmaps = activeFilter
        ? (heatmapEvents || []).filter((h) => allowedSessionIds.has(h.session_id))
        : [...(heatmapEvents || [])]

    // 1. Overview KPIs
    const uniqueVisitorIds = new Set()
    let totalPageviews = 0
    let autocaptureCount = 0
    let rageclickCount = 0
    let conversionCount = 0

    for (const evt of filteredEvents) {
        if (evt.distinct_id) {
            uniqueVisitorIds.add(evt.distinct_id)
        }
        if (evt.event === '$pageview') totalPageviews += 1
        else if (evt.event === '$autocapture') autocaptureCount += 1
        else if (evt.event === '$rageclick') rageclickCount += 1
        else if (evt.event === 'signup_completed') conversionCount += 1
    }

    const validBounceSessions = filteredSessions.filter((s) => typeof s.$is_bounce === 'boolean')
    const bouncedSessions = validBounceSessions.filter((s) => s.$is_bounce === true)
    const bounceRate =
        validBounceSessions.length > 0 ? round1((bouncedSessions.length / validBounceSessions.length) * 100) : null

    const totalDurationSec = filteredSessions.reduce((acc, s) => acc + (Number(s.$session_duration) || 0), 0)
    const avgSessionDurationSec =
        filteredSessions.length > 0 ? round1(totalDurationSec / filteredSessions.length) : 0

    const overview = {
        uniqueVisitors: uniqueVisitorIds.size,
        totalPageviews,
        totalEvents: filteredEvents.length,
        totalSessions: filteredSessions.length,
        bounceRate,
        avgSessionDurationSec,
        autocaptureCount,
        rageclickCount,
        conversionCount,
        heatmapPointCount: filteredHeatmaps.length,
    }

    // 2. Timeline buckets
    const timestamps = filteredEvents
        .map((e) => new Date(e.timestamp).getTime())
        .filter((t) => Number.isFinite(t))
    let timeline = []
    if (timestamps.length > 0) {
        const minMs = Math.min(...timestamps)
        const maxMs = Math.max(...timestamps)
        const stepMs = getBucketStepMs(minMs, maxMs)
        const startBucket = Math.floor(minMs / stepMs) * stepMs
        const endBucket = Math.floor(maxMs / stepMs) * stepMs

        /** @type {Map<number, { totalEvents: number, pageviews: number, autocaptures: number }>} */
        const bucketMap = new Map()
        for (let b = startBucket; b <= endBucket; b += stepMs) {
            bucketMap.set(b, { totalEvents: 0, pageviews: 0, autocaptures: 0 })
            if (bucketMap.size >= 60) break // cap buckets for very sparse spans
        }

        for (const evt of filteredEvents) {
            const ts = new Date(evt.timestamp).getTime()
            if (!Number.isFinite(ts)) continue
            const b = Math.floor(ts / stepMs) * stepMs
            if (!bucketMap.has(b)) {
                bucketMap.set(b, { totalEvents: 0, pageviews: 0, autocaptures: 0 })
            }
            const entry = bucketMap.get(b)
            entry.totalEvents += 1
            if (evt.event === '$pageview') entry.pageviews += 1
            else if (evt.event === '$autocapture') entry.autocaptures += 1
        }

        timeline = Array.from(bucketMap.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([ms, counts]) => ({
                label: formatBucketLabel(ms, stepMs),
                bucketIso: new Date(ms).toISOString(),
                ...counts,
            }))
    }

    // 3. Channels breakdown
    /** @type {Map<string, { sessions: number, pageviews: number, validBounce: number, bounced: number }>} */
    const channelMap = new Map()
    for (const s of filteredSessions) {
        const ch = s.$channel_type || 'Unknown'
        if (!channelMap.has(ch)) {
            channelMap.set(ch, { sessions: 0, pageviews: 0, validBounce: 0, bounced: 0 })
        }
        const row = channelMap.get(ch)
        row.sessions += 1
        row.pageviews += Number(s.$pageview_count) || 0
        if (typeof s.$is_bounce === 'boolean') {
            row.validBounce += 1
            if (s.$is_bounce) row.bounced += 1
        }
    }

    const totalSessForShare = Math.max(1, filteredSessions.length)
    const channels = Array.from(channelMap.entries())
        .map(([channelType, c]) => ({
            channelType,
            sessions: c.sessions,
            pageviews: c.pageviews,
            bounceRate: c.validBounce > 0 ? round1((c.bounced / c.validBounce) * 100) : null,
            sharePct: round1((c.sessions / totalSessForShare) * 100),
        }))
        .sort((a, b) => b.sessions - a.sessions)

    // 4. Top Pages
    /** @type {Map<string, { views: number, visitors: Set<string>, entries: number, exits: number }>} */
    const pagesMap = new Map()
    const ensurePage = (pathname) => {
        const key = pathname || '/'
        if (!pagesMap.has(key)) {
            pagesMap.set(key, { views: 0, visitors: new Set(), entries: 0, exits: 0 })
        }
        return pagesMap.get(key)
    }

    for (const evt of filteredEvents) {
        if (evt.event !== '$pageview') continue
        const p = ensurePage(evt.properties?.$pathname || '/')
        p.views += 1
        if (evt.distinct_id) p.visitors.add(evt.distinct_id)
    }
    for (const s of filteredSessions) {
        if (s.$entry_pathname) ensurePage(s.$entry_pathname).entries += 1
        if (s.$end_pathname) ensurePage(s.$end_pathname).exits += 1
    }

    const topPages = Array.from(pagesMap.entries())
        .map(([pathname, p]) => ({
            pathname,
            views: p.views,
            uniqueVisitors: p.visitors.size,
            entries: p.entries,
            exits: p.exits,
        }))
        .sort((a, b) => b.views - a.views)

    // 5. Event Breakdown
    /** @type {Map<string, number>} */
    const evtCountMap = new Map()
    for (const evt of filteredEvents) {
        evtCountMap.set(evt.event, (evtCountMap.get(evt.event) || 0) + 1)
    }
    const totalEvtForShare = Math.max(1, filteredEvents.length)
    const eventBreakdown = Array.from(evtCountMap.entries())
        .map(([event, count]) => ({
            event,
            count,
            sharePct: round1((count / totalEvtForShare) * 100),
        }))
        .sort((a, b) => b.count - a.count)

    // 6. 3-Step Conversion Funnel (unique distinct_id)
    const step1Users = new Set()
    const step2Users = new Set()
    const step3Users = new Set()
    for (const evt of filteredEvents) {
        const uid = evt.distinct_id
        if (!uid) continue
        if (evt.event === '$pageview') {
            const path = evt.properties?.$pathname || '/'
            if (path === '/') step1Users.add(uid)
            if (path === '/pricing' || path === '/signup') step2Users.add(uid)
        } else if (evt.event === 'signup_completed') {
            step3Users.add(uid)
        }
    }
    // Enforce funnel progression (users in step N who also completed step 1, or direct if seeded mid-funnel)
    const s1Count = step1Users.size
    const s2Count = Array.from(step2Users).filter((u) => s1Count === 0 || step1Users.has(u)).length
    const s3Count = Array.from(step3Users).filter((u) => s2Count === 0 || step2Users.has(u)).length

    const funnel = [
        {
            step: 1,
            label: '访问首页 (/)',
            users: s1Count,
            conversionFromStartPct: s1Count > 0 ? 100 : 0,
            conversionFromPrevPct: s1Count > 0 ? 100 : 0,
        },
        {
            step: 2,
            label: '进入定价或注册页 (/pricing, /signup)',
            users: s2Count,
            conversionFromStartPct: s1Count > 0 ? round1((s2Count / s1Count) * 100) : 0,
            conversionFromPrevPct: s1Count > 0 ? round1((s2Count / s1Count) * 100) : 0,
        },
        {
            step: 3,
            label: '完成注册转化 (signup_completed)',
            users: s3Count,
            conversionFromStartPct: s1Count > 0 ? round1((s3Count / s1Count) * 100) : 0,
            conversionFromPrevPct: s2Count > 0 ? round1((s3Count / s2Count) * 100) : 0,
        },
    ]

    // 7. Devices / Browsers / OS (per session)
    const browserCounts = new Map()
    const osCounts = new Map()
    const deviceTypeCounts = new Map()
    for (const s of filteredSessions) {
        const br = s.browser || 'Unknown'
        const os = s.os || 'Unknown'
        const dt = s.device_type || 'Unknown'
        browserCounts.set(br, (browserCounts.get(br) || 0) + 1)
        osCounts.set(os, (osCounts.get(os) || 0) + 1)
        deviceTypeCounts.set(dt, (deviceTypeCounts.get(dt) || 0) + 1)
    }
    const devices = {
        browsers: toSortedCounts(browserCounts),
        os: toSortedCounts(osCounts),
        deviceTypes: toSortedCounts(deviceTypeCounts),
    }

    // 8. Core Web Vitals
    const lcpVals = []
    const fcpVals = []
    const inpVals = []
    const clsVals = []
    for (const evt of filteredEvents) {
        if (evt.event !== '$web_vitals') continue
        const p = evt.properties || {}
        if (typeof p.$web_vitals_LCP_value === 'number') lcpVals.push(p.$web_vitals_LCP_value)
        if (typeof p.$web_vitals_FCP_value === 'number') fcpVals.push(p.$web_vitals_FCP_value)
        if (typeof p.$web_vitals_INP_value === 'number') inpVals.push(p.$web_vitals_INP_value)
        if (typeof p.$web_vitals_CLS_value === 'number') clsVals.push(p.$web_vitals_CLS_value)
    }
    const avgOf = (arr, decimals = 1) => {
        if (arr.length === 0) return null
        const sum = arr.reduce((a, b) => a + b, 0)
        return decimals === 2 ? round2(sum / arr.length) : round1(sum / arr.length)
    }
    const lcpAvg = avgOf(lcpVals, 1)
    const fcpAvg = avgOf(fcpVals, 1)
    const inpAvg = avgOf(inpVals, 1)
    const clsAvg = avgOf(clsVals, 2)

    const webVitals = {
        sampleCount: Math.max(lcpVals.length, fcpVals.length, inpVals.length, clsVals.length),
        LCP: { avg: lcpAvg, unit: 'ms', rating: rateWebVital('LCP', lcpAvg) },
        FCP: { avg: fcpAvg, unit: 'ms', rating: rateWebVital('FCP', fcpAvg) },
        INP: { avg: inpAvg, unit: 'ms', rating: rateWebVital('INP', inpAvg) },
        CLS: { avg: clsAvg, unit: '', rating: rateWebVital('CLS', clsAvg) },
    }

    // 9. Session Replay Summary
    const recordingCount = filteredRecordings.length
    const replaySummary = {
        recordingCount,
        totalEvents: filteredRecordings.reduce((acc, r) => acc + (r.event_count || 0), 0),
        totalActiveMs: filteredRecordings.reduce((acc, r) => acc + (r.active_milliseconds || 0), 0),
        avgActiveMs:
            recordingCount > 0
                ? Math.round(
                      filteredRecordings.reduce((acc, r) => acc + (r.active_milliseconds || 0), 0) / recordingCount
                  )
                : 0,
        totalClicks: filteredRecordings.reduce((acc, r) => acc + (r.click_count || 0), 0),
        totalInputs: filteredRecordings.reduce((acc, r) => acc + (r.keypress_count || 0), 0),
        consoleErrors: filteredRecordings.reduce((acc, r) => acc + (r.console_error_count || 0), 0),
        consoleWarns: filteredRecordings.reduce((acc, r) => acc + (r.console_warn_count || 0), 0),
        totalUncompressedBytes: filteredRecordings.reduce((acc, r) => acc + (r.uncompressed_bytes || 0), 0),
        totalCompressedBytes: filteredRecordings.reduce((acc, r) => acc + (r.compressed_bytes || 0), 0),
        avgCompressionRatio:
            recordingCount > 0
                ? round2(
                      filteredRecordings.reduce((acc, r) => acc + (r.compression_ratio || 0), 0) / recordingCount
                  )
                : 0,
    }

    return {
        channelFilter: activeFilter,
        availableChannels,
        overview,
        timeline,
        channels,
        topPages,
        eventBreakdown,
        funnel,
        devices,
        webVitals,
        replaySummary,
        recordings: filteredRecordings,
    }
}
