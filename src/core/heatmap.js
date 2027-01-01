/**
 * Stateless heatmap & scroll-depth extraction.
 *
 * Upstream PostHog references:
 * - nodejs/src/ingestion/pipelines/heatmaps/extract-heatmap-data-step.ts
 *
 * Decoupled from: Kafka producer, IngestionOutputs, and ClickHouse TimestampFormat.
 */

import { isDistinctIdIllegal } from './validation.js'
import { chainToElements } from './elements-chain.js'

export const SCALE_FACTOR = 16

function replacePathInUrl(url, newPath) {
    const parsedUrl = new URL(url)
    parsedUrl.pathname = newPath
    return parsedUrl.toString()
}

function isValidString(x) {
    return typeof x === 'string' && x.trim().length > 0
}

function isValidNumber(n) {
    return typeof n === 'number' && !Number.isNaN(n) && Number.isFinite(n)
}

function isValidBoolean(b) {
    return typeof b === 'boolean'
}

/**
 * Extracts normalized heatmap coordinate events (scaled by SCALE_FACTOR=16) and
 * synthetic scroll-depth events derived from `$prev_pageview_pathname` & `$prev_pageview_max_scroll`.
 *
 * Pure and non-mutating.
 *
 * @param {object} preparedEvent
 * @param {number} [preparedEvent.teamId]
 * @param {string} preparedEvent.timestamp
 * @param {string} preparedEvent.distinctId
 * @param {Record<string, any>} preparedEvent.properties
 * @returns {{
 *   status: 'ok' | 'dropped',
 *   droppedReason: string | null,
 *   heatmapEvents: Array<Record<string, any>>,
 *   warnings: Array<{ type: string, details: Record<string, any> }>
 * }}
 */
export function extractHeatmapEvents(preparedEvent) {
    const warnings = []
    const { teamId = 1, projectId = 1, timestamp, properties = {}, distinctId } = preparedEvent || {}
    const {
        $viewport_height,
        $viewport_width,
        $session_id,
        $prev_pageview_pathname,
        $prev_pageview_max_scroll,
        $current_url,
        $heatmap_data,
    } = properties

    /** @type {Record<string, Array<{ x: number, y: number, target_fixed: boolean, type: string }>>} */
    const heatmapData = {}
    if ($heatmap_data && typeof $heatmap_data === 'object' && !Array.isArray($heatmap_data)) {
        for (const [url, items] of Object.entries($heatmap_data)) {
            heatmapData[url] = Array.isArray(items) ? items.map((item) => ({ ...item })) : items
        }
    }

    if ($prev_pageview_pathname && $current_url && isValidNumber($prev_pageview_max_scroll)) {
        try {
            const previousUrl = replacePathInUrl(String($current_url), String($prev_pageview_pathname))
            heatmapData[previousUrl] = Array.isArray(heatmapData[previousUrl]) ? heatmapData[previousUrl] : []
            heatmapData[previousUrl].push({
                x: 0,
                y: $prev_pageview_max_scroll,
                target_fixed: false,
                type: 'scrolldepth',
            })
        } catch {
            warnings.push({
                type: 'invalid_heatmap_data',
                details: { reason: 'failed to build previous pageview URL', $current_url, $prev_pageview_pathname },
            })
        }
    }

    const heatmapEvents = []
    if (Object.keys(heatmapData).length === 0) {
        return { status: 'ok', droppedReason: null, heatmapEvents, warnings }
    }

    if (!isValidString(distinctId) || isDistinctIdIllegal(distinctId)) {
        return { status: 'dropped', droppedReason: 'heatmap_invalid_distinct_id', heatmapEvents: [], warnings }
    }

    if (!isValidNumber($viewport_height) || !isValidNumber($viewport_width)) {
        return {
            status: 'dropped',
            droppedReason: 'heatmap_invalid_viewport_dimensions',
            heatmapEvents: [],
            warnings,
        }
    }

    const sessionIdStr = $session_id !== undefined && $session_id !== null ? String($session_id) : ''
    const scaledViewportHeight = Math.round($viewport_height / SCALE_FACTOR)
    const scaledViewportWidth = Math.round($viewport_width / SCALE_FACTOR)

    for (const [url, items] of Object.entries(heatmapData)) {
        if (!isValidString(url)) {
            warnings.push({
                type: 'rejecting_heatmap_data_with_invalid_url',
                details: { heatmapUrl: url, session_id: $session_id },
            })
            continue
        }

        if (!Array.isArray(items)) {
            warnings.push({
                type: 'rejecting_heatmap_data_with_invalid_items',
                details: { heatmapUrl: url, session_id: $session_id },
            })
            continue
        }

        for (const hme of items) {
            if (
                !hme ||
                !isValidNumber(hme.x) ||
                !isValidNumber(hme.y) ||
                !isValidString(hme.type) ||
                !isValidBoolean(hme.target_fixed)
            ) {
                continue
            }

            heatmapEvents.push({
                type: hme.type,
                x: Math.round(hme.x / SCALE_FACTOR),
                y: Math.round(hme.y / SCALE_FACTOR),
                pointer_target_fixed: hme.target_fixed,
                viewport_height: scaledViewportHeight,
                viewport_width: scaledViewportWidth,
                current_url: url,
                session_id: sessionIdStr,
                scale_factor: SCALE_FACTOR,
                timestamp,
                team_id: teamId,
                project_id: String(projectId ?? '1'),
                distinct_id: distinctId,
            })
        }
    }

    return { status: 'ok', droppedReason: null, heatmapEvents, warnings }
}

