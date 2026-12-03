/**
 * Stateless session aggregation modeling PostHog ClickHouse `raw_sessions_v3` & `sessions_v3`.
 *
 * Upstream PostHog references:
 * - posthog/models/raw_sessions/sessions_v3.py
 * - posthog/hogql/database/schema/sessions_v3.py (select_from_sessions_table_v3, $is_bounce, $channel_type)
 * - posthog/hogql/database/schema/sessions_v1.py (DEFAULT_BOUNCE_RATE_DURATION_SECONDS = 10)
 *
 * Decoupled from: ClickHouse AggregatingMergeTree, materialized views, and HogQL resolver.
 */

import { classifyChannelType } from './channel-type.js'
import { SESSION_V3_LOWER_TIER_AD_IDS, extractUrlAndAttributionParams } from './properties.js'

export const DEFAULT_BOUNCE_RATE_DURATION_SECONDS = 10

function isPageviewOrScreen(eventName) {
    return eventName === '$pageview' || eventName === '$screen'
}

function nonEmptyOrNull(val) {
    if (val === null || val === undefined) {
        return null
    }
    const s = String(val)
    return s === '' ? null : s
}

/**
 * Compares two events for entry-priority selection (argMin with pageview priority):
 * `$pageview` / `$screen` events sort 1 year earlier than other events, matching
 * `if(event = '$pageview' OR event = '$screen', timestamp, timestamp + toIntervalYear(1))`
 * in `sessions_v3.py`.
 */
function compareEntryPriority(a, b) {
    const aMs = new Date(a.timestamp).getTime() + (isPageviewOrScreen(a.event) ? 0 : 365 * 86400 * 1000)
    const bMs = new Date(b.timestamp).getTime() + (isPageviewOrScreen(b.event) ? 0 : 365 * 86400 * 1000)
    return aMs - bMs
}

/**
 * Compares two events for exit-priority selection (argMax with pageview priority):
 * non-pageview events sort 1 year earlier than pageviews.
 */
function compareExitPriority(a, b) {
    const aMs = new Date(a.timestamp).getTime() - (isPageviewOrScreen(a.event) ? 0 : 365 * 86400 * 1000)
    const bMs = new Date(b.timestamp).getTime() - (isPageviewOrScreen(b.event) ? 0 : 365 * 86400 * 1000)
    return aMs - bMs
}

/**
 * Aggregates normalized ProcessedEvent[] into stateless SessionSummary[] grouped by `$session_id`.
 *
 * @param {Array<Record<string, any>>} processedEvents
 * @param {{ bounceRateDurationSeconds?: number, customChannelRules?: Array<Record<string, any>> }} [options]
 * @returns {Array<Record<string, any>>}
 */
