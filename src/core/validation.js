/**
 * Stateless validation, string sanitization, person-mode decision, and deterministic UUIDv5 helpers.
 *
 * Upstream PostHog references:
 * - nodejs/src/common/persons/person-utils.ts (decideProcessPerson, isDistinctIdIllegal)
 * - nodejs/src/ingestion/common/steps/event-preprocessing/validate-event-metadata.ts
 * - nodejs/src/ingestion/common/steps/event-preprocessing/validate-event-properties.ts
 * - nodejs/src/common/utils/db/utils.ts (sanitizeString, sanitizeEventName, escapeQuotes)
 * - nodejs/src/common/utils/utils.ts (normalizeSessionId, UUID)
 * - nodejs/src/ingestion/common/persons/person-uuid.ts (uuidFromDistinctId)
 *
 * Decoupled from: Postgres varchar constraints, Kafka headers, and `uuid` npm package.
 */

import { createHash } from 'node:crypto'

export const MAX_DISTINCT_ID_LENGTH = 400
export const MAX_GROUP_KEY_LENGTH = 400
export const MAX_GROUP_TYPE_LENGTH = 400
export const COOKIELESS_SENTINEL_VALUE = '$posthog_cookieless'
export const PERSON_UUIDV5_NAMESPACE = '932979b4-65c3-4424-8467-0b66ec27bc22'

const BARE_CASE_INSENSITIVE_ILLEGAL_IDS = [
    'anonymous',
    'guest',
    'distinctid',
    'distinct_id',
    'id',
    'not_authenticated',
    'email',
    'undefined',
    'true',
    'false',
]

const BARE_CASE_SENSITIVE_ILLEGAL_IDS = [
    '[object Object]',
    'NaN',
    'None',
    'none',
    'null',
    '0',
    'undefined',
    COOKIELESS_SENTINEL_VALUE,
]

const singleQuoteIds = (ids) => ids.map((id) => `'${id}'`)
const doubleQuoteIds = (ids) => ids.map((id) => `"${id}"`)

const CASE_INSENSITIVE_ILLEGAL_IDS = new Set(
    BARE_CASE_INSENSITIVE_ILLEGAL_IDS.concat(singleQuoteIds(BARE_CASE_INSENSITIVE_ILLEGAL_IDS)).concat(
        doubleQuoteIds(BARE_CASE_INSENSITIVE_ILLEGAL_IDS)
    )
)

const CASE_SENSITIVE_ILLEGAL_IDS = new Set(
    BARE_CASE_SENSITIVE_ILLEGAL_IDS.concat(singleQuoteIds(BARE_CASE_SENSITIVE_ILLEGAL_IDS)).concat(
        doubleQuoteIds(BARE_CASE_SENSITIVE_ILLEGAL_IDS)
    )
)

const UUID_REGEX = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i

/**
 * Replaces NUL bytes (\u0000) with Unicode replacement character (\uFFFD).
 * @param {string} value
 * @returns {string}
 */
export function sanitizeString(value) {
    return String(value).replace(/\u0000/g, '\uFFFD')
}

/**
 * Sanitizes event name to string <= 200 chars.
 * @param {unknown} eventName
 * @returns {string}
 */
export function sanitizeEventName(eventName) {
    let str = eventName
    if (typeof str !== 'string') {
        try {
            str = JSON.stringify(str)
        } catch {
            str = String(str)
        }
    }
    if (typeof str !== 'string') {
        str = String(str)
    }
    return str.slice(0, 200)
}

/**
 * Escapes double quotes for elements_chain serialization.
 * @param {string} input
 * @returns {string}
 */