function safePathname(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '/'
    if (rawUrl.startsWith('/')) return rawUrl.split('?')[0] || '/'
    try {
        return new URL(rawUrl).pathname || '/'
    } catch {
        return '/'
    }
}

function classifyViewportDevice(scaledViewportWidth) {
    if (typeof scaledViewportWidth !== 'number' || !Number.isFinite(scaledViewportWidth)) {
        return 'Desktop'
    }
    return scaledViewportWidth >= 48 ? 'Desktop' : 'Mobile'
}

function formatElementSelector(el) {
    if (!el) return 'unknown'
    const tag = el.tag_name || 'el'
    const idPart = el.attr_id ? `#${el.attr_id}` : ''
    const classList = Array.isArray(el.attr_class) ? el.attr_class.slice(0, 2) : []
    const clsPart = classList.length ? `.${classList.join('.')}` : ''
    return `${tag}${idPart}${clsPart}`
}

/**
 * Computes PostHog-style Heatmap analytics (thermal 16px buckets, scroll depth curve,
 * and clickmap top DOM elements) filtered by pathname, event type, and device class.
 *
 * @param {{ events?: Array<Record<string, any>>, heatmapEvents?: Array<Record<string, any>> }} data
 * @param {{ pathname?: string, typeFilter?: string, deviceFilter?: string }} [options]
 */