export function aggregateSessions(processedEvents, options = {}) {
    const bounceRateDurationSeconds =
        options.bounceRateDurationSeconds ?? DEFAULT_BOUNCE_RATE_DURATION_SECONDS
    const customChannelRules = options.customChannelRules ?? []

    /** @type {Map<string, Array<Record<string, any>>>} */
    const bySession = new Map()

    for (const evt of processedEvents || []) {
        const sessionId = evt?.properties?.$session_id
        if (!sessionId || typeof sessionId !== 'string') {
            continue
        }
        if (!bySession.has(sessionId)) {
            bySession.set(sessionId, [])
        }
        bySession.get(sessionId).push(evt)
    }

    const sessions = []

    for (const [sessionId, events] of bySession.entries()) {
        const chrono = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
        const entrySorted = [...events].sort(compareEntryPriority)
        const exitSorted = [...events].sort(compareExitPriority)

        const firstChrono = chrono[0]
        const lastChrono = chrono[chrono.length - 1]
        const entryEvent = entrySorted[0]
        const exitEvent = exitSorted[exitSorted.length - 1]

        const startMs = new Date(firstChrono.timestamp).getTime()
        const endMs = new Date(lastChrono.timestamp).getTime()
        const sessionDurationSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000))

        const distinctIds = Array.from(new Set(chrono.map((e) => e.distinct_id)))
        const urls = Array.from(
            new Set(
                chrono
                    .filter((e) => isPageviewOrScreen(e.event) && e.properties?.$current_url)
                    .map((e) => String(e.properties.$current_url))
            )
        )
        const hosts = Array.from(
            new Set(chrono.map((e) => e.properties?.$host).filter(Boolean).map(String))
        )
        const eventNames = Array.from(new Set(chrono.map((e) => e.event)))

        const pageviewUuids = new Set()
        const autocaptureUuids = new Set()
        const screenUuids = new Set()
        let hasReplayEvents = false
        let lastExternalClickUrl = null

        for (const e of chrono) {
            if (e.event === '$pageview') {
                pageviewUuids.add(e.uuid)
            } else if (e.event === '$autocapture') {
                autocaptureUuids.add(e.uuid)
            } else if (e.event === '$screen') {
                screenUuids.add(e.uuid)
            } else if (e.event === '$snapshot') {
                hasReplayEvents = true
            }
            if (e.properties?.$external_click_url) {
                lastExternalClickUrl = String(e.properties.$external_click_url)
            }
        }

        const pageviewCount = pageviewUuids.size
        const autocaptureCount = autocaptureUuids.size
        const screenCount = screenUuids.size
        const pageScreenCount = pageviewCount + screenCount
        const hasAutocapture = autocaptureCount > 0

        // Exact HogQL $is_bounce formula from sessions_v3.py
        const isBounce =
            pageScreenCount === 0
                ? null
                : !(
                      pageScreenCount >= 2 ||
                      hasAutocapture ||
                      sessionDurationSeconds >= bounceRateDurationSeconds
                  )

        const entryProps = entryEvent.properties || {}
        const exitProps = exitEvent.properties || {}

        const entryUrl = nonEmptyOrNull(entryProps.$current_url)
        const endUrl = nonEmptyOrNull(exitProps.$current_url)
        const entryParsed = entryUrl ? extractUrlAndAttributionParams(entryUrl) : { host: null, pathname: null, utmAndAdParams: {} }
        const endParsed = endUrl ? extractUrlAndAttributionParams(endUrl) : { host: null, pathname: null }

        // Lower-tier ad IDs fallback from entry URL when not promoted to properties
        /** @type {Record<string, string>} */
        const entryAdIds = {}
        for (const adId of SESSION_V3_LOWER_TIER_AD_IDS) {
            const val = nonEmptyOrNull(entryProps[adId]) ?? nonEmptyOrNull(entryParsed.utmAndAdParams?.[adId])
            if (val !== null) {
                entryAdIds[adId] = val
            }
        }

        const entryGclid = nonEmptyOrNull(entryProps.gclid)
        const entryFbclid = nonEmptyOrNull(entryProps.fbclid)
        const entryGadSource = nonEmptyOrNull(entryProps.gad_source)
        const entryUtmSource = nonEmptyOrNull(entryProps.utm_source)
        const entryUtmMedium = nonEmptyOrNull(entryProps.utm_medium)
        const entryUtmCampaign = nonEmptyOrNull(entryProps.utm_campaign)
        const entryUtmTerm = nonEmptyOrNull(entryProps.utm_term)
        const entryUtmContent = nonEmptyOrNull(entryProps.utm_content)
        const entryReferringDomain = nonEmptyOrNull(entryProps.$referring_domain)

        const channelResult = classifyChannelType(
            {
                source: entryUtmSource,
                medium: entryUtmMedium,
                campaign: entryUtmCampaign,
                referringDomain: entryReferringDomain,
                url: entryUrl,
                hostname: entryParsed.host,
                pathname: entryParsed.pathname,
                hasGclid: entryGclid !== null,
                hasFbclid: entryFbclid !== null,
                gadSource: entryGadSource,
            },
            customChannelRules
        )

        const firstProps = firstChrono.properties || {}

        sessions.push({
            session_id: sessionId,
            distinct_id: lastChrono.distinct_id,
            distinct_ids: distinctIds,
            $start_timestamp: firstChrono.timestamp,
            $end_timestamp: lastChrono.timestamp,
            $session_duration: sessionDurationSeconds,
            event_count: chrono.length,
            $urls: urls,
            $num_uniq_urls: urls.length,
            $entry_current_url: entryUrl,
            $entry_pathname: entryParsed.pathname,
            $entry_hostname: entryParsed.host,
            $end_current_url: endUrl,
            $end_pathname: endParsed.pathname,
            $end_hostname: endParsed.host,
            $last_external_click_url: lastExternalClickUrl,
            $entry_referring_domain: entryReferringDomain,
            $entry_utm_source: entryUtmSource,
            $entry_utm_medium: entryUtmMedium,
            $entry_utm_campaign: entryUtmCampaign,
            $entry_utm_term: entryUtmTerm,
            $entry_utm_content: entryUtmContent,
            $entry_gclid: entryGclid,
            $entry_gad_source: entryGadSource,
            $entry_fbclid: entryFbclid,
            $entry_has_gclid: entryGclid !== null,
            $entry_has_fbclid: entryFbclid !== null,
            $entry_ad_ids: entryAdIds,
            $pageview_count: pageviewCount,
            $autocapture_count: autocaptureCount,
            $screen_count: screenCount,
            $has_autocapture: hasAutocapture,
            $is_bounce: isBounce,
            $channel_type: channelResult.channelType,
            $channel_type_rule: channelResult.matchedRule,
            $referring_domain_type: channelResult.domainType,
            browser: firstProps.$browser ?? null,
            browser_version: firstProps.$browser_version ?? null,
            os: firstProps.$os ?? null,
            os_version: firstProps.$os_version ?? null,
            device_type: firstProps.$device_type ?? null,
            viewport_width: firstProps.$viewport_width ?? null,
            viewport_height: firstProps.$viewport_height ?? null,
            $event_names: eventNames,
            $hosts: hosts,
            $has_replay_events: hasReplayEvents,
        })
    }

    return sessions.sort((a, b) => new Date(b.$start_timestamp).getTime() - new Date(a.$start_timestamp).getTime())
}