export function escapeQuotes(input) {
    return String(input).replace(/"/g, '\\"')
}

/**
 * Normalizes UUID session IDs to trimmed lowercase. Non-UUID strings are returned as-is.
 * @param {unknown} sessionId
 * @returns {unknown}
 */
export function normalizeSessionId(sessionId) {
    if (typeof sessionId !== 'string') {
        return sessionId
    }
    const trimmed = sessionId.trim()
    return UUID_REGEX.test(trimmed) ? trimmed.toLowerCase() : sessionId
}

/**
 * Checks whether a distinct_id is an illegal generic placeholder.
 * @param {unknown} id
 * @returns {boolean}
 */
export function isDistinctIdIllegal(id) {
    if (typeof id !== 'string') {
        return true
    }
    const trimmed = id.trim()
    return trimmed === '' || CASE_INSENSITIVE_ILLEGAL_IDS.has(id.toLowerCase()) || CASE_SENSITIVE_ILLEGAL_IDS.has(id)
}

/**
 * Single source of truth for whether an event gets person processing.
 * @param {Record<string, any>} event
 * @param {Record<string, any>} [headers]
 * @returns {{ processPerson: true, invalid?: { value: unknown } } | { processPerson: false, reason: 'header' | 'property' }}
 */
export function decideProcessPerson(event, headers = {}) {
    if (headers?.force_disable_person_processing === true) {
        return { processPerson: false, reason: 'header' }
    }
    if (event?.properties && '$process_person_profile' in event.properties) {
        const propValue = event.properties.$process_person_profile
        if (propValue === false) {
            return { processPerson: false, reason: 'property' }
        }
        if (propValue !== true) {
            return { processPerson: true, invalid: { value: propValue } }
        }
    }
    return { processPerson: true }
}

/**
 * Validates top-level event metadata (event name & distinct_id length <= 400).
 * @param {Record<string, any>} event
 * @param {Record<string, any>} [headers]
 * @returns {{ ok: true } | { ok: false, cause: string, warning: { type: string, details: Record<string, any> } }}
 */
export function validateEventMetadata(event, headers = {}) {
    if (!event || typeof event !== 'object') {
        return {
            ok: false,
            cause: 'invalid_event_payload',
            warning: {
                type: 'skipping_event_invalid_payload',
                details: { reason: 'event must be an object' },
            },
        }
    }

    if (!event.event || (typeof event.event === 'string' && event.event.trim() === '')) {
        return {
            ok: false,
            cause: 'missing_event_name',
            warning: {
                type: 'skipping_event_missing_name',
                details: { eventUuid: event.uuid ?? '' },
            },
        }
    }

    const distinctIdRaw = headers?.distinct_id ?? event.distinct_id
    const distinctIdStr = distinctIdRaw !== undefined && distinctIdRaw !== null ? String(distinctIdRaw) : ''
    if (!distinctIdStr) {
        return {
            ok: false,
            cause: 'missing_distinct_id',
            warning: {
                type: 'skipping_event_missing_distinct_id',
                details: { eventUuid: event.uuid ?? '', event: event.event },
            },
        }
    }

    if (distinctIdStr.length > MAX_DISTINCT_ID_LENGTH) {
        return {
            ok: false,
            cause: 'distinct_id_too_long',
            warning: {
                type: 'skipping_event_invalid_distinct_id',
                details: {
                    distinctId: distinctIdStr.substring(0, 100),
                    distinctIdLength: distinctIdStr.length,
                    maxLength: MAX_DISTINCT_ID_LENGTH,
                },
            },
        }
    }

    return { ok: true }
}

/**
 * Validates event properties (currently $groupidentify key/type lengths).
 * @param {Record<string, any>} event
 * @returns {{ ok: true } | { ok: false, cause: string, warning: { type: string, details: Record<string, any> } }}
 */
export function validateEventProperties(event) {
    if (event?.event === '$groupidentify') {
        const groupKey = event.properties?.$group_key
        const groupKeyText = groupKey
            ? typeof groupKey === 'object'
                ? JSON.stringify(groupKey)
                : String(groupKey)
            : ''
        if (groupKeyText.length > MAX_GROUP_KEY_LENGTH) {
            return {
                ok: false,
                cause: 'group_key_too_long',
                warning: {
                    type: 'group_key_too_long',
                    details: {
                        eventUuid: event.uuid ?? '',
                        event: event.event,
                        distinctId: event.distinct_id,
                        groupKey,
                        groupKeyLength: groupKeyText.length,
                        maxLength: MAX_GROUP_KEY_LENGTH,
                    },
                },
            }
        }

        const groupType = event.properties?.$group_type
        const groupTypeText = groupType
            ? typeof groupType === 'object'
                ? JSON.stringify(groupType)
                : String(groupType)
            : ''
        if (groupTypeText.length > MAX_GROUP_TYPE_LENGTH) {
            return {
                ok: false,
                cause: 'group_type_too_long',
                warning: {
                    type: 'group_type_too_long',
                    details: {
                        eventUuid: event.uuid ?? '',
                        event: event.event,
                        distinctId: event.distinct_id,
                        groupKey,
                        groupType: groupTypeText.substring(0, 100),
                        groupTypeLength: groupTypeText.length,
                        maxLength: MAX_GROUP_TYPE_LENGTH,
                    },
                },
            }
        }
    }
    return { ok: true }
}

/**
 * Parses a standard UUID string into a 16-byte Buffer.
 * @param {string} uuidStr
 * @returns {Buffer}
 */
function uuidToBytes(uuidStr) {
    const hex = uuidStr.replace(/-/g, '')
    if (!/^[0-9a-f]{32}$/i.test(hex)) {
        throw new Error(`Invalid UUID: ${uuidStr}`)
    }
    return Buffer.from(hex, 'hex')
}

/**
 * Formats a 16-byte Buffer as lowercase canonical UUID string.
 * @param {Buffer} buf
 * @returns {string}
 */
function bytesToUuid(buf) {
    const hex = buf.subarray(0, 16).toString('hex')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Generates an RFC 4122 UUIDv5 (SHA-1) from a name and namespace UUID.
 * @param {string} name
 * @param {string} namespaceUuid
 * @returns {string}
 */
export function uuidv5(name, namespaceUuid) {
    const nsBytes = uuidToBytes(namespaceUuid)
    const nameBytes = Buffer.from(name, 'utf8')
    const hash = createHash('sha1').update(nsBytes).update(nameBytes).digest()
    const bytes = Buffer.from(hash.subarray(0, 16))
    // Set version 5 (0101)
    bytes[6] = (bytes[6] & 0x0f) | 0x50
    // Set RFC 4122 variant (10xx)
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    return bytesToUuid(bytes)
}

/**
 * Deterministically computes a person UUIDv5 from (teamId, distinctId), matching PostHog ingestion.
 * @param {number | string} teamId
 * @param {string} distinctId
 * @returns {string}
 */
export function uuidFromDistinctId(teamId, distinctId) {
    return uuidv5(`${teamId}:${distinctId}`, PERSON_UUIDV5_NAMESPACE)
}