export function computeHeatmapAnalytics(
    { events = [], heatmapEvents = [] } = {},
    { pathname = 'ALL', typeFilter = 'ALL', deviceFilter = 'ALL' } = {}
) {
    const pathSet = new Set()
    for (const h of heatmapEvents || []) {
        pathSet.add(safePathname(h?.current_url))
    }
    for (const evt of events || []) {
        if (evt?.event === '$pageview' || evt?.event === '$autocapture' || evt?.event === '$rageclick') {
            pathSet.add(evt?.properties?.$pathname || safePathname(evt?.properties?.$current_url))
        }
    }
    const availablePaths = Array.from(pathSet).filter(Boolean).sort()

    const normPath = pathname && pathname !== 'ALL' ? String(pathname) : 'ALL'
    const normType = typeFilter && typeFilter !== 'ALL' ? String(typeFilter) : 'ALL'
    const normDevice = deviceFilter && deviceFilter !== 'ALL' ? String(deviceFilter) : 'ALL'

    const filteredPoints = (heatmapEvents || []).filter((h) => {
        if (!h) return false
        const hPath = safePathname(h.current_url)
        if (normPath !== 'ALL' && hPath !== normPath) return false
        if (normType !== 'ALL' && h.type !== normType) return false
        if (normDevice !== 'ALL') {
            const dev = classifyViewportDevice(h.viewport_width)
            if (dev !== normDevice) return false
        }
        return true
    })

    let clickCount = 0
    let rageclickCount = 0
    let scrollSampleCount = 0

    /** @type {Map<string, { x: number, y: number, count: number, clicks: number, rageclicks: number }>} */
    const bucketMap = new Map()
    const scrollRatios = []

    for (const h of filteredPoints) {
        if (h.type === 'scrolldepth') {
            scrollSampleCount += 1
            const vh = Math.max(1, Number(h.viewport_height) || 50)
            const ratio = Math.min(1, Math.max(0.05, Number(h.y) / vh))
            scrollRatios.push(ratio)
            continue
        }
        if (h.type === 'rageclick') rageclickCount += 1
        else clickCount += 1

        const key = `${h.x}:${h.y}`
        if (!bucketMap.has(key)) {
            bucketMap.set(key, { x: h.x, y: h.y, count: 0, clicks: 0, rageclicks: 0 })
        }
        const entry = bucketMap.get(key)
        entry.count += 1
        if (h.type === 'rageclick') entry.rageclicks += 1
        else entry.clicks += 1
    }

    const maxBucketCount = Math.max(1, ...Array.from(bucketMap.values()).map((b) => b.count))
    const buckets = Array.from(bucketMap.values())
        .map((b) => ({
            ...b,
            intensity: Math.round((b.count / maxBucketCount) * 100) / 100,
        }))
        .sort((a, b) => b.count - a.count)

    // Scroll depth reach bands (25% / 50% / 75% / 100%)
    const matchingPageviews = (events || []).filter((evt) => {
        if (evt?.event !== '$pageview') return false
        const p = evt?.properties?.$pathname || safePathname(evt?.properties?.$current_url)
        return normPath === 'ALL' || p === normPath
    }).length

    const scrollThresholds = [25, 50, 75, 100]
    let scrollDepthBands
    if (scrollRatios.length > 0) {
        const denom = scrollRatios.length
        scrollDepthBands = scrollThresholds.map((depthPct) => {
            const threshold = depthPct / 100
            const count = scrollRatios.filter((r) => r >= threshold).length
            return {
                depthPct,
                count,
                reachPct: Math.round((count / denom) * 1000) / 10,
                synthetic: false,
            }
        })
    } else if (matchingPageviews > 0) {
        // Fallback: no explicit scrolldepth samples captured yet
        scrollDepthBands = scrollThresholds.map((depthPct) => ({
            depthPct,
            count: 0,
            reachPct: 0,
            synthetic: false,
        }))
    } else {
        scrollDepthBands = scrollThresholds.map((depthPct) => ({
            depthPct,
            count: 0,
            reachPct: 0,
            synthetic: false,
        }))
    }

    // Clickmap: top DOM elements from $autocapture and $rageclick events
    /** @type {Map<string, { selector: string, tag_name: string, text: string, clicks: number, rageclicks: number }>} */
    const elementMap = new Map()
    for (const evt of events || []) {
        if (evt?.event !== '$autocapture' && evt?.event !== '$rageclick') continue
        const p = evt?.properties?.$pathname || safePathname(evt?.properties?.$current_url)
        if (normPath !== 'ALL' && p !== normPath) continue
        if (normDevice !== 'ALL') {
            const rawDev = String(evt?.properties?.$device_type || '')
            if (rawDev && rawDev !== normDevice) continue
        }
        const parsed = evt?.elements_chain ? chainToElements(evt.elements_chain) : []
        const target = parsed[0]
        if (!target) continue
        const selector = formatElementSelector(target)
        const text = (target.text || '').trim().slice(0, 64)
        const key = `${selector}::${text}`
        if (!elementMap.has(key)) {
            elementMap.set(key, {
                selector,
                tag_name: target.tag_name || 'el',
                text,
                clicks: 0,
                rageclicks: 0,
            })
        }
        const row = elementMap.get(key)
        if (evt.event === '$rageclick') row.rageclicks += 1
        else row.clicks += 1
    }

    const totalElInteractions = Array.from(elementMap.values()).reduce(
        (sum, row) => sum + row.clicks + row.rageclicks,
        0
    )
    const topElements = Array.from(elementMap.values())
        .map((row) => ({
            ...row,
            total: row.clicks + row.rageclicks,
            sharePct:
                totalElInteractions > 0
                    ? Math.round(((row.clicks + row.rageclicks) / totalElInteractions) * 1000) / 10
                    : 0,
        }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 12)

    return {
        pathnameFilter: normPath,
        typeFilter: normType,
        deviceFilter: normDevice,
        availablePaths,
        summary: {
            totalPoints: filteredPoints.length,
            clickCount,
            rageclickCount,
            scrollSampleCount,
            hotspotCount: buckets.length,
            pageviewCount: matchingPageviews,
        },
        points: filteredPoints,
        buckets,
        scrollDepthBands,
        topElements,
    }
}
