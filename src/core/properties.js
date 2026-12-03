/**
 * Stateless event property normalization, bloat stripping, URL/UTM attribution extraction,
 * and automatic person property promotion ($set / $set_once -> $initial_*).
 *
 * Upstream PostHog references:
 * - nodejs/src/common/persons/person-property-utils.ts
 * - nodejs/src/common/utils/db/utils.ts (personInitialAndUTMProperties)
 * - nodejs/src/common/utils/event.ts (sanitizeEvent, normalizeOsAlias, normalizeEvent, normalizeProcessPerson)
 * - nodejs/src/ingestion/common/steps/event-processing/strip-bloat-properties.ts
 * - posthog/raw_sessions_v3_ad_ids.py (SESSION_V3_LOWER_TIER_AD_IDS, SESSION_V3_AD_ID_URL_ALIASES)
 *
 * Decoupled from: Postgres person storage, Redis cache, and Prometheus counters.
 */

import { normalizeSessionId, sanitizeString } from './validation.js'

export const CORE_PERSON_PROPERTIES = new Set(['email', 'name'])

export const EVENT_TO_PERSON_PROPERTIES = new Set([
    // mobile params
    '$app_build',
    '$app_name',
    '$app_namespace',
    '$app_version',
    // web params
    '$browser',
    '$browser_version',
    '$device_type',
    '$current_url',
    '$pathname',
    '$os',
    '$os_name', // alias of $os
    '$os_version',
    '$referring_domain',
    '$referrer',
    '$screen_height',
    '$screen_width',
    '$viewport_height',
    '$viewport_width',
    '$raw_user_agent',
])

export const CAMPAIGN_PROPERTIES = new Set([
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_name',
    'utm_term',
    'gclid', // google ads
    'gad_source', // google ads
    'gclsrc', // google ads 360
    'dclid', // google display ads
    'gbraid', // google ads, web to app
    'wbraid', // google ads, app to web
    'fbclid', // facebook
    'msclkid', // microsoft
    'twclid', // twitter
    'li_fat_id', // linkedin
    'mc_cid', // mailchimp campaign id
    'igshid', // instagram
    'ttclid', // tiktok
    'rdt_cid', // reddit
    'irclid', // impact
    '_kx', // klaviyo
    'epik', // pinterest
    'qclid', // quora
    'sccid', // snapchat
    'oppref', // openai ads
    'bfcid', // freebuff
])

export const EVENT_TO_PERSON_AND_CAMPAIGN_PROPERTIES = new Set([
    ...EVENT_TO_PERSON_PROPERTIES,
    ...CAMPAIGN_PROPERTIES,
])

export const SESSION_V3_LOWER_TIER_AD_IDS = [
    'gclsrc',
    'dclid',
    'gbraid',
    'wbraid',
    'gad_campaignid',
    'srsltid',
    'msclkid',
    'twclid',
    'li_fat_id',
    'mc_cid',
    'igshid',
    'ttclid',
    'rdt_cid',
    'epik',
    'qclid',
    'sccid',
    '_kx',
    'irclid',
    'irclickid',
    'utm_id',
    'utm_source_platform',
    'utm_creative_format',
    'utm_marketing_tactic',
    'yclid',
    'tblci',
    'dicbo',
    'ndclid',
    'cjevent',
    'awc',
    'syclid',
    '_bhlid',
    'rtid',
    'oppref',
    'bfcid',
]

export const SESSION_V3_AD_ID_URL_ALIASES = {
    sccid: ['sccid', 'ScCid', 'SsCid'],
}

export const ALL_URL_ATTRIBUTION_KEYS = Array.from(
    new Set([...CAMPAIGN_PROPERTIES, ...SESSION_V3_LOWER_TIER_AD_IDS])
)

export const BLOAT_PROPERTIES = new Set([
    'ph_product_tours',
    '$product_tours_activated',
    '$override_feature_flag_payloads',
])

export const FILTERED_PERSON_UPDATE_PROPERTIES = new Set([
    '$current_url',
    '$pathname',
    '$referring_domain',
    '$referrer',
    '$screen_height',
    '$screen_width',
    '$viewport_height',
    '$viewport_width',
    '$browser',
    '$browser_version',
    '$device_type',
    '$raw_user_agent',
    '$os',
    '$os_name',
    '$os_version',
    '$geoip_postal_code',
    '$geoip_time_zone',
    '$geoip_latitude',
    '$geoip_longitude',
    '$geoip_accuracy_radius',
    '$geoip_subdivision_1_code',
    '$geoip_subdivision_1_name',
    '$geoip_subdivision_2_code',
    '$geoip_subdivision_2_name',
    '$geoip_subdivision_3_code',
    '$geoip_subdivision_3_name',
    '$geoip_city_confidence',
    '$geoip_country_confidence',
    '$geoip_postal_code_confidence',
    '$geoip_subdivision_1_confidence',
    '$geoip_subdivision_2_confidence',
])

