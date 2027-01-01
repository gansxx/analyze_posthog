/**
 * End-to-end stateless web analytics ingestion pipeline.
 *
 * Upstream PostHog references:
 * - nodejs/src/ingestion/pipelines/analytics/event-subpipeline.ts
 * - nodejs/src/ingestion/common/steps/event-processing/normalize-event-step.ts
 * - nodejs/src/ingestion/common/steps/event-processing/prepare-event-step.ts
 * - nodejs/src/ingestion/common/steps/event-processing/create-event.ts
 *
 * Decoupled from: Kafka consumer/producer, Postgres persons/groups/teams, Redis, ClickHouse, and Sentry.
 */

import { randomUUID } from 'node:crypto'

import { classifyChannelType } from './channel-type.js'
import { extractElementsChainFromProperties } from './elements-chain.js'
import { extractHeatmapEvents } from './heatmap.js'
import { extractUrlAndAttributionParams, normalizeEvent } from './properties.js'
import { aggregateSessions } from './session-aggregator.js'
import { parseEventTimestamp } from './timestamp.js'
import {
    decideProcessPerson,
    sanitizeEventName,
    uuidFromDistinctId,
    validateEventMetadata,
    validateEventProperties,
} from './validation.js'

/**
 * Processes a single raw captured web event purely in-memory without any database or queue calls.
 *
 * @param {Record<string, any>} rawEvent
 * @param {object} [options]
 * @param {number} [options.teamId]
 * @param {number} [options.projectId]
 * @param {boolean} [options.anonymizeIps]
 * @param {Date | string | number} [options.now]
 * @param {Record<string, any>} [options.headers]
 * @param {Array<Record<string, any>>} [options.customChannelRules]
 */
