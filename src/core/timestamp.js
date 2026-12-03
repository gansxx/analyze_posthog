/**
 * Stateless event timestamp parsing, clock-skew correction, and clamping.
 *
 * Upstream PostHog references:
 * - rust/common/types/src/timestamp.rs (parse_event_timestamp, handle_timestamp, parse_date)
 * - nodejs/src/ingestion/common/timestamps.ts (parseEventTimestamp, parseDate)
 *
 * Decoupled from: Prometheus counters, capture service state, and luxon dependency.
 */

export const FUTURE_EVENT_HOURS_CUTOFF_MILLIS = 23 * 3600 * 1000 // 23 hours

/**
 * Normalizes non-standard timezone offsets such as "+03" -> "+03:00" or "-0500" -> "-05:00".
 * @param {string} input
 * @returns {string}
 */
function normalizeTimezoneFormat(input) {
    const trimmed = input.trim()
    if (/[+-]\d{2}$/.test(trimmed)) {
        return `${trimmed}:00`
    }
    if (/[+-]\d{4}$/.test(trimmed)) {
        return `${trimmed.slice(0, -2)}:${trimmed.slice(-2)}`
    }
    return trimmed
}

/**
 * Parses an ISO-8601 string, Date, or numeric epoch (seconds or milliseconds) into a UTC Date.
 * Returns null if invalid.
 * @param {unknown} input
 * @returns {Date | null}
 */
export function parseDate(input) {
    if (input === null || input === undefined || input === '') {
        return null
    }
    if (input instanceof Date) {
        return Number.isNaN(input.getTime()) ? null : new Date(input.getTime())
    }
    if (typeof input === 'number' && Number.isFinite(input)) {
        // Heuristic matching common dateparser behavior: < 1e12 treated as seconds, >= 1e12 as ms
        const ms = Math.abs(input) < 1e12 ? input * 1000 : input
        const d = new Date(ms)
        return Number.isNaN(d.getTime()) ? null : d
    }
    if (typeof input !== 'string') {
        return null
    }

    const trimmed = input.trim()
    if (!trimmed) {
        return null
    }

    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed)
        if (!Number.isFinite(num)) {
            return null
        }
        const ms = Math.abs(num) < 1e12 ? num * 1000 : num
        const d = new Date(ms)
        return Number.isNaN(d.getTime()) ? null : d
    }

    const normalized = normalizeTimezoneFormat(trimmed)
    // Civil datetime without timezone ("YYYY-MM-DDTHH:mm:ss") defaults to UTC in PostHog
    const hasExplicitTz = /(Z|[+-]\d{2}:\d{2})$/i.test(normalized)
    const candidate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(normalized) && !hasExplicitTz
        ? `${normalized}Z`
        : normalized

    const d = new Date(candidate)
    if (Number.isNaN(d.getTime())) {
        return null
    }
    return d
}

/**
 * Parses and normalizes an event timestamp with clock-skew adjustment, offset override,
 * 23h future clamping, and [0, 9999] UTC year bounds validation.
 *
 * @param {object} params
 * @param {string | number | Date | null} [params.timestamp]
 * @param {number | null} [params.offset]
 * @param {string | number | Date | null} [params.sent_at]
 * @param {boolean} [params.ignore_sent_at]
 * @param {Date | string | number} [params.now]
 * @returns {{
 *   timestamp: string,
 *   date: Date,
 *   clockSkewMs: number | null,
 *   source: 'offset' | 'sent_at_skew' | 'timestamp_raw' | 'now_fallback',
 *   clampedFuture: boolean,
 *   warnings: Array<{ type: string, details: Record<string, any> }>
 * }}
 */
export function parseEventTimestamp({
    timestamp = null,
    offset = null,
    sent_at = null,
    ignore_sent_at = false,
    now = new Date(),
} = {}) {
    const warnings = []
    const nowDate = parseDate(now) ?? new Date()
    const sentAtDate = ignore_sent_at ? null : parseDate(sent_at)

    let parsedDate = new Date(nowDate.getTime())
    let clockSkewMs = null
    /** @type {'offset' | 'sent_at_skew' | 'timestamp_raw' | 'now_fallback'} */
    let source = 'now_fallback'

    if (timestamp !== null && timestamp !== undefined && timestamp !== '') {
        const tsDate = parseDate(timestamp)
        if (!tsDate) {
            warnings.push({
                type: 'ignored_invalid_timestamp',
                details: {
                    field: 'timestamp',
                    value: timestamp,
                    reason: 'unparseable timestamp string',
                },
            })
        } else if (sentAtDate) {
            // Clock skew: how far client clock is ahead of server clock (sent_at - now)
            const skewMs = sentAtDate.getTime() - nowDate.getTime()
            parsedDate = new Date(tsDate.getTime() - skewMs)
            clockSkewMs = skewMs
            source = 'sent_at_skew'
        } else {
            parsedDate = tsDate
            source = 'timestamp_raw'
        }
    }

    if (typeof offset === 'number' && Number.isFinite(offset)) {
        const fromOffset = new Date(nowDate.getTime() - offset)
        if (!Number.isNaN(fromOffset.getTime())) {
            parsedDate = fromOffset
            source = 'offset'
        }
    }

    // Clamp future events (> 23 hours ahead of server now)
    let clampedFuture = false
    if (parsedDate.getTime() - nowDate.getTime() > FUTURE_EVENT_HOURS_CUTOFF_MILLIS) {
        parsedDate = new Date(nowDate.getTime())
        clampedFuture = true
    }

    // Guard out-of-bounds UTC years (< 0 or > 9999)
    const utcYear = parsedDate.getUTCFullYear()
    if (Number.isNaN(utcYear) || utcYear < 0 || utcYear > 9999) {
        warnings.push({
            type: 'ignored_invalid_timestamp',
            details: {
                field: 'timestamp',
                value: timestamp,
                reason: 'out of bounds',
                parsed_year: utcYear,
            },
        })
        parsedDate = new Date(0)
        clampedFuture = false
    }

    return {
        timestamp: parsedDate.toISOString(),
        date: parsedDate,
        clockSkewMs,
        source,
        clampedFuture,
        warnings,
    }
}