const INITIAL_KEY_MAP = new Map(
    Array.from(EVENT_TO_PERSON_AND_CAMPAIGN_PROPERTIES, (key) => [key, `$initial_${key.replace('$', '')}`])
)

/**
 * Strips known bloated persistence cache keys leaked by older SDKs.
 * Operates on a shallow copy if `clone` is true (default true).
 * @param {Record<string, any>} properties
 * @param {{ clone?: boolean }} [options]
 * @returns {{ properties: Record<string, any>, strippedKeys: string[] }}
 */
export function stripBloatProperties(properties, { clone = true } = {}) {
    const target = clone ? { ...properties } : properties
    const strippedKeys = []
    for (const key of BLOAT_PROPERTIES) {
        if (key in target) {
            delete target[key]
            strippedKeys.push(key)
        }
    }
    return { properties: target, strippedKeys }
}

/**
 * Extracts host, pathname, search, and UTM/ad-click parameters from a URL string.
 * Uses URLSearchParams (form decoding where '+' becomes space), matching PostHog's
 * decodeURLFormComponent and SDK behavior, capped at 2048 characters.
 * @param {string} urlString
 */
export function extractUrlAndAttributionParams(urlString) {
    if (!urlString || typeof urlString !== 'string') {
        return { host: null, pathname: null, search: '', utmAndAdParams: {} }
    }
    try {
        const parsed = new URL(urlString)
        const utmAndAdParams = {}
        for (const key of ALL_URL_ATTRIBUTION_KEYS) {
            const candidateParams = SESSION_V3_AD_ID_URL_ALIASES[key] ?? [key]
            for (const paramName of candidateParams) {
                const rawVal = parsed.searchParams.get(paramName)
                if (rawVal !== null && rawVal !== '') {
                    utmAndAdParams[key] = rawVal.slice(0, 2048)
                    break
                }
            }
        }
        return {
            host: parsed.host || null,
            pathname: parsed.pathname || '/',
            search: parsed.search || '',
            utmAndAdParams,
        }
    } catch {
        return { host: null, pathname: null, search: '', utmAndAdParams: {} }
    }
}

/**
 * Extracts referring domain from `$referrer`, returning `'$direct'` when empty.
 * @param {unknown} referrer
 * @returns {string}
 */
export function extractReferringDomain(referrer) {
    if (!referrer || typeof referrer !== 'string' || referrer.trim() === '' || referrer === '$direct') {
        return '$direct'
    }
    try {
        const parsed = new URL(referrer)
        return parsed.hostname || '$direct'
    } catch {
        return '$direct'
    }
}

/**
 * Fills `$os` from `$os_name` when `$os` is absent and the event is not from a server SDK.
 * @param {Record<string, any>} properties
 */
export function normalizeOsAlias(properties) {
    if (properties.$is_server === true) {
        return properties
    }
    const osName = properties.$os_name
    if (osName !== undefined && !('$os' in properties)) {
        properties.$os = osName
    }
    return properties
}

/**
 * Promotes event/UTM properties into `$set` (latest touch) and `$set_once` (`$initial_*`, first touch).
 * Never writes `null`/`undefined` into `$set_once` so absent params don't block real first-touch values.
 *
 * @param {Record<string, any>} properties
 * @returns {Record<string, any>}
 */