export function processWebAnalyticsEvent(rawEvent, options = {}) {
    const {
        teamId = 1,
        projectId = 1,
        anonymizeIps = false,
        now = new Date(),
        headers = {},
        customChannelRules = [],
    } = options

    const warnings = []

    // Step 1: Validate event metadata & properties
    const metaCheck = validateEventMetadata(rawEvent, headers)
    if (!metaCheck.ok) {
        warnings.push(metaCheck.warning)
        return {
            status: 'dropped',
            droppedReason: metaCheck.cause,
            warnings,
            meta: null,
            event: null,
            parsedElements: [],
            heatmapEvents: [],
            channelClassification: null,
        }
    }

    const propCheck = validateEventProperties(rawEvent)
    if (!propCheck.ok) {
        warnings.push(propCheck.warning)
        return {
            status: 'dropped',
            droppedReason: propCheck.cause,
            warnings,
            meta: null,
            event: null,
            parsedElements: [],
            heatmapEvents: [],
            channelClassification: null,
        }
    }

    // Step 2: Decide person-processing mode ($process_person_profile / header)
    const personDecision = decideProcessPerson(rawEvent, headers)
    if (personDecision.processPerson && personDecision.invalid) {
        warnings.push({
            type: 'invalid_process_person_profile',
            details: { value: personDecision.invalid.value },
        })
    }

    // Step 3: Parse & normalize timestamp (clock skew, offset, future clamp)
    const nowDate = now instanceof Date ? now : new Date(now)
    const tsResult = parseEventTimestamp({
        timestamp: rawEvent.timestamp ?? null,
        offset: rawEvent.offset ?? null,
        sent_at: rawEvent.sent_at ?? headers.sent_at ?? null,
        ignore_sent_at: Boolean(headers.ignore_sent_at),
        now: nowDate,
    })
    warnings.push(...tsResult.warnings)

    // Step 4: Normalize event properties, bloat stripping, URL/UTM enrichment, $set/$set_once promotion
    const { event: normalizedEvent, strippedBloatKeys } = normalizeEvent(rawEvent, {
        processPerson: personDecision.processPerson,
        anonymizeIps,
        enrichUrlProperties: true,
    })

    const eventUuid = normalizedEvent.uuid ? String(normalizedEvent.uuid) : randomUUID()
    const sanitizedEventName = sanitizeEventName(normalizedEvent.event)
    const distinctId = String(normalizedEvent.distinct_id)
    const properties = normalizedEvent.properties

    // Step 5: Extract heatmap & scroll-depth events before mutating/stripping anything
    const heatmapResult = extractHeatmapEvents({
        teamId,
        projectId,
        timestamp: tsResult.timestamp,
        distinctId,
        properties,
    })
    warnings.push(...heatmapResult.warnings)
    if (heatmapResult.droppedReason) {
        warnings.push({
            type: 'heatmap_extraction_dropped',
            details: { reason: heatmapResult.droppedReason, eventUuid },
        })
    }

    // Step 6: Extract & serialize DOM elements_chain
    const { elementsChain, parsedElements, source: elementsSource } = extractElementsChainFromProperties(
        properties,
        { stripSourceKeys: true }
    )

    // Step 7: Build final ProcessedEvent (ClickHouse `events` row shape)
    const personScope =
        projectId !== undefined && projectId !== null && String(projectId) !== '1' ? String(projectId) : teamId
    const personId = uuidFromDistinctId(personScope, distinctId)
    const eventPersonProperties =
        personDecision.processPerson && properties.$set && typeof properties.$set === 'object'
            ? { ...properties.$set }
            : {}

    const processedEvent = {
        uuid: eventUuid,
        event: sanitizedEventName,
        properties,
        timestamp: tsResult.timestamp,
        team_id: teamId,
        project_id: projectId,
        distinct_id: distinctId,
        elements_chain: elementsChain,
        created_at: nowDate.toISOString(),
        captured_at: nowDate.toISOString(),
        person_id: personId,
        person_properties: eventPersonProperties,
        person_mode: personDecision.processPerson ? 'full' : 'propertyless',
    }

    // Step 8: Stateless channel attribution preview for this event
    const parsedUrl = properties.$current_url ? extractUrlAndAttributionParams(properties.$current_url) : { host: null, pathname: null }
    const channelClassification = classifyChannelType(
        {
            source: properties.utm_source ?? null,
            medium: properties.utm_medium ?? null,
            campaign: properties.utm_campaign ?? null,
            referringDomain: properties.$referring_domain ?? null,
            url: properties.$current_url ?? null,
            hostname: parsedUrl.host,
            pathname: parsedUrl.pathname,
            hasGclid: Boolean(properties.gclid && String(properties.gclid) !== ''),
            hasFbclid: Boolean(properties.fbclid && String(properties.fbclid) !== ''),
            gadSource: properties.gad_source ?? null,
        },
        customChannelRules
    )

    return {
        status: 'ok',
        droppedReason: null,
        warnings,
        meta: {
            clockSkewMs: tsResult.clockSkewMs,
            timestampSource: tsResult.source,
            clampedFuture: tsResult.clampedFuture,
            strippedBloatKeys,
            elementsSource,
            processPerson: personDecision.processPerson,
        },
        event: processedEvent,
        parsedElements,
        heatmapEvents: heatmapResult.heatmapEvents,
        channelClassification,
    }
}

/**
 * Processes a batch of raw events and aggregates stateless SessionSummary records.
 *
 * @param {Array<Record<string, any>>} rawEvents
 * @param {object} [options]
 */
export function processWebAnalyticsBatch(rawEvents, options = {}) {
    const results = (rawEvents || []).map((raw) => processWebAnalyticsEvent(raw, options))
    const events = results.filter((r) => r.status === 'ok' && r.event).map((r) => r.event)
    const heatmapEvents = results.flatMap((r) => r.heatmapEvents || [])
    const warnings = results.flatMap((r) => r.warnings || [])
    const sessions = aggregateSessions(events, {
        bounceRateDurationSeconds: options.bounceRateDurationSeconds,
        customChannelRules: options.customChannelRules,
    })

    return {
        results,
        events,
        heatmapEvents,
        sessions,
        warnings,
        summary: {
            totalInput: (rawEvents || []).length,
            processedCount: events.length,
            droppedCount: results.filter((r) => r.status === 'dropped').length,
            heatmapEventCount: heatmapEvents.length,
            sessionCount: sessions.length,
            warningCount: warnings.length,
        },
    }
}
