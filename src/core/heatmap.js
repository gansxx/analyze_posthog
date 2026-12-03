/**
 * Stateless heatmap & scroll-depth extraction.
 *
 * Upstream PostHog references:
 * - nodejs/src/ingestion/pipelines/heatmaps/extract-heatmap-data-step.ts
 *
 * Decoupled from: Kafka producer, IngestionOutputs, and ClickHouse TimestampFormat.
 */

import { isDistinctIdIllegal } from './validation.js'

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
    const { teamId = 1, timestamp, properties = {}, distinctId } = preparedEvent || {}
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
                distinct_id: distinctId,
            })
        }
    }

    return { status: 'ok', droppedReason: null, heatmapEvents, warnings }
}