export function personInitialAndUTMProperties(properties) {
    let $set
    let $setOnce
    const skipServerHostOs = properties.$is_server === true

    for (const key of EVENT_TO_PERSON_AND_CAMPAIGN_PROPERTIES) {
        if (!(key in properties)) {
            continue
        }
        if (skipServerHostOs && (key === '$os' || key === '$os_version')) {
            continue
        }

        const value = properties[key]

        if ($set === undefined) {
            const existingSet = properties.$set
            const existingSetOnce = properties.$set_once
            $set = typeof existingSet === 'object' && existingSet !== null && !Array.isArray(existingSet)
                ? { ...existingSet }
                : {}
            $setOnce =
                typeof existingSetOnce === 'object' && existingSetOnce !== null && !Array.isArray(existingSetOnce)
                    ? { ...existingSetOnce }
                    : {}
        }

        if (!(key in $set)) {
            $set[key] = value
        }

        const initialKey = INITIAL_KEY_MAP.get(key)
        if (initialKey && value !== null && value !== undefined && !(initialKey in $setOnce)) {
            $setOnce[initialKey] = value
        }
    }

    if ($set === undefined) {
        return properties
    }

    const osName = properties.$os_name
    if (osName !== undefined && !skipServerHostOs) {
        if (osName !== null && !('$initial_os' in $setOnce)) {
            $setOnce.$initial_os = osName
        }
        delete $set.$os_name
        delete $setOnce.$initial_os_name
    }

    properties.$set = $set
    properties.$set_once = $setOnce
    return properties
}

/**
 * Strips `$set`, `$set_once`, `$unset` when person processing is disabled or event is `$groupidentify`.
 * @param {Record<string, any>} event
 * @param {boolean} processPerson
 */
export function normalizeProcessPerson(event, processPerson) {
    const properties = event.properties ?? {}
    if (!processPerson || event.event === '$groupidentify') {
        delete event.$set
        delete event.$set_once
        delete event.$unset
        delete properties.$set
        delete properties.$set_once
        delete properties.$unset
    }

    if (!processPerson) {
        properties.$process_person_profile = false
    } else {
        delete properties.$process_person_profile
    }

    event.properties = properties
    return event
}

/**
 * Pure (non-mutating) normalization of a raw captured event payload.
 * Mirrors PostHog's `sanitizeEvent` + URL/referrer enrichment + `stripBloatProperties` + `normalizeEvent` + `normalizeProcessPerson`.
 *
 * @param {Record<string, any>} rawEvent
 * @param {{ processPerson?: boolean, anonymizeIps?: boolean, enrichUrlProperties?: boolean }} [options]
 * @returns {{ event: Record<string, any>, strippedBloatKeys: string[] }}
 */
export function normalizeEvent(rawEvent, { processPerson = true, anonymizeIps = false, enrichUrlProperties = true } = {}) {
    const cloned = structuredClone(rawEvent)
    cloned.distinct_id = sanitizeString(String(cloned.distinct_id ?? ''))

    const properties = cloned.properties && typeof cloned.properties === 'object' ? { ...cloned.properties } : {}

    if (cloned.$set && typeof cloned.$set === 'object') {
        properties.$set = { ...(properties.$set || {}), ...cloned.$set }
    }
    if (cloned.$set_once && typeof cloned.$set_once === 'object') {
        properties.$set_once = { ...(properties.$set_once || {}), ...cloned.$set_once }
    }

    if (!properties.$ip && cloned.ip) {
        properties.$ip = cloned.ip
    }
    cloned.ip = null

    if (anonymizeIps && '$ip' in properties) {
        delete properties.$ip
    }

    if (cloned.sent_at) {
        properties.$sent_at = cloned.sent_at
    }

    if (typeof properties.$session_id === 'string') {
        properties.$session_id = normalizeSessionId(properties.$session_id)
    }

    // Derive missing $host, $pathname, $referring_domain, and URL UTM/ad params on web events
    if (enrichUrlProperties && typeof properties.$current_url === 'string') {
        const { host, pathname, utmAndAdParams } = extractUrlAndAttributionParams(properties.$current_url)
        if (!properties.$host && host) {
            properties.$host = host
        }
        if (!properties.$pathname && pathname) {
            properties.$pathname = pathname
        }
        if (cloned.event === '$pageview' || cloned.event === '$screen') {
            for (const [k, v] of Object.entries(utmAndAdParams)) {
                if (properties[k] === undefined || properties[k] === null || properties[k] === '') {
                    properties[k] = v
                }
            }
        }
    }

    if (enrichUrlProperties && !('$referring_domain' in properties) && '$referrer' in properties) {
        properties.$referring_domain = extractReferringDomain(properties.$referrer)
    }

    const { properties: cleanProps, strippedKeys: strippedBloatKeys } = stripBloatProperties(properties, {
        clone: false,
    })

    if (!['$snapshot', '$performance_event'].includes(cloned.event)) {
        normalizeOsAlias(cleanProps)
        personInitialAndUTMProperties(cleanProps)
    }

    cloned.properties = cleanProps
    normalizeProcessPerson(cloned, processPerson)

    return { event: cloned, strippedBloatKeys }
}
